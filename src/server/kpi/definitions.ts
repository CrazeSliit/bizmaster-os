/**
 * KPI definitions (MGT-05, 7.9, Section 10) — one registry used by the CEO
 * dashboard, goals (MGT-03), domain dashboards, review packs and the
 * system-health page. Formulas are documented in docs/KPIS.md.
 *
 * Money KPIs are in LKR: each amount × its stored fxRate (rule 17.3).
 * Flow KPIs sum over the period [from, to); stock KPIs read the state at `to`
 * (or now, whichever is earlier).
 */
import type { OpportunityStage, Prisma } from "@prisma/client";
import type { Db } from "@/server/db";
import type { Area } from "@/server/policies/matrix";
import { DEFAULT_PROBABILITY, OPEN_STAGES } from "@/lib/crm";
import { dec } from "@/lib/money";
import { dateOnly, type Period } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { computePnl } from "@/server/services/finance/pnl";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

export type KpiUnit = "lkr" | "count" | "pct" | "days";
export type KpiDomain = "sales" | "finance" | "operations" | "customers" | "hr" | "renewals" | "health";

export interface KpiTarget {
  value: number;
  /** "up": at least the target is good; "down": at most the target is good. */
  direction: "up" | "down";
}

export interface KpiDef {
  key: string;
  label: string;
  domain: KpiDomain;
  unit: KpiUnit;
  /** Area (at least limited) needed to see this KPI — dashboards go through the same policy layer as lists (Section 10). */
  area: Area;
  kind: "flow" | "stock";
  /** The formula in words (docs/KPIS.md). */
  formula: string;
  target?: KpiTarget;
  /** Usable as a goal metric (MGT-03). */
  goalMetric?: boolean;
  /** The list behind the number (DSH-S3 drill-down). */
  drill?: string;
  compute: (db: Db, p: Period, now: Date) => Promise<Prisma.Decimal | null>;
}

const sum = (rows: { amount: Prisma.Decimal; fx: Prisma.Decimal }[]) =>
  rows.reduce((t, r) => t.plus(r.amount.times(r.fx)), dec(0));
const count = (n: number) => dec(n);
const pct = (num: number, den: number) => (den === 0 ? null : dec(num).times(100).dividedBy(den).toDecimalPlaces(1));
/** Stock KPIs read "as at" the end of the period, never in the future. */
const asAt = (p: Period, now: Date) => (p.to < now ? p.to : now);
const inRange = (p: Period) => ({ gte: p.from, lt: p.to });
const inDateRange = (p: Period) => ({ gte: dateOnly(p.fromKey), lt: dateOnly(p.toKey) });

const LIVE_RENEWAL = ["active", "reviewing", "budget_confirmed", "payment_prepared", "due", "lapsed"] as const;
const ACTIVE_PROJECT = ["planning", "execution", "go_live", "support", "renewal"] as const;

async function expensesIn(db: Db, p: Period) {
  const rows = await db.expense.findMany({
    where: { deletedAt: null, status: { in: ["approved", "paid"] }, date: inDateRange(p) },
    select: { baseAmount: true },
  });
  return rows.reduce((t, r) => t.plus(r.baseAmount), dec(0));
}

async function outstanding(db: Db, p: Period, now: Date, overdueOnly: boolean) {
  const rows = await db.invoice.findMany({
    where: {
      status: { in: ["approved", "sent", "partly_paid", "overdue"] },
      ...(overdueOnly ? { dueDate: { lt: dateOnly(toDateKey(asAt(p, now), TIME_ZONE)) } } : {}),
    },
    select: { total: true, amountPaid: true, creditApplied: true, fxRate: true },
  });
  return rows.reduce((t, r) => t.plus(r.total.minus(r.amountPaid).minus(r.creditApplied).times(r.fxRate)), dec(0));
}

async function closedDeals(db: Db, p: Period) {
  return db.opportunity.findMany({
    where: { deletedAt: null, stage: { in: ["WON", "LOST"] }, closedAt: inRange(p) },
    select: { stage: true, potentialValue: true, fxRate: true, deal: { select: { finalValue: true, fxRate: true } } },
  });
}

async function openPipeline(db: Db) {
  return db.opportunity.findMany({
    where: { deletedAt: null, stage: { in: OPEN_STAGES } },
    select: { stage: true, potentialValue: true, fxRate: true, probability: true },
  });
}

async function renewalsPaidOnTime(db: Db, p: Period) {
  const paid = await db.renewalEvent.findMany({
    where: { stage: "paid", paidAt: inRange(p) },
    select: { decision: true },
  });
  return pct(paid.filter((e) => e.decision === "on_time").length, paid.length);
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export const KPIS: KpiDef[] = [
  // ─── Sales ────────────────────────────────────────────────────────────────
  {
    key: "sales.new_leads",
    label: "New leads",
    domain: "sales",
    unit: "count",
    area: "crm",
    kind: "flow",
    goalMetric: true,
    formula: "Leads created in the period (all channels).",
    drill: "/crm/leads",
    compute: async (db, p) => count(await db.lead.count({ where: { createdAt: inRange(p) } })),
  },
  {
    key: "sales.contacted",
    label: "Leads contacted",
    domain: "sales",
    unit: "count",
    area: "crm",
    kind: "flow",
    formula: "Leads whose first two-way conversation happened in the period.",
    drill: "/crm/leads",
    compute: async (db, p) => count(await db.lead.count({ where: { firstContactedAt: inRange(p) } })),
  },
  {
    key: "sales.qualified",
    label: "Qualified",
    domain: "sales",
    unit: "count",
    area: "crm",
    kind: "flow",
    formula: "Projects moved into Qualified in the period (each counted once).",
    drill: "/crm/opportunities?view=all",
    compute: async (db, p) =>
      count(
        (
          await db.opportunityStageChange.groupBy({
            by: ["opportunityId"],
            where: { toStage: "QUALIFIED", at: inRange(p) },
          })
        ).length,
      ),
  },
  {
    key: "sales.meetings",
    label: "Meetings and visits",
    domain: "sales",
    unit: "count",
    area: "crm",
    kind: "flow",
    formula: "Activities of type meeting or visit held in the period.",
    drill: "/crm/activities?view=all&type=meeting",
    compute: async (db, p) =>
      count(await db.activity.count({ where: { type: { in: ["meeting", "visit"] }, occurredAt: inRange(p) } })),
  },
  {
    key: "sales.proposals_sent",
    label: "Proposals sent",
    domain: "sales",
    unit: "count",
    area: "crm",
    kind: "flow",
    formula: "Proposal versions sent in the period.",
    drill: "/crm/proposals?view=sent",
    compute: async (db, p) => count(await db.proposal.count({ where: { sentAt: inRange(p) } })),
  },
  {
    key: "sales.pipeline_value",
    label: "Pipeline value",
    domain: "sales",
    unit: "lkr",
    area: "crm",
    kind: "stock",
    formula: "Σ potential value of open projects, in LKR.",
    drill: "/crm/opportunities",
    compute: async (db) =>
      sum(
        (await openPipeline(db))
          .filter((o) => o.potentialValue)
          .map((o) => ({ amount: o.potentialValue!, fx: o.fxRate })),
      ),
  },
  {
    key: "sales.pipeline_weighted",
    label: "Weighted pipeline",
    domain: "sales",
    unit: "lkr",
    area: "crm",
    kind: "stock",
    formula:
      "Σ open value × stage probability (Lead 5, Contacted 10, Qualified 20, Meeting 30, Requirement 40, Proposal 55, Negotiation 75 — or the project's own probability).",
    drill: "/crm/opportunities",
    compute: async (db) =>
      (await openPipeline(db))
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
        )
        .toDecimalPlaces(2),
  },
  {
    key: "sales.win_rate",
    label: "Win rate",
    domain: "sales",
    unit: "pct",
    area: "crm",
    kind: "flow",
    formula: "Won ÷ (Won + Lost), projects closed in the period (count).",
    compute: async (db, p) => {
      const closed = await closedDeals(db, p);
      return pct(closed.filter((o) => o.stage === "WON").length, closed.length);
    },
  },
  {
    key: "sales.win_rate_value",
    label: "Win rate (value)",
    domain: "sales",
    unit: "pct",
    area: "crm",
    kind: "flow",
    formula: "Won value ÷ (Won + Lost value), closed in the period, in LKR.",
    compute: async (db, p) => {
      const closed = await closedDeals(db, p);
      const value = (o: (typeof closed)[number]) =>
        o.deal ? o.deal.finalValue.times(o.deal.fxRate) : (o.potentialValue ?? dec(0)).times(o.fxRate);
      const won = closed.filter((o) => o.stage === "WON").reduce((t, o) => t.plus(value(o)), dec(0));
      const all = closed.reduce((t, o) => t.plus(value(o)), dec(0));
      return all.isZero() ? null : won.times(100).dividedBy(all).toDecimalPlaces(1);
    },
  },
  {
    key: "sales.closed_revenue",
    label: "Closed revenue",
    domain: "sales",
    unit: "lkr",
    area: "crm",
    kind: "flow",
    goalMetric: true,
    formula: "Σ final value of deals won in the period, in LKR.",
    drill: "/crm/opportunities?view=all",
    compute: async (db, p) =>
      sum(
        (
          await db.deal.findMany({
            where: { wonAt: inRange(p), cancelledAt: null },
            select: { finalValue: true, fxRate: true },
          })
        ).map((d) => ({ amount: d.finalValue, fx: d.fxRate })),
      ),
  },

  // ─── Finance ──────────────────────────────────────────────────────────────
  {
    key: "finance.revenue_collected",
    label: "Revenue collected",
    domain: "finance",
    unit: "lkr",
    area: "finance",
    kind: "flow",
    goalMetric: true,
    formula: "Σ payments received in the period (bounced cheques excluded), in LKR.",
    drill: "/finance/payments",
    compute: async (db, p) =>
      sum(
        (
          await db.payment.findMany({
            where: { receivedOn: inDateRange(p), status: { not: "bounced" } },
            select: { amount: true, fxRate: true },
          })
        ).map((r) => ({ amount: r.amount, fx: r.fxRate })),
      ),
  },
  {
    key: "finance.revenue",
    label: "Revenue (invoiced)",
    domain: "finance",
    unit: "lkr",
    area: "finance",
    kind: "flow",
    goalMetric: true,
    formula:
      "Invoices issued in the period, net of discount and excluding tax, in LKR at the issue-date rate, less credit notes issued in the period (same as the management P&L).",
    drill: "/finance/invoices",
    compute: async (db, p) => dec((await computePnl(db, p)).revenue),
  },
  {
    key: "finance.expenses",
    label: "Expenses",
    domain: "finance",
    unit: "lkr",
    area: "finance",
    kind: "flow",
    formula: "Σ approved and paid expenses dated in the period (payroll included), in LKR.",
    drill: "/finance/expenses",
    compute: (db, p) => expensesIn(db, p),
  },
  {
    key: "finance.gross_position",
    label: "Gross position",
    domain: "finance",
    unit: "lkr",
    area: "finance",
    kind: "flow",
    formula: "Revenue (invoiced) − direct costs (expense categories flagged direct).",
    compute: async (db, p) => dec((await computePnl(db, p)).gross),
  },
  {
    key: "finance.net_position",
    label: "Net position",
    domain: "finance",
    unit: "lkr",
    area: "finance",
    kind: "flow",
    goalMetric: true,
    formula: "Revenue (invoiced) + realised FX gains − all expenses including payroll − write-offs (management P&L).",
    compute: async (db, p) => dec((await computePnl(db, p)).net),
  },
  {
    key: "finance.outstanding",
    label: "Outstanding invoices",
    domain: "finance",
    unit: "lkr",
    area: "finance",
    kind: "stock",
    formula: "Σ unpaid balance of approved, sent, partly paid and overdue invoices, in LKR.",
    drill: "/finance/invoices?view=outstanding",
    compute: (db, p, now) => outstanding(db, p, now, false),
  },
  {
    key: "finance.overdue",
    label: "Overdue invoices",
    domain: "finance",
    unit: "lkr",
    area: "finance",
    kind: "stock",
    formula: "Σ unpaid balance of invoices past their due date, in LKR.",
    drill: "/finance/invoices?view=overdue",
    compute: (db, p, now) => outstanding(db, p, now, true),
  },

  // ─── Operations ───────────────────────────────────────────────────────────
  {
    key: "ops.active_projects",
    label: "Active deliveries",
    domain: "operations",
    unit: "count",
    area: "projects",
    kind: "stock",
    formula: "Projects in planning, execution, go-live, support or renewal.",
    drill: "/ops/projects",
    compute: async (db) =>
      count(await db.project.count({ where: { deletedAt: null, stage: { in: [...ACTIVE_PROJECT] } } })),
  },
  {
    key: "ops.completed_projects",
    label: "Completed deliveries",
    domain: "operations",
    unit: "count",
    area: "projects",
    kind: "flow",
    goalMetric: true,
    formula: "Projects closed in the period (definition of done met).",
    drill: "/ops/projects?view=closed",
    compute: async (db, p) =>
      count(await db.project.count({ where: { deletedAt: null, stage: "closed", closedAt: inRange(p) } })),
  },
  {
    key: "ops.overdue_tasks",
    label: "Overdue tasks",
    domain: "operations",
    unit: "count",
    area: "projects",
    kind: "stock",
    formula: "Open or in-progress tasks past their due date.",
    drill: "/tasks?view=team",
    compute: async (db, p, now) =>
      count(
        await db.task.count({
          where: { deletedAt: null, status: { in: ["open", "in_progress"] }, dueAt: { lt: asAt(p, now) } },
        }),
      ),
  },
  {
    key: "ops.delivery_cycle_days",
    label: "Delivery cycle",
    domain: "operations",
    unit: "days",
    area: "projects",
    kind: "flow",
    target: { value: 45, direction: "down" },
    formula: "Median days from deal won to client acceptance, for projects accepted in the period.",
    compute: async (db, p) => {
      const rows = await db.project.findMany({
        where: { clientAcceptedAt: inRange(p), deal: { wonAt: { not: null } } },
        select: { clientAcceptedAt: true, deal: { select: { wonAt: true } } },
      });
      const m = median(rows.map((r) => (r.clientAcceptedAt!.getTime() - r.deal!.wonAt!.getTime()) / 86400_000));
      return m === null ? null : dec(m).toDecimalPlaces(1);
    },
  },

  // ─── Customers ────────────────────────────────────────────────────────────
  {
    key: "customers.new",
    label: "New customers",
    domain: "customers",
    unit: "count",
    area: "crm",
    kind: "flow",
    goalMetric: true,
    formula: "Clients created (first deal won) in the period.",
    drill: "/ops/clients",
    compute: async (db, p) => count(await db.client.count({ where: { createdAt: inRange(p) } })),
  },
  {
    key: "customers.active",
    label: "Active customers",
    domain: "customers",
    unit: "count",
    area: "crm",
    kind: "stock",
    goalMetric: true,
    formula: "Clients onboarding, active or at risk.",
    drill: "/ops/clients",
    compute: async (db) =>
      count(await db.client.count({ where: { status: { in: ["onboarding", "active", "at_risk"] } } })),
  },
  {
    key: "customers.support_issues",
    label: "Support issues",
    domain: "customers",
    unit: "count",
    area: "projects",
    kind: "flow",
    formula: "Support tickets opened in the period.",
    drill: "/ops/support",
    compute: async (db, p) => count(await db.supportTicket.count({ where: { createdAt: inRange(p) } })),
  },
  {
    key: "customers.churn_rate",
    label: "Churn",
    domain: "customers",
    unit: "pct",
    area: "crm",
    kind: "flow",
    target: { value: 5, direction: "down" },
    formula: "Clients churned in the period ÷ clients active at the start of the period.",
    compute: async (db, p) => {
      const atStart = await db.client.count({
        where: { createdAt: { lt: p.from }, OR: [{ churnedAt: null }, { churnedAt: { gte: p.from } }] },
      });
      const churned = await db.client.count({ where: { churnedAt: inRange(p) } });
      return pct(churned, atStart);
    },
  },
  {
    key: "customers.upsell_opportunities",
    label: "Upsell projects",
    domain: "customers",
    unit: "count",
    area: "crm",
    kind: "flow",
    formula: "Upsell and renewal projects opened in the period.",
    drill: "/crm/opportunities",
    compute: async (db, p) =>
      count(
        await db.opportunity.count({
          where: { deletedAt: null, type: { not: "new_business" }, createdAt: inRange(p) },
        }),
      ),
  },

  // ─── People ───────────────────────────────────────────────────────────────
  {
    key: "hr.headcount",
    label: "Headcount",
    domain: "hr",
    unit: "count",
    area: "hr",
    kind: "stock",
    formula: "Employees onboarding, active or serving notice.",
    drill: "/hr/employees",
    compute: async (db) =>
      count(await db.employee.count({ where: { status: { in: ["onboarding", "active", "notice"] } } })),
  },
  {
    key: "hr.open_roles",
    label: "Open roles",
    domain: "hr",
    unit: "count",
    area: "hr",
    kind: "stock",
    formula: "Recruitments with status open.",
    drill: "/hr/recruitment",
    compute: async (db) => count(await db.recruitment.count({ where: { status: "open" } })),
  },

  // ─── Renewals ─────────────────────────────────────────────────────────────
  {
    key: "renewals.due_30",
    label: "Renewals ≤ 30 days",
    domain: "renewals",
    unit: "count",
    area: "renewals",
    kind: "stock",
    formula: "Live renewals whose renewal date is within the next 30 days (lapsed included).",
    drill: "/renewals?view=30",
    compute: async (db, p, now) => {
      const today = toDateKey(asAt(p, now), TIME_ZONE);
      return count(
        await db.renewalItem.count({
          where: {
            deletedAt: null,
            status: { in: [...LIVE_RENEWAL] },
            renewalDate: { lte: dateOnly(addDaysToKey(today, 30)) },
          },
        }),
      );
    },
  },
  {
    key: "renewals.unpaid",
    label: "Unpaid renewals",
    domain: "renewals",
    unit: "count",
    area: "renewals",
    kind: "stock",
    formula: "Renewals due today or lapsed and not yet paid.",
    drill: "/renewals?view=due",
    compute: async (db) =>
      count(await db.renewalItem.count({ where: { deletedAt: null, status: { in: ["due", "lapsed"] } } })),
  },
  {
    key: "renewals.value_90",
    label: "Renewal value (90 days)",
    domain: "renewals",
    unit: "lkr",
    area: "renewals",
    kind: "stock",
    formula: "Σ cost of live renewals due within 90 days, in LKR.",
    drill: "/renewals?view=90",
    compute: async (db, p, now) => {
      const today = toDateKey(asAt(p, now), TIME_ZONE);
      const rows = await db.renewalItem.findMany({
        where: {
          deletedAt: null,
          status: { in: [...LIVE_RENEWAL] },
          renewalDate: { lte: dateOnly(addDaysToKey(today, 90)) },
        },
        select: { cost: true, fxRate: true },
      });
      return sum(rows.map((r) => ({ amount: r.cost, fx: r.fxRate })));
    },
  },

  // ─── System health (Ch.10, /adoption/health) ──────────────────────────────
  {
    key: "health.open_opps_complete",
    label: "Open projects with owner + next action + due date",
    domain: "health",
    unit: "pct",
    area: "adoption",
    kind: "stock",
    target: { value: 100, direction: "up" },
    formula: "Open projects that have an owner, a next action and a due date ÷ open projects.",
    drill: "/crm",
    compute: async (db) => {
      const open = await db.opportunity.count({ where: { deletedAt: null, stage: { in: OPEN_STAGES } } });
      const complete = await db.opportunity.count({
        where: {
          deletedAt: null,
          stage: { in: OPEN_STAGES },
          nextAction: { not: null },
          nextActionDueAt: { not: null },
        },
      });
      return pct(complete, open);
    },
  },
  {
    key: "health.leads_contacted_1wd",
    label: "New leads contacted within 1 working day",
    domain: "health",
    unit: "pct",
    area: "adoption",
    kind: "flow",
    target: { value: 90, direction: "up" },
    formula:
      "Leads created in the period whose first two-way contact was by the deadline ÷ leads whose deadline has passed or who were contacted.",
    drill: "/crm/leads",
    compute: async (db, p, now) => {
      const leads = await db.lead.findMany({
        where: { createdAt: inRange(p) },
        select: { firstContactDueAt: true, firstContactedAt: true },
      });
      const judged = leads.filter((l) => l.firstContactedAt || l.firstContactDueAt <= now);
      return pct(
        judged.filter((l) => l.firstContactedAt && l.firstContactedAt <= l.firstContactDueAt).length,
        judged.length,
      );
    },
  },
  {
    key: "health.renewals_paid_on_time",
    label: "Renewals paid before due date",
    domain: "health",
    unit: "pct",
    area: "adoption",
    kind: "flow",
    target: { value: 100, direction: "up" },
    formula:
      "Renewal payments in the period made on or before the due date ÷ all renewal payments in the period (REN-S12).",
    drill: "/renewals",
    compute: (db, p) => renewalsPaidOnTime(db, p),
  },
  {
    key: "health.expenses_receipt_approval",
    label: "Expenses with receipt and approval",
    domain: "health",
    unit: "pct",
    area: "adoption",
    kind: "flow",
    target: { value: 100, direction: "up" },
    formula:
      "Approved or paid expenses dated in the period with both a receipt and an approval ÷ all approved or paid expenses (FIN-S14).",
    drill: "/finance/expenses",
    compute: async (db, p) => {
      const rows = await db.expense.findMany({
        where: { deletedAt: null, status: { in: ["approved", "paid"] }, date: inDateRange(p) },
        select: { receiptFileId: true, approvedAt: true, approvedVia: true },
      });
      return pct(rows.filter((r) => r.receiptFileId && (r.approvedAt || r.approvedVia)).length, rows.length);
    },
  },
  {
    key: "health.overdue_tasks_7d",
    label: "Overdue tasks older than 7 days",
    domain: "health",
    unit: "count",
    area: "adoption",
    kind: "stock",
    target: { value: 0, direction: "down" },
    formula: "Open tasks more than 7 days past their due date (MGT-S3) — trend over 12 weeks.",
    drill: "/tasks?view=team",
    compute: async (db, p, now) =>
      count(
        await db.task.count({
          where: {
            deletedAt: null,
            status: { in: ["open", "in_progress"] },
            dueAt: { lt: new Date(asAt(p, now).getTime() - 7 * 86400_000) },
          },
        }),
      ),
  },
];

export const KPI_BY_KEY = new Map(KPIS.map((k) => [k.key, k]));

export function getKpi(key: string): KpiDef {
  const k = KPI_BY_KEY.get(key);
  if (!k) throw new Error(`Unknown KPI "${key}"`);
  return k;
}

export const GOAL_METRICS = KPIS.filter((k) => k.goalMetric);

/** True when the value meets the target (system-health colouring). */
export function meetsTarget(k: KpiDef, value: Prisma.Decimal | null): boolean | null {
  if (!k.target || value === null) return null;
  return k.target.direction === "up" ? value.gte(k.target.value) : value.lte(k.target.value);
}
