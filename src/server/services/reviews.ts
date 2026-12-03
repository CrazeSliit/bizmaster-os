/**
 * Management review packs (7.9, DSH-S4).
 *
 *  daily     — tasks, meetings, urgent payments, overdue follow-ups (the CEO "Today")
 *  weekly    — pipeline, projects, collections, upcoming renewals, team priorities (Monday 08:00)
 *  monthly   — revenue vs expenses, P&L, KPIs, payroll, recurring costs, customers (after month close)
 *  quarterly — goals, targets, pricing, staff performance, major contracts (+ a goal reset prompt)
 *
 * A monthly pack is "final" only for a closed month; otherwise it must be
 * generated as "provisional" (DSH-S4). Each section carries the access area it
 * needs, so a reader only sees what their role may see.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman, requireOwner } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import type { Area } from "@/server/policies/matrix";
import { getKpi } from "@/server/kpi/definitions";
import { computePnl } from "@/server/services/finance/pnl";
import { isPeriodClosed } from "@/server/services/finance/period";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { createSystemTask } from "@/server/services/tasks";
import { decryptField } from "@/server/security/crypto";
import { OPEN_STAGES } from "@/lib/crm";
import { formatMoney } from "@/lib/money";
import { dateOnly, periodContaining, periodFromKey, shiftPeriod, type Period, type PeriodKind } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, addWorkingDays, seekWorkingDay, toDateKey } from "@/lib/workdays";

export const CADENCES = ["daily", "weekly", "monthly", "quarterly"] as const;
export type Cadence = (typeof CADENCES)[number];
const KIND: Record<Cadence, PeriodKind> = { daily: "day", weekly: "week", monthly: "month", quarterly: "quarter" };

export interface PackSection {
  key: string;
  title: string;
  /** Access needed to read the section. */
  area: Area;
  rows: { label: string; value: string; href?: string }[];
}

const money = (v: { toString(): string } | null | undefined) => formatMoney(v?.toString() ?? "0");

async function kpiRows(keys: string[], p: Period, now: Date) {
  const out: PackSection["rows"] = [];
  for (const key of keys) {
    const k = getKpi(key);
    const v = await k.compute(prisma, p, now);
    out.push({
      label: k.label,
      value: v === null ? "—" : k.unit === "lkr" ? money(v) : k.unit === "pct" ? `${v.toString()}%` : v.toString(),
      href: `/dashboards/drill?kpi=${key}&period=${p.key}`,
    });
  }
  return out;
}

async function build(cadence: Cadence, p: Period, now: Date): Promise<PackSection[]> {
  const asOf = p.to < now ? p.to : now;
  const sections: PackSection[] = [];
  if (cadence === "daily") {
    const [overdue, meetings, invoicesDue, followUps] = await Promise.all([
      prisma.task.findMany({
        where: { deletedAt: null, status: { in: ["open", "in_progress"] }, dueAt: { lt: p.to }, isPrivate: false },
        include: { owner: { select: { name: true } } },
        orderBy: { dueAt: "asc" },
        take: 20,
      }),
      prisma.activity.findMany({
        where: { type: { in: ["meeting", "visit"] }, occurredAt: { gte: p.from, lt: p.to } },
        include: { company: { select: { name: true } } },
      }),
      prisma.invoice.findMany({
        where: { status: { in: ["sent", "partly_paid", "overdue"] }, dueDate: { lte: dateOnly(p.fromKey) } },
        include: { company: { select: { name: true } } },
        take: 15,
      }),
      prisma.opportunity.findMany({
        where: { deletedAt: null, stage: { in: OPEN_STAGES }, nextActionDueAt: { lt: p.to } },
        include: { company: { select: { name: true } } },
        take: 15,
      }),
    ]);
    sections.push({
      key: "tasks",
      title: "Tasks overdue or due today",
      area: "mgmt",
      rows: overdue.map((t) => ({ label: t.title, value: t.owner?.name ?? "—", href: `/tasks?focus=${t.id}` })),
    });
    sections.push({
      key: "meetings",
      title: "Meetings",
      area: "crm",
      rows: meetings.map((m) => ({ label: m.subject, value: m.company.name })),
    });
    sections.push({
      key: "payments",
      title: "Payments to collect",
      area: "finance",
      rows: invoicesDue.map((i) => ({
        label: `${i.number} ${i.company.name}`,
        value: money(i.total.minus(i.amountPaid).minus(i.creditApplied)),
        href: `/finance/invoices/${i.id}`,
      })),
    });
    sections.push({
      key: "followups",
      title: "Overdue follow-ups",
      area: "crm",
      rows: followUps.map((o) => ({
        label: o.company.name,
        value: o.nextAction ?? "—",
        href: `/crm/opportunities/${o.id}`,
      })),
    });
  }
  if (cadence === "weekly") {
    const month = periodContaining("month", asOf);
    const [pipeline, late, received, renewals, staff] = await Promise.all([
      kpiRows(
        ["sales.pipeline_value", "sales.pipeline_weighted", "sales.proposals_sent", "sales.closed_revenue"],
        p,
        now,
      ),
      prisma.milestone.findMany({
        where: { status: { in: ["planned", "in_progress"] }, dueDate: { lt: dateOnly(toDateKey(asOf, TIME_ZONE)) } },
        include: { project: { select: { id: true, number: true } } },
        take: 15,
      }),
      kpiRows(["finance.revenue_collected", "finance.outstanding", "finance.overdue"], p, now),
      prisma.renewalItem.findMany({
        where: {
          deletedAt: null,
          status: { notIn: ["cancelled", "draft"] },
          renewalDate: { lte: dateOnly(addDaysToKey(p.toKey, 14)) },
        },
        orderBy: { renewalDate: "asc" },
        take: 15,
      }),
      prisma.task.groupBy({
        by: ["ownerId"],
        where: {
          deletedAt: null,
          status: { in: ["open", "in_progress"] },
          dueAt: { lt: p.to },
          ownerId: { not: null },
        },
        _count: { _all: true },
      }),
    ]);
    const names = new Map(
      (
        await prisma.user.findMany({
          where: { id: { in: staff.map((s) => s.ownerId!) } },
          select: { id: true, name: true },
        })
      ).map((u) => [u.id, u.name]),
    );
    sections.push({ key: "pipeline", title: "Pipeline", area: "crm", rows: pipeline });
    sections.push({
      key: "projects",
      title: "Late milestones",
      area: "projects",
      rows: late.map((m) => ({
        label: `${m.project.number}: ${m.name}`,
        value: m.dueDate.toISOString().slice(0, 10),
        href: `/ops/projects/${m.project.id}`,
      })),
    });
    sections.push({ key: "collections", title: `Collections (${month.label})`, area: "finance", rows: received });
    sections.push({
      key: "renewals",
      title: "Renewals in the next two weeks",
      area: "renewals",
      rows: renewals.map((r) => ({
        label: r.name,
        value: r.renewalDate.toISOString().slice(0, 10),
        href: `/renewals/${r.id}`,
      })),
    });
    sections.push({
      key: "team",
      title: "Team priorities (open tasks due this week)",
      area: "mgmt",
      rows: staff.map((s) => ({ label: names.get(s.ownerId!) ?? "—", value: String(s._count._all) })),
    });
  }
  if (cadence === "monthly") {
    const pnl = await computePnl(prisma, p);
    sections.push({
      key: "pnl",
      title: "Revenue vs expenses (management P&L)",
      area: "finance",
      rows: [
        { label: "Revenue (net of tax and credit notes)", value: money(pnl.revenue) },
        { label: "Direct costs", value: money(pnl.directCosts) },
        { label: "Gross position", value: money(pnl.gross) },
        { label: "All expenses", value: money(pnl.totalExpenses) },
        { label: "Realised FX", value: money(pnl.fxGainLoss) },
        { label: "Net position", value: money(pnl.net) },
        ...pnl.expenses.map((e) => ({ label: `— ${e.name}`, value: money(e.amount) })),
      ],
    });
    sections.push({
      key: "sales",
      title: "Sales KPIs",
      area: "crm",
      rows: await kpiRows(
        ["sales.new_leads", "sales.qualified", "sales.proposals_sent", "sales.win_rate", "sales.closed_revenue"],
        p,
        now,
      ),
    });
    sections.push({
      key: "customers",
      title: "Customers",
      area: "crm",
      rows: await kpiRows(
        ["customers.new", "customers.active", "customers.churn_rate", "customers.upsell_opportunities"],
        p,
        now,
      ),
    });
    sections.push({
      key: "ops",
      title: "Delivery",
      area: "projects",
      rows: await kpiRows(["ops.active_projects", "ops.completed_projects", "ops.delivery_cycle_days"], p, now),
    });
    const recurring = await prisma.recurringExpense.findMany({
      where: { active: true },
      include: { vendor: { select: { name: true } } },
    });
    sections.push({
      key: "recurring",
      title: "Recurring costs",
      area: "finance",
      rows: recurring.map((r) => ({
        label: `${r.name} — ${r.vendor.name}`,
        value: `${money(r.amount.times(r.fxRate))} / ${r.cycle}`,
      })),
    });
    const run = await prisma.payrollRun.findUnique({ where: { period: p.key } });
    const totals = run?.totalsEncrypted
      ? (JSON.parse(decryptField(run.totalsEncrypted)) as { employees: number; net: string; employerCost: string })
      : null;
    sections.push({
      key: "payroll",
      title: "Payroll",
      area: "hr",
      rows: totals
        ? [
            { label: "Status", value: run!.status },
            { label: "Employees", value: String(totals.employees) },
            { label: "Net pay", value: money(totals.net) },
            { label: "Employer cost", value: money(totals.employerCost) },
          ]
        : [{ label: "Status", value: "Not run" }],
    });
    sections.push({
      key: "health",
      title: "System health",
      area: "adoption",
      rows: await kpiRows(
        [
          "health.open_opps_complete",
          "health.leads_contacted_1wd",
          "health.renewals_paid_on_time",
          "health.expenses_receipt_approval",
          "health.overdue_tasks_7d",
        ],
        p,
        now,
      ),
    });
  }
  if (cadence === "quarterly") {
    const goals = await prisma.goal.findMany({
      where: { periodStart: { lt: dateOnly(p.toKey) }, periodEnd: { gte: dateOnly(p.fromKey) } },
      include: { owner: { select: { name: true } } },
    });
    sections.push({
      key: "goals",
      title: "Goals and targets",
      area: "mgmt",
      rows: goals.map((g) => ({
        label: `${g.title} (${g.owner.name})`,
        value: `${g.actual?.toString() ?? "—"} of ${g.target.toString()} · ${g.status}`,
        href: "/goals",
      })),
    });
    sections.push({
      key: "sales",
      title: "Sales and pricing",
      area: "crm",
      rows: await kpiRows(["sales.closed_revenue", "sales.win_rate", "sales.pipeline_weighted"], p, now),
    });
    const discounts = await prisma.approvalRequest.count({
      where: { type: "pricing_discount_exception", createdAt: { gte: p.from, lt: p.to } },
    });
    sections[sections.length - 1].rows.push({ label: "Discount exceptions requested", value: String(discounts) });
    const major = await prisma.deal.findMany({
      where: { wonAt: { gte: p.from, lt: p.to }, cancelledAt: null },
      include: { opportunity: { include: { company: { select: { name: true } } } } },
      orderBy: { finalValue: "desc" },
      take: 10,
    });
    sections.push({
      key: "contracts",
      title: "Major contracts",
      area: "crm",
      rows: major.map((d) => ({
        label: `${d.number} ${d.opportunity.company.name}`,
        value: money(d.finalValue.times(d.fxRate)),
        href: `/crm/opportunities/${d.opportunityId}`,
      })),
    });
    const reviews = await prisma.performanceReview.findMany({
      where: { createdAt: { gte: p.from, lt: p.to } },
      select: { rating: true },
    });
    sections.push({
      key: "people",
      title: "Staff performance",
      area: "hr",
      rows: [
        { label: "Reviews done", value: String(reviews.length) },
        {
          label: "Average rating",
          value: reviews.length ? (reviews.reduce((t, r) => t + r.rating, 0) / reviews.length).toFixed(1) : "—",
        },
      ],
    });
    sections.push({
      key: "finance",
      title: "Finance",
      area: "finance",
      rows: await kpiRows(["finance.revenue", "finance.net_position", "finance.outstanding"], p, now),
    });
  }
  return sections;
}

/** DSH-S4: a monthly pack for an open month only as "provisional". */
export async function generatePack(
  actor: Actor | null,
  cadence: Cadence,
  periodKey: string,
  opts: { provisional?: boolean } = {},
  now: Date = new Date(),
) {
  if (actor)
    await requireOwner(actor, {
      action: "review_pack.generate",
      entityType: "ReviewPack",
      entityId: `${cadence}:${periodKey}`,
    });
  if (!CADENCES.includes(cadence)) throw new ValidationError("Unknown cadence.");
  let p: Period;
  try {
    p = periodFromKey(periodKey);
  } catch {
    throw new ValidationError("Unknown period.");
  }
  if (p.kind !== KIND[cadence]) throw new ValidationError(`A ${cadence} pack needs a ${KIND[cadence]} period.`);
  let status: "final" | "provisional" = p.to <= now ? "final" : "provisional";
  if (cadence === "monthly" && !(await isPeriodClosed(prisma, p.key))) {
    if (!opts.provisional)
      throw new ValidationError(
        `${p.label} isn't closed — close it first, or generate the pack as provisional (DSH-S4).`,
      );
    status = "provisional";
  }
  const existing = await prisma.reviewPack.findUnique({ where: { cadence_period: { cadence, period: p.key } } });
  if (existing?.status === "final") return existing;
  const sections = await build(cadence, p, now);
  const data = { label: p.label, generatedFor: p.key, sections } as unknown as Prisma.InputJsonValue;
  const pack = await prisma.reviewPack.upsert({
    where: { cadence_period: { cadence, period: p.key } },
    create: {
      cadence,
      period: p.key,
      status,
      data,
      generatedById: actor?.kind === "user" ? actor.userId : null,
      generatedAt: now,
    },
    update: { status, data, generatedById: actor?.kind === "user" ? actor.userId : null, generatedAt: now },
  });
  await writeAudit(prisma, {
    actor,
    action: "review_pack.generate",
    entityType: "ReviewPack",
    entityId: pack.id,
    meta: { cadence, period: p.key, status },
  });
  return pack;
}

/** A reader sees the sections their role may see. */
function visible(user: UserActor, sections: PackSection[]) {
  return sections.filter((s) =>
    s.area === "finance"
      ? hasArea(user, "finance", "full")
      : s.area === "hr"
        ? user.isOwner || hasArea(user, "hr", "full")
        : hasArea(user, s.area, "limited"),
  );
}

export async function listPacks(actor: Actor) {
  await requireHuman(actor, { action: "review_pack.list", entityType: "ReviewPack" });
  await requireArea(actor, "mgmt", "limited", { action: "review_pack.list", entityType: "ReviewPack" });
  return prisma.reviewPack.findMany({
    orderBy: [{ period: "desc" }],
    take: 60,
    select: { id: true, cadence: true, period: true, status: true, generatedAt: true },
  });
}

export async function getPack(actor: Actor, id: string) {
  const user = await requireHuman(actor, { action: "review_pack.view", entityType: "ReviewPack", entityId: id });
  await requireArea(actor, "mgmt", "limited", { action: "review_pack.view", entityType: "ReviewPack", entityId: id });
  const pack = await prisma.reviewPack.findUnique({ where: { id } });
  if (!pack) throw new NotFoundError("Review pack not found.");
  const data = pack.data as unknown as { label: string; sections: PackSection[] };
  return { pack, label: data.label, sections: visible(user, data.sections) };
}

/** Monday 08:00: this week's pack, and the Owners are told it is ready. */
export async function runWeeklyPack(now: Date = new Date()) {
  const week = periodContaining("week", now);
  const pack = await generatePack(null, "weekly", week.key, {}, now);
  const owners = await prisma.user.findMany({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    select: { id: true },
  });
  await prisma.$transaction(async (tx) => {
    for (const o of owners)
      await notify(
        tx,
        {
          userId: o.id,
          type: "reminder",
          title: `Weekly review pack — ${week.label}`,
          body: "Pipeline, projects, collections, renewals and team priorities for the weekly review.",
          link: `/reviews?pack=${pack.id}`,
        },
        now,
      );
  });
  return { packs: 1 };
}

/** First working day of a quarter: last quarter's pack and a goal reset prompt for the Owners. */
export async function runQuarterlyPack(now: Date = new Date()) {
  const cal = await loadCalendar();
  const q = periodContaining("quarter", now);
  const first = seekWorkingDay(q.fromKey, cal, 1);
  const today = toDateKey(now, TIME_ZONE);
  if (today < first || today > addDaysToKey(first, 14)) return { packs: 0 };
  const last = shiftPeriod(q, -1);
  const pack = await generatePack(null, "quarterly", last.key, {}, now);
  const owners = await prisma.user.findMany({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    select: { id: true },
  });
  await prisma.$transaction(async (tx) => {
    for (const o of owners)
      await createSystemTask(tx, {
        sourceKey: `quarter:${q.key}:goal-reset:${o.id}`,
        source: "reviews",
        title: `${q.label}: run the quarterly review and set the new goals`,
        ownerId: o.id,
        dueAt: addWorkingDays(now, 5, cal),
        type: "strategic",
        link: `/reviews?pack=${pack.id}`,
      });
  });
  return { packs: 1 };
}

/** After a month is closed: its final monthly pack (once). */
export async function runMonthlyPack(now: Date = new Date()) {
  const last = shiftPeriod(periodContaining("month", now), -1);
  if (!(await isPeriodClosed(prisma, last.key))) return { packs: 0 };
  const existing = await prisma.reviewPack.findUnique({
    where: { cadence_period: { cadence: "monthly", period: last.key } },
  });
  if (existing?.status === "final") return { packs: 0 };
  await generatePack(null, "monthly", last.key, {}, now);
  return { packs: 1 };
}
