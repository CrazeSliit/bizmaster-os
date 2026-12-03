/**
 * KPI drill-down (DSH-S3): the records behind each number. Count KPIs list
 * exactly the rows they count; money KPIs list rows whose LKR amounts add up to
 * the value; percentage KPIs list the denominator with the rows that count
 * marked `included`. tests/integration/dashboards.test.ts checks the equality
 * for every KPI against the same data.
 */
import type { OpportunityStage, Prisma } from "@prisma/client";
import type { Db } from "@/server/db";
import { DEFAULT_PROBABILITY, OPEN_STAGES, stageLabel } from "@/lib/crm";
import { dec, roundMoney } from "@/lib/money";
import { dateOnly, type Period } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

export interface DrillRow {
  label: string;
  detail?: string;
  href?: string;
  /** LKR, for money KPIs. */
  amount?: string;
  /** For percentage KPIs: does this row count in the numerator? */
  included?: boolean;
}

type DrillFn = (db: Db, p: Period, now: Date) => Promise<DrillRow[]>;

const inRange = (p: Period) => ({ gte: p.from, lt: p.to });
const inDateRange = (p: Period) => ({ gte: dateOnly(p.fromKey), lt: dateOnly(p.toKey) });
const asAt = (p: Period, now: Date) => (p.to < now ? p.to : now);
const lkr = (amount: Prisma.Decimal, fx: Prisma.Decimal) => roundMoney(amount.times(fx)).toFixed(2);
const day = (d: Date) => d.toISOString().slice(0, 10);
const LIVE_RENEWAL = ["active", "reviewing", "budget_confirmed", "payment_prepared", "due", "lapsed"] as const;
const REVENUE = ["approved", "sent", "partly_paid", "paid", "overdue", "written_off"] as const;
const OPEN_TASK = { in: ["open", "in_progress"] as ("open" | "in_progress")[] };

async function invoicesOutstanding(db: Db, p: Period, now: Date, overdueOnly: boolean): Promise<DrillRow[]> {
  const rows = await db.invoice.findMany({
    where: {
      status: { in: ["approved", "sent", "partly_paid", "overdue"] },
      ...(overdueOnly ? { dueDate: { lt: dateOnly(toDateKey(asAt(p, now), TIME_ZONE)) } } : {}),
    },
    include: { company: { select: { name: true } } },
    orderBy: { dueDate: "asc" },
  });
  return rows.map((i) => ({
    label: `${i.number ?? "Invoice"} — ${i.company.name}`,
    detail: `due ${day(i.dueDate)}`,
    href: `/finance/invoices/${i.id}`,
    amount: lkr(i.total.minus(i.amountPaid).minus(i.creditApplied), i.fxRate),
  }));
}

async function openOpps(db: Db) {
  return db.opportunity.findMany({
    where: { deletedAt: null, stage: { in: OPEN_STAGES } },
    include: { company: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
}

export const DRILLS: Record<string, DrillFn> = {
  "sales.new_leads": async (db, p) =>
    (await db.lead.findMany({ where: { createdAt: inRange(p) }, orderBy: { createdAt: "desc" } })).map((l) => ({
      label: `${l.number} ${l.contactName}, ${l.companyName}`,
      detail: l.channel,
      href: l.opportunityId ? `/crm/opportunities/${l.opportunityId}` : undefined,
    })),
  "sales.contacted": async (db, p) =>
    (await db.lead.findMany({ where: { firstContactedAt: inRange(p) }, orderBy: { firstContactedAt: "desc" } })).map(
      (l) => ({
        label: `${l.number} ${l.contactName}, ${l.companyName}`,
        href: l.opportunityId ? `/crm/opportunities/${l.opportunityId}` : undefined,
      }),
    ),
  "sales.qualified": async (db, p) => {
    const changes = await db.opportunityStageChange.findMany({
      where: { toStage: "QUALIFIED", at: inRange(p) },
      include: { opportunity: { include: { company: { select: { name: true } } } } },
      orderBy: { at: "desc" },
    });
    const seen = new Set<string>();
    return changes
      .filter((c) => (seen.has(c.opportunityId) ? false : (seen.add(c.opportunityId), true)))
      .map((c) => ({
        label: `${c.opportunity.number} ${c.opportunity.company.name}`,
        detail: c.opportunity.title,
        href: `/crm/opportunities/${c.opportunityId}`,
      }));
  },
  "sales.meetings": async (db, p) =>
    (
      await db.activity.findMany({
        where: { type: { in: ["meeting", "visit"] }, occurredAt: inRange(p) },
        include: { company: { select: { name: true } } },
        orderBy: { occurredAt: "desc" },
      })
    ).map((a) => ({
      label: `${a.subject} — ${a.company.name}`,
      detail: day(a.occurredAt),
      href: a.opportunityId ? `/crm/opportunities/${a.opportunityId}` : `/crm/companies/${a.companyId}`,
    })),
  "sales.proposals_sent": async (db, p) =>
    (
      await db.proposal.findMany({
        where: { sentAt: inRange(p) },
        include: { opportunity: { select: { title: true } } },
        orderBy: { sentAt: "desc" },
      })
    ).map((x) => ({
      label: `${x.number} v${x.revision}`,
      detail: x.opportunity.title,
      href: `/crm/proposals/${x.id}`,
    })),
  "sales.pipeline_value": async (db) =>
    (await openOpps(db))
      .filter((o) => o.potentialValue)
      .map((o) => ({
        label: `${o.number} ${o.company.name}`,
        detail: stageLabel(o.stage),
        href: `/crm/opportunities/${o.id}`,
        amount: lkr(o.potentialValue!, o.fxRate),
      })),
  "sales.pipeline_weighted": async (db) =>
    (await openOpps(db))
      .filter((o) => o.potentialValue)
      .map((o) => {
        const prob = o.probability ?? DEFAULT_PROBABILITY[o.stage as OpportunityStage];
        return {
          label: `${o.number} ${o.company.name}`,
          detail: `${stageLabel(o.stage)} × ${prob}%`,
          href: `/crm/opportunities/${o.id}`,
          amount: o.potentialValue!.times(o.fxRate).times(prob).dividedBy(100).toFixed(2),
        };
      }),
  "sales.closed_revenue": async (db, p) =>
    (
      await db.deal.findMany({
        where: { wonAt: inRange(p), cancelledAt: null },
        include: { opportunity: { include: { company: { select: { name: true } } } } },
        orderBy: { wonAt: "desc" },
      })
    ).map((d) => ({
      label: `${d.number} ${d.opportunity.company.name}`,
      detail: d.opportunity.title,
      href: `/crm/opportunities/${d.opportunityId}`,
      amount: lkr(d.finalValue, d.fxRate),
    })),
  "sales.win_rate": async (db, p) =>
    (
      await db.opportunity.findMany({
        where: { deletedAt: null, stage: { in: ["WON", "LOST"] }, closedAt: inRange(p) },
        include: { company: { select: { name: true } } },
      })
    ).map((o) => ({
      label: `${o.number} ${o.company.name}`,
      detail: o.stage === "WON" ? "Won" : "Lost",
      href: `/crm/opportunities/${o.id}`,
      included: o.stage === "WON",
    })),

  "finance.revenue_collected": async (db, p) =>
    (
      await db.payment.findMany({
        where: { receivedOn: inDateRange(p), status: { not: "bounced" } },
        include: { company: { select: { name: true } } },
        orderBy: { receivedOn: "desc" },
      })
    ).map((x) => ({
      label: `${x.number} ${x.company.name}`,
      detail: `${day(x.receivedOn)} · ${x.method}`,
      href: `/finance/payments?focus=${x.id}`,
      amount: lkr(x.amount, x.fxRate),
    })),
  "finance.revenue": async (db, p) => {
    const invoices = await db.invoice.findMany({
      where: { status: { in: [...REVENUE] }, issueDate: inDateRange(p) },
      include: { company: { select: { name: true } } },
      orderBy: { issueDate: "desc" },
    });
    const credits = await db.creditNote.findMany({
      where: { status: "approved", approvedAt: inRange(p) },
      include: { invoice: { select: { fxRate: true, number: true } } },
    });
    return [
      ...invoices.map((i) => ({
        label: `${i.number} ${i.company.name}`,
        detail: "net of discount, before tax",
        href: `/finance/invoices/${i.id}`,
        amount: i.subtotal.minus(i.discountTotal).times(i.fxRate).toFixed(2),
      })),
      ...credits.map((c) => ({
        label: `${c.number} against ${c.invoice.number}`,
        detail: "credit note",
        href: `/finance/invoices/${c.invoiceId}`,
        amount: c.amount.times(c.invoice.fxRate).negated().toFixed(2),
      })),
    ];
  },
  "finance.expenses": async (db, p) =>
    (
      await db.expense.findMany({
        where: { deletedAt: null, status: { in: ["approved", "paid"] }, date: inDateRange(p) },
        orderBy: { date: "desc" },
      })
    ).map((e) => ({
      label: `${e.number} ${e.payeeName}`,
      detail: e.description,
      href: `/finance/expenses?focus=${e.id}`,
      amount: e.baseAmount.toFixed(2),
    })),
  "finance.outstanding": (db, p, now) => invoicesOutstanding(db, p, now, false),
  "finance.overdue": (db, p, now) => invoicesOutstanding(db, p, now, true),

  "ops.active_projects": async (db) =>
    (
      await db.project.findMany({
        where: { deletedAt: null, stage: { in: ["planning", "execution", "go_live", "support", "renewal"] } },
        orderBy: { targetDate: "asc" },
      })
    ).map((x) => ({
      label: `${x.number} ${x.name}`,
      detail: x.stage.replace("_", "-"),
      href: `/ops/projects/${x.id}`,
    })),
  "ops.completed_projects": async (db, p) =>
    (await db.project.findMany({ where: { deletedAt: null, stage: "closed", closedAt: inRange(p) } })).map((x) => ({
      label: `${x.number} ${x.name}`,
      detail: x.closedAt ? day(x.closedAt) : undefined,
      href: `/ops/projects/${x.id}`,
    })),
  "ops.overdue_tasks": async (db, p, now) =>
    // Private tasks are counted but never shown (MGT-10).
    (
      await db.task.findMany({
        where: { deletedAt: null, status: OPEN_TASK, dueAt: { lt: asAt(p, now) } },
        include: { owner: { select: { name: true } } },
        orderBy: { dueAt: "asc" },
      })
    ).map((t) =>
      t.isPrivate
        ? { label: "Private task", detail: t.owner?.name }
        : {
            label: t.title,
            detail: `${t.owner?.name ?? "no owner"} · due ${t.dueAt ? day(t.dueAt) : ""}`,
            href: `/tasks?focus=${t.id}`,
          },
    ),

  "customers.new": async (db, p) =>
    (
      await db.client.findMany({ where: { createdAt: inRange(p) }, include: { company: { select: { name: true } } } })
    ).map((c) => ({ label: c.company.name, href: `/ops/clients/${c.id}` })),
  "customers.active": async (db) =>
    (
      await db.client.findMany({
        where: { status: { in: ["onboarding", "active", "at_risk"] } },
        include: { company: { select: { name: true } } },
      })
    ).map((c) => ({ label: c.company.name, detail: c.status.replace("_", " "), href: `/ops/clients/${c.id}` })),
  "customers.support_issues": async (db, p) =>
    (
      await db.supportTicket.findMany({
        where: { createdAt: inRange(p) },
        include: { client: { include: { company: { select: { name: true } } } } },
      })
    ).map((t) => ({
      label: `${t.number} ${t.title}`,
      detail: t.client.company.name,
      href: `/ops/support?focus=${t.id}`,
    })),
  "customers.upsell_opportunities": async (db, p) =>
    (
      await db.opportunity.findMany({
        where: { deletedAt: null, type: { not: "new_business" }, createdAt: inRange(p) },
        include: { company: { select: { name: true } } },
      })
    ).map((o) => ({ label: `${o.number} ${o.company.name}`, detail: o.title, href: `/crm/opportunities/${o.id}` })),

  "hr.headcount": async (db) =>
    (
      await db.employee.findMany({
        where: { status: { in: ["onboarding", "active", "notice"] } },
        orderBy: { fullName: "asc" },
      })
    ).map((e) => ({ label: `${e.empNo} ${e.fullName}`, detail: e.jobTitle, href: `/hr/employees/${e.id}` })),
  "hr.open_roles": async (db) =>
    (await db.recruitment.findMany({ where: { status: "open" } })).map((r) => ({
      label: r.title,
      detail: r.department,
      href: "/hr/recruitment",
    })),

  "renewals.due_30": async (db, p, now) => {
    const today = toDateKey(asAt(p, now), TIME_ZONE);
    return (
      await db.renewalItem.findMany({
        where: {
          deletedAt: null,
          status: { in: [...LIVE_RENEWAL] },
          renewalDate: { lte: dateOnly(addDaysToKey(today, 30)) },
        },
        orderBy: { renewalDate: "asc" },
      })
    ).map((r) => ({ label: r.name, detail: day(r.renewalDate), href: `/renewals/${r.id}` }));
  },
  "renewals.unpaid": async (db) =>
    (await db.renewalItem.findMany({ where: { deletedAt: null, status: { in: ["due", "lapsed"] } } })).map((r) => ({
      label: r.name,
      detail: r.status,
      href: `/renewals/${r.id}`,
    })),
  "renewals.value_90": async (db, p, now) => {
    const today = toDateKey(asAt(p, now), TIME_ZONE);
    return (
      await db.renewalItem.findMany({
        where: {
          deletedAt: null,
          status: { in: [...LIVE_RENEWAL] },
          renewalDate: { lte: dateOnly(addDaysToKey(today, 90)) },
        },
        orderBy: { renewalDate: "asc" },
      })
    ).map((r) => ({
      label: r.name,
      detail: day(r.renewalDate),
      href: `/renewals/${r.id}`,
      amount: lkr(r.cost, r.fxRate),
    }));
  },

  "health.open_opps_complete": async (db) =>
    (await openOpps(db)).map((o) => ({
      label: `${o.number} ${o.company.name}`,
      detail: o.nextAction ?? "no next action",
      href: `/crm/opportunities/${o.id}`,
      included: !!o.nextAction && !!o.nextActionDueAt,
    })),
  "health.leads_contacted_1wd": async (db, p, now) =>
    (await db.lead.findMany({ where: { createdAt: inRange(p) } }))
      .filter((l) => l.firstContactedAt || l.firstContactDueAt <= now)
      .map((l) => ({
        label: `${l.number} ${l.companyName}`,
        detail: l.firstContactedAt ? `contacted ${day(l.firstContactedAt)}` : "not contacted",
        href: l.opportunityId ? `/crm/opportunities/${l.opportunityId}` : undefined,
        included: !!l.firstContactedAt && l.firstContactedAt <= l.firstContactDueAt,
      })),
  "health.renewals_paid_on_time": async (db, p) =>
    (
      await db.renewalEvent.findMany({
        where: { stage: "paid", paidAt: inRange(p) },
        include: { renewal: { select: { id: true, name: true } } },
      })
    ).map((e) => ({
      label: e.renewal.name,
      detail: e.decision === "on_time" ? "on time" : "late",
      href: `/renewals/${e.renewal.id}`,
      included: e.decision === "on_time",
    })),
  "health.expenses_receipt_approval": async (db, p) =>
    (
      await db.expense.findMany({
        where: { deletedAt: null, status: { in: ["approved", "paid"] }, date: inDateRange(p) },
      })
    ).map((e) => ({
      label: `${e.number} ${e.payeeName}`,
      detail:
        [e.receiptFileId ? null : "no receipt", e.approvedAt || e.approvedVia ? null : "no approval"]
          .filter(Boolean)
          .join(", ") || "complete",
      href: `/finance/expenses?focus=${e.id}`,
      included: !!e.receiptFileId && !!(e.approvedAt || e.approvedVia),
    })),
  "health.overdue_tasks_7d": async (db, p, now) =>
    (
      await db.task.findMany({
        where: { deletedAt: null, status: OPEN_TASK, dueAt: { lt: new Date(asAt(p, now).getTime() - 7 * 86400_000) } },
        include: { owner: { select: { name: true } } },
      })
    ).map((t) =>
      t.isPrivate
        ? { label: "Private task", detail: t.owner?.name }
        : { label: t.title, detail: t.owner?.name, href: `/tasks?focus=${t.id}` },
    ),
};

/** E-73: the lists a salesperson may open, narrowed to their own rows (src/server/services/dashboards.ts). */
export const OWN_ROWS: Record<string, (db: Db, p: Period, now: Date, ownerIds: string[]) => Promise<DrillRow[]>> = {
  "health.overdue_tasks_7d": async (db, p, now, ownerIds) =>
    (
      await db.task.findMany({
        where: {
          deletedAt: null,
          ownerId: { in: ownerIds },
          isPrivate: false,
          status: OPEN_TASK,
          dueAt: { lt: new Date(asAt(p, now).getTime() - 7 * 86400_000) },
        },
        include: { owner: { select: { name: true } } },
      })
    ).map((t) => ({ label: t.title, detail: t.owner?.name, href: `/tasks?focus=${t.id}` })),
  "health.open_opps_complete": async (db, _p, _now, ownerIds) =>
    (
      await db.opportunity.findMany({
        where: { deletedAt: null, stage: { in: OPEN_STAGES }, ownerId: { in: ownerIds } },
        include: { company: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      })
    ).map((o) => ({
      label: `${o.number} ${o.company.name}`,
      detail: o.nextAction ?? "no next action",
      href: `/crm/opportunities/${o.id}`,
      included: !!o.nextAction && !!o.nextActionDueAt,
    })),
  "health.leads_contacted_1wd": async (db, p, now, ownerIds) =>
    (await db.lead.findMany({ where: { createdAt: inRange(p), ownerId: { in: ownerIds } } }))
      .filter((l) => l.firstContactedAt || l.firstContactDueAt <= now)
      .map((l) => ({
        label: `${l.number} ${l.companyName}`,
        detail: l.firstContactedAt ? `contacted ${day(l.firstContactedAt)}` : "not contacted",
        href: l.opportunityId ? `/crm/opportunities/${l.opportunityId}` : undefined,
        included: !!l.firstContactedAt && l.firstContactedAt <= l.firstContactDueAt,
      })),
};

export function drillTotal(rows: DrillRow[], unit: string): Prisma.Decimal | null {
  if (unit === "count") return dec(rows.length);
  if (unit === "lkr") return rows.reduce((t, r) => t.plus(r.amount ?? 0), dec(0));
  if (unit === "pct")
    return rows.length
      ? dec(rows.filter((r) => r.included).length)
          .times(100)
          .dividedBy(rows.length)
          .toDecimalPlaces(1)
      : null;
  return null;
}
