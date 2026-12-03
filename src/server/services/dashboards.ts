/**
 * Domain dashboards (7.9, MGT-05, DSH-S1, DSH-S2, DSH-S3).
 *
 *  • Sales, Finance, Operations, Customers, HR and Renewals — each behind its
 *    module's access area (DSH-S1: Sales opening Finance → 403, audited)
 *  • limited Finance (Admin/Ops) sees only the recurring-costs and renewals widgets (DSH-S2)
 *  • every KPI tile drills into the records behind it, which add up to the number (DSH-S3)
 *  • filterable by period; the Sales dashboard also by owner and business unit
 *  • E-73: a salesperson's Sales dashboard counts their own work; company-wide CRM and project numbers are closed
 */
import type { OpportunityStage } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { crmPeople, ownWorkOnly } from "@/server/policies/crm-scope";
import type { Area } from "@/server/policies/matrix";
import { KPI_BY_KEY, meetsTarget } from "@/server/kpi/definitions";
import { DRILLS, OWN_ROWS, drillTotal } from "@/server/kpi/drill";
import { kpiValue } from "@/server/kpi/cached";
import { pipelineByStage } from "@/server/services/command";
import { receivables } from "@/server/services/finance/invoices";
import { DEFAULT_PROBABILITY, OPEN_STAGES } from "@/lib/crm";
import { dec, roundMoney } from "@/lib/money";
import { dateOnly, periodContaining, periodFromKey, shiftPeriod, type Period } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

export const DOMAINS = {
  sales: {
    label: "Sales",
    area: "crm" as Area,
    kpis: [
      "sales.new_leads",
      "sales.contacted",
      "sales.qualified",
      "sales.meetings",
      "sales.proposals_sent",
      "sales.pipeline_value",
      "sales.pipeline_weighted",
      "sales.win_rate",
      "sales.closed_revenue",
    ],
  },
  finance: {
    label: "Finance",
    area: "finance" as Area,
    kpis: [
      "finance.revenue",
      "finance.revenue_collected",
      "finance.expenses",
      "finance.gross_position",
      "finance.net_position",
      "finance.outstanding",
      "finance.overdue",
    ],
  },
  operations: {
    label: "Operations",
    area: "projects" as Area,
    kpis: ["ops.active_projects", "ops.completed_projects", "ops.overdue_tasks", "ops.delivery_cycle_days"],
  },
  customers: {
    label: "Customers",
    area: "crm" as Area,
    kpis: [
      "customers.new",
      "customers.active",
      "customers.support_issues",
      "customers.churn_rate",
      "customers.upsell_opportunities",
    ],
  },
  hr: { label: "HR", area: "hr" as Area, kpis: ["hr.headcount", "hr.open_roles"] },
  renewals: {
    label: "Renewals",
    area: "renewals" as Area,
    kpis: ["renewals.due_30", "renewals.unpaid", "renewals.value_90"],
  },
} as const;
export type Domain = keyof typeof DOMAINS;

/** E-73: company-wide customer and project numbers are not a salesperson's own work. */
function companyWideOnly(user: UserActor, area: Area, domain?: Domain): boolean {
  return (
    ownWorkOnly(user) &&
    domain !== "sales" &&
    (area === "crm" || (area === "projects" && user.access.projects !== "full"))
  );
}

export function visibleDomains(user: UserActor): Domain[] {
  return (Object.keys(DOMAINS) as Domain[]).filter(
    (d) => hasArea(user, DOMAINS[d].area, "limited") && !companyWideOnly(user, DOMAINS[d].area, d),
  );
}

export function periodOptions(now: Date): Period[] {
  const month = periodContaining("month", now);
  return [
    month,
    shiftPeriod(month, -1),
    periodContaining("quarter", now),
    shiftPeriod(periodContaining("quarter", now), -1),
    periodContaining("year", now),
  ];
}

export function resolvePeriod(key: string | undefined, now: Date): Period {
  if (!key) return periodContaining("month", now);
  try {
    return periodFromKey(key);
  } catch {
    throw new ValidationError("Unknown period.");
  }
}

interface SalesScope {
  ownerIds?: string[];
  businessUnitId?: string;
}

/** Leads created (or first contacted) in the period, for some owners and/or one unit. A lead keeps only its opportunity's id (no relation), so a unit filter finds that unit's opportunities first. */
async function leadsIn(
  p: Period,
  scope: SalesScope,
  unit: object,
  date: "createdAt" | "firstContactedAt" = "createdAt",
): Promise<number> {
  const where = { [date]: { gte: p.from, lt: p.to }, ...(scope.ownerIds ? { ownerId: { in: scope.ownerIds } } : {}) };
  if (!scope.businessUnitId) return prisma.lead.count({ where });
  const ids = (await prisma.opportunity.findMany({ where: { deletedAt: null, ...unit }, select: { id: true } })).map(
    (o) => o.id,
  );
  return prisma.lead.count({ where: { ...where, opportunityId: { in: ids } } });
}

/** Sales figures for some owners and/or one business unit (the registry KPIs are company-wide). */
async function salesScoped(p: Period, scope: SalesScope) {
  // E-54: counts match the main unit or any extra unit ticked; money (pipeline value, closed revenue)
  // stays with the main unit only, as in the P&L — so unit totals never exceed the company total.
  const unit = scope.businessUnitId
    ? { OR: [{ businessUnitId: scope.businessUnitId }, { extraUnitIds: { has: scope.businessUnitId } }] }
    : {};
  const owner = scope.ownerIds ? { ownerId: { in: scope.ownerIds } } : {};
  const opp = { deletedAt: null, ...owner, ...unit };
  const oppMoney = {
    deletedAt: null,
    ...owner,
    ...(scope.businessUnitId ? { businessUnitId: scope.businessUnitId } : {}),
  };
  const [leads, contacted, qualified, meetings, open, closed, deals, proposals] = await Promise.all([
    leadsIn(p, scope, unit),
    leadsIn(p, scope, unit, "firstContactedAt"),
    prisma.opportunityStageChange.groupBy({
      by: ["opportunityId"],
      where: { toStage: "QUALIFIED", at: { gte: p.from, lt: p.to }, opportunity: opp },
    }),
    prisma.activity.count({
      where: {
        type: { in: ["meeting", "visit"] },
        occurredAt: { gte: p.from, lt: p.to },
        ...owner,
        ...(scope.businessUnitId ? { opportunity: { deletedAt: null, ...unit } } : {}),
      },
    }),
    prisma.opportunity.findMany({
      where: { ...oppMoney, stage: { in: OPEN_STAGES } },
      select: { stage: true, potentialValue: true, fxRate: true, probability: true },
    }),
    prisma.opportunity.findMany({
      where: { ...opp, stage: { in: ["WON", "LOST"] }, closedAt: { gte: p.from, lt: p.to } },
      select: { stage: true },
    }),
    prisma.deal.findMany({
      where: { wonAt: { gte: p.from, lt: p.to }, cancelledAt: null, opportunity: oppMoney },
      select: { finalValue: true, fxRate: true },
    }),
    prisma.proposal.count({ where: { sentAt: { gte: p.from, lt: p.to }, opportunity: opp } }),
  ]);
  const value = open
    .filter((o) => o.potentialValue)
    .reduce((t, o) => t.plus(o.potentialValue!.times(o.fxRate)), dec(0));
  const weighted = open
    .filter((o) => o.potentialValue)
    .reduce(
      (t, o) =>
        t.plus(
          o
            .potentialValue!.times(o.fxRate)
            .times(o.probability ?? DEFAULT_PROBABILITY[o.stage as OpportunityStage])
            .dividedBy(100),
        ),
      dec(0),
    );
  const won = closed.filter((c) => c.stage === "WON").length;
  return [
    { key: "sales.new_leads", value: dec(leads) },
    { key: "sales.contacted", value: dec(contacted) },
    { key: "sales.qualified", value: dec(qualified.length) },
    { key: "sales.meetings", value: dec(meetings) },
    { key: "sales.proposals_sent", value: dec(proposals) },
    { key: "sales.pipeline_value", value: roundMoney(value) },
    { key: "sales.pipeline_weighted", value: roundMoney(weighted) },
    {
      key: "sales.win_rate",
      value: closed.length ? dec(won).times(100).dividedBy(closed.length).toDecimalPlaces(1) : null,
    },
    {
      key: "sales.closed_revenue",
      value: roundMoney(deals.reduce((t, d) => t.plus(d.finalValue.times(d.fxRate)), dec(0))),
    },
  ];
}

export async function dashboard(
  actor: Actor,
  domain: Domain,
  periodKey: string | undefined,
  scope: { ownerId?: string; businessUnitId?: string } = {},
  now: Date = new Date(),
) {
  const ctx = { action: "dashboard.view", entityType: "Dashboard", entityId: domain };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "insight", "limited", ctx);
  const def = DOMAINS[domain];
  if (!def) throw new ValidationError("Unknown dashboard.");
  if (!hasArea(user, def.area, "limited") || companyWideOnly(user, def.area, domain)) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { area: def.area } });
    throw new ForbiddenError(`The ${def.label} dashboard needs ${def.label} access.`);
  }
  const p = resolvePeriod(periodKey, now);
  const limitedFinance = domain === "finance" && user.access.finance !== "full";
  // E-73: a salesperson's own numbers; picking another owner is refused, not ignored.
  const people = crmPeople(user);
  if (domain === "sales" && people && scope.ownerId && !people.includes(scope.ownerId)) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "owner outside own work" } });
    throw new ForbiddenError("You can only see your own work.");
  }
  const ownerIds = scope.ownerId ? [scope.ownerId] : (people ?? undefined);
  const scoped = domain === "sales" && !!(ownerIds || scope.businessUnitId);
  // Tiles and widgets load together.
  const [values, widgetData] = await Promise.all([
    limitedFinance
      ? Promise.resolve([])
      : scoped
        ? salesScoped(p, { ownerIds, businessUnitId: scope.businessUnitId })
        : Promise.all(def.kpis.map(async (key) => ({ key, value: await kpiValue(key, p, now) }))),
    widgets(user, domain, p, limitedFinance, now),
  ]);
  const tiles: {
    key: string;
    label: string;
    unit: string;
    value: string | null;
    target?: { value: number; direction: string };
    ok: boolean | null;
    drill: boolean;
  }[] = values.map((v) => {
    const k = KPI_BY_KEY.get(v.key)!;
    return {
      key: k.key,
      label: k.label,
      unit: k.unit,
      value: v.value === null ? null : v.value.toString(),
      target: k.target,
      ok: meetsTarget(k, v.value),
      drill: !scoped && !!DRILLS[k.key],
    };
  });
  return { domain, label: def.label, period: p, tiles, limitedFinance, widgets: widgetData };
}

async function widgets(user: UserActor, domain: Domain, p: Period, limitedFinance: boolean, now: Date) {
  const today = toDateKey(now, TIME_ZONE);
  switch (domain) {
    case "sales": {
      const [leads, sourceRows, pipeline] = await Promise.all([
        prisma.lead.groupBy({
          by: ["sourceId"],
          where: {
            createdAt: { gte: p.from, lt: p.to },
            ...(crmPeople(user) ? { ownerId: { in: crmPeople(user)! } } : {}),
          },
          _count: { _all: true },
        }),
        prisma.leadSource.findMany(),
        pipelineByStage(now, crmPeople(user)),
      ]);
      const sources = new Map(sourceRows.map((s) => [s.id, s.label]));
      return {
        pipeline,
        leadsBySource: leads
          .map((l) => ({ label: l.sourceId ? (sources.get(l.sourceId) ?? "Other") : "Not set", count: l._count._all }))
          .sort((a, b) => b.count - a.count),
      };
    }
    case "finance": {
      // Limited Finance sees only the first two (DSH-S2) — the others are not even queried for them.
      const [recurring, renewals, upcoming, aging] = await Promise.all([
        prisma.recurringExpense.findMany({
          where: { active: true },
          include: { vendor: { select: { name: true } } },
          orderBy: { nextDueDate: "asc" },
          take: 10,
        }),
        prisma.renewalItem.findMany({
          where: {
            deletedAt: null,
            status: { notIn: ["cancelled", "draft"] },
            renewalDate: { lte: dateOnly(addDaysToKey(today, 60)) },
          },
          orderBy: { renewalDate: "asc" },
          take: 10,
        }),
        limitedFinance
          ? Promise.resolve([])
          : prisma.expense.findMany({
              where: { deletedAt: null, status: { in: ["approved", "pending_approval"] } },
              orderBy: { date: "asc" },
              take: 10,
            }),
        limitedFinance ? Promise.resolve(null) : receivables(user, now),
      ]);
      const base = {
        recurring: recurring.map((r) => ({
          id: r.id,
          label: `${r.name} — ${r.vendor.name}`,
          amount: roundMoney(r.amount.times(r.fxRate)).toFixed(2),
          due: r.nextDueDate.toISOString().slice(0, 10),
          cycle: r.cycle,
        })),
        renewals: renewals.map((r) => ({
          id: r.id,
          label: r.name,
          amount: roundMoney(r.cost.times(r.fxRate)).toFixed(2),
          due: r.renewalDate.toISOString().slice(0, 10),
        })),
      };
      if (limitedFinance || !aging) return base;
      return {
        ...base,
        aging: aging.buckets,
        upcoming: upcoming.map((e) => ({
          id: e.id,
          label: `${e.number} ${e.payeeName}`,
          amount: e.baseAmount.toFixed(2),
          due: (e.nextActionDueAt ?? e.date).toISOString().slice(0, 10),
        })),
      };
    }
    case "operations": {
      const [byStage, milestones] = await Promise.all([
        prisma.project.groupBy({ by: ["stage"], where: { deletedAt: null }, _count: { _all: true } }),
        prisma.milestone.findMany({
          where: { dueDate: { gte: dateOnly(p.fromKey), lt: dateOnly(p.toKey) } },
          select: { status: true, dueDate: true },
        }),
      ]);
      const late = milestones.filter(
        (m) => ["planned", "in_progress"].includes(m.status) && m.dueDate.toISOString().slice(0, 10) < today,
      ).length;
      return {
        byStage: byStage.map((s) => ({ stage: s.stage, count: s._count._all })),
        milestones: {
          total: milestones.length,
          done: milestones.filter((m) => m.status === "done" || m.status === "approved").length,
          late,
        },
      };
    }
    case "customers": {
      const [byStatus, breached, health] = await Promise.all([
        prisma.client.groupBy({ by: ["status"], _count: { _all: true } }),
        prisma.supportTicket.count({
          where: { status: { in: ["open", "in_progress", "waiting_client"] }, breachedAt: { not: null } },
        }),
        prisma.healthCheck.findMany({
          where: { completedAt: { gte: p.from, lt: p.to } },
          include: { client: { include: { company: { select: { name: true } } } } },
          orderBy: { completedAt: "desc" },
          take: 10,
        }),
      ]);
      return {
        byStatus: byStatus.map((s) => ({ status: s.status, count: s._count._all })),
        breached,
        health: health.map((h) => ({
          id: h.clientId,
          label: h.client.company.name,
          score: h.score?.toString() ?? "—",
          atRisk: h.churnRisk,
        })),
      };
    }
    case "hr": {
      const [leave, run, trainings, reviews] = await Promise.all([
        prisma.leaveRequest.findMany({
          where: { status: "approved", startDate: { lt: dateOnly(p.toKey) }, endDate: { gte: dateOnly(p.fromKey) } },
          include: { leaveType: { select: { name: true } } },
        }),
        prisma.payrollRun.findFirst({ where: { period: periodContaining("month", now).key } }),
        prisma.training.aggregate({
          where: { date: { gte: dateOnly(p.fromKey), lt: dateOnly(p.toKey) } },
          _count: { _all: true },
          _sum: { cost: true },
        }),
        prisma.performanceReview.count({ where: { createdAt: { gte: p.from, lt: p.to } } }),
      ]);
      const byType = new Map<string, number>();
      for (const l of leave) byType.set(l.leaveType.name, (byType.get(l.leaveType.name) ?? 0) + Number(l.days));
      return {
        leave: [...byType.entries()].map(([type, days]) => ({ type, days })),
        payroll: run ? { period: run.period, status: run.status } : null,
        trainings: { count: trainings._count._all, cost: (trainings._sum.cost ?? dec(0)).toFixed(2) },
        reviews,
      };
    }
    case "renewals": {
      const live = await prisma.renewalItem.findMany({
        where: { deletedAt: null, status: { notIn: ["cancelled", "draft"] } },
        select: { renewalDate: true, cost: true, fxRate: true },
      });
      const within = (days: number) =>
        live.filter((r) => r.renewalDate.toISOString().slice(0, 10) <= addDaysToKey(today, days)).length;
      const months = Array.from({ length: 6 }, (_, i) => shiftPeriod(periodContaining("month", now), i));
      return {
        windows: [
          { label: "≤ 30 days", count: within(30) },
          { label: "≤ 60 days", count: within(60) },
          { label: "≤ 90 days", count: within(90) },
        ],
        byMonth: months.map((m) => ({
          label: m.label,
          amount: roundMoney(
            live
              .filter((r) => r.renewalDate >= dateOnly(m.fromKey) && r.renewalDate < dateOnly(m.toKey))
              .reduce((t, r) => t.plus(r.cost.times(r.fxRate)), dec(0)),
          ).toFixed(2),
        })),
      };
    }
  }
}

/** DSH-S3: the records behind one KPI for one period, with their total. */
export async function drillDown(actor: Actor, key: string, periodKey: string | undefined, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "kpi.drill", entityType: "Kpi", entityId: key });
  const k = KPI_BY_KEY.get(key);
  const fn = DRILLS[key];
  if (!k || !fn) throw new ValidationError("This number has no list behind it.");
  // E-73: these lists name everyone's leads, opportunities and tasks; a salesperson gets their own rows where there
  // are any to give, and otherwise no list.
  const ownRows = ownWorkOnly(user) ? OWN_ROWS[key] : undefined;
  if (
    !hasArea(user, k.area, "limited") ||
    (ownWorkOnly(user) && !ownRows && (companyWideOnly(user, k.area) || k.area === "adoption"))
  ) {
    await writeAudit(prisma, { actor, action: "kpi.drill", entityType: "Kpi", entityId: key, outcome: "denied" });
    throw new ForbiddenError();
  }
  const p = resolvePeriod(periodKey, now);
  if (ownRows) {
    const rows = await ownRows(prisma, p, now, crmPeople(user)!);
    const total = drillTotal(rows, k.unit)?.toString() ?? null;
    return { kpi: k, period: p, rows, value: total, total };
  }
  const [rows, value] = await Promise.all([fn(prisma, p, now), k.compute(prisma, p, now)]);
  return {
    kpi: k,
    period: p,
    rows,
    value: value?.toString() ?? null,
    total: drillTotal(rows, k.unit)?.toString() ?? null,
  };
}

export async function dashboardFilters(actor: Actor) {
  const user = await requireHuman(actor, { action: "dashboard.filters", entityType: "Dashboard" });
  const people = crmPeople(user);
  const [owners, units] = await Promise.all([
    prisma.user.findMany({
      where: {
        status: "active",
        ...(people ? { id: { in: people } } : {}),
        roles: { some: { role: { key: { in: ["sales", "owner"] } } } },
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.businessUnit.findMany({
      where: { active: true },
      select: { id: true, name: true },
      orderBy: { sortOrder: "asc" },
    }),
  ]);
  return { owners, units };
}
