/**
 * Command Centre v2 — pure rules (v1.1 guide, pages 16A–16G): date ranges, the
 * prospect → sale funnel, invoice kinds, project states and the one table shape
 * that the screen, the CSV and the PDF are all rendered from, so they can't disagree.
 */
import { Prisma } from "@prisma/client";
import { TIME_ZONE } from "@/config/brand";
import { dec, roundMoney, type Decimal } from "@/lib/money";
import { periodContaining, periodFromKey, type Period } from "@/lib/periods";
import { addDaysToKey, atLocalTime, toDateKey } from "@/lib/workdays";

// ─── Tabs ────────────────────────────────────────────────────────────────────

/** In the guide's order. Partners and Finance wait for the owner's commission terms and approval limit (E-65). */
export const COMMAND_TABS = [
  "today",
  "pipeline",
  "business",
  "operation",
  "clients",
  "partners",
  "hr",
  "finance",
  "renewals",
  "expenses",
] as const;
export type CommandTab = (typeof COMMAND_TABS)[number];

export const TAB_LABELS: Record<CommandTab, string> = {
  today: "Today",
  pipeline: "Pipeline",
  business: "Business / Sales",
  operation: "Operation",
  clients: "Clients",
  partners: "Partners",
  hr: "HR",
  finance: "Finance",
  renewals: "Renewals",
  expenses: "Expenses",
};

export const isCommandTab = (v: string | undefined): v is CommandTab =>
  (COMMAND_TABS as readonly string[]).includes(v ?? "");

// ─── Date ranges (16A: month, quarter, year to date, custom) ─────────────────

export interface DashboardRange {
  /** 2026-11 · 2026-Q4 · ytd · custom */
  key: string;
  label: string;
  fromKey: string;
  /** Exclusive. */
  toKey: string;
  from: Date;
  to: Date;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date, not just the right shape (rejects 2026-02-30). */
export function isDateKey(key: string | undefined): key is string {
  if (!key || !DATE.test(key)) return false;
  const d = new Date(`${key}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === key;
}

export function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

export function addMonths(monthKey: string, n: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}

function range(key: string, label: string, fromKey: string, toKey: string): DashboardRange {
  return {
    key,
    label,
    fromKey,
    toKey,
    from: atLocalTime(fromKey, "00:00", TIME_ZONE),
    to: atLocalTime(toKey, "00:00", TIME_ZONE),
  };
}

const fromPeriod = (p: Period): DashboardRange => ({
  key: p.key,
  label: p.label,
  fromKey: p.fromKey,
  toKey: p.toKey,
  from: p.from,
  to: p.to,
});

/** First month of the financial year that contains `monthKey`. */
export function financialYearStart(monthKey: string, startMonth: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  return `${m >= startMonth ? y : y - 1}-${String(startMonth).padStart(2, "0")}`;
}

/** Financial year to date: from its first month to the end of the current month. */
export function yearToDate(now: Date, startMonth: number): DashboardRange {
  const month = toDateKey(now, TIME_ZONE).slice(0, 7);
  const start = financialYearStart(month, startMonth);
  const label = start === month ? monthLabel(month) : `${MONTHS[Number(start.slice(5)) - 1]} – ${monthLabel(month)}`;
  return range("ytd", label, `${start}-01`, `${addMonths(month, 1)}-01`);
}

export interface RangeInput {
  period?: string;
  from?: string;
  /** Inclusive, as people pick it. */
  to?: string;
}

/** The longest custom range: keeps a hand-typed URL from loading the whole history. */
export const MAX_RANGE_DAYS = 3 * 366;

/** Throws a plain Error with a message fit for the person; services turn it into a ValidationError. */
export function resolveRange(input: RangeInput, now: Date, startMonth: number): DashboardRange {
  const key = input.period || "ytd";
  if (key === "ytd") return yearToDate(now, startMonth);
  if (key === "custom") {
    if (!isDateKey(input.from) || !isDateKey(input.to)) throw new Error("Pick both dates of the custom period.");
    if (input.to < input.from) throw new Error("The custom period must end on or after the day it starts.");
    const toKey = addDaysToKey(input.to, 1);
    const days = (Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`)) / 86400_000;
    if (days > MAX_RANGE_DAYS) throw new Error("A custom period can cover at most three years.");
    return range("custom", `${input.from} to ${input.to}`, input.from, toKey);
  }
  if (!/^\d{4}-(\d{2}|Q[1-4])$/.test(key)) throw new Error("Unknown period.");
  return fromPeriod(periodFromKey(key));
}

export function rangeOptions(now: Date, startMonth: number): { key: string; label: string }[] {
  const month = periodContaining("month", now);
  const prev = addMonths(month.key, -1);
  const quarter = periodContaining("quarter", now);
  return [
    { key: "ytd", label: yearToDate(now, startMonth).label },
    { key: month.key, label: month.label },
    { key: prev, label: monthLabel(prev) },
    { key: quarter.key, label: quarter.label },
  ];
}

/** Every calendar month the range touches, oldest first. */
export function monthsIn(r: Pick<DashboardRange, "fromKey" | "toKey">): string[] {
  const last = addDaysToKey(r.toKey, -1).slice(0, 7);
  const out: string[] = [];
  for (let m = r.fromKey.slice(0, 7); m <= last; m = addMonths(m, 1)) out.push(m);
  return out;
}

// ─── Invoice kind (16I) ──────────────────────────────────────────────────────

export type InvoiceKindKey = "advance" | "interim" | "final" | "recurring";

/**
 * The kind of instalment `index` of `count`. The last one settles the deal, so a single
 * instalment (100% advance, net 30) is the final invoice; the middle of 30/40/30 is interim.
 */
export function instalmentKind(index: number, count: number): InvoiceKindKey {
  if (index === count - 1) return "final";
  return index === 0 ? "advance" : "interim";
}

// ─── Performance funnel (16B) ────────────────────────────────────────────────

export const FUNNEL_STEPS = ["prospect", "quoted", "followed_up", "advance", "final", "done"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export const FUNNEL_LABELS: Record<FunnelStep, string> = {
  prospect: "Total prospects",
  quoted: "Quotation & proposal",
  followed_up: "Proposal follow-ups",
  advance: "Advance & invoice",
  final: "Final invoice",
  done: "Sale done",
};

export interface FunnelInvoice {
  kind: InvoiceKindKey;
  status: string;
  issued: boolean;
}

export interface FunnelFacts {
  /** When the first proposal version was sent; null = nothing sent. */
  firstSentAt: Date | null;
  /** Calls, meetings, emails … on the opportunity (notes left out). */
  activityAt: Date[];
  dealCancelled: boolean;
  invoices: FunnelInvoice[];
}

/** A sale is done when every instalment of the deal is fully paid; recurring service invoices and voided ones don't count. */
export function isSaleDone(invoices: FunnelInvoice[]): boolean {
  const billed = invoices.filter((i) => i.kind !== "recurring" && i.status !== "void");
  return billed.length > 0 && billed.every((i) => i.status === "paid");
}

/**
 * The furthest step reached. Steps are cumulative — a paid deal counts in every column before it
 * even when it skipped one (a net-30 deal has no advance) — so the columns never rise left to right.
 */
export function funnelStep(f: FunnelFacts): FunnelStep {
  const live = f.dealCancelled ? [] : f.invoices.filter((i) => i.status !== "void");
  if (isSaleDone(live)) return "done";
  if (live.some((i) => i.kind === "final" && i.issued)) return "final";
  if (live.some((i) => i.kind === "advance" && i.issued && i.status === "paid")) return "advance";
  if (!f.firstSentAt) return "prospect";
  const sent = f.firstSentAt;
  return f.activityAt.some((a) => a > sent) ? "followed_up" : "quoted";
}

export const reached = (furthest: FunnelStep, step: FunnelStep) =>
  FUNNEL_STEPS.indexOf(furthest) >= FUNNEL_STEPS.indexOf(step);

/** "5.8%", or a dash when there is nothing to divide by. */
export function percent(part: number, whole: number, places = 1): string {
  if (whole === 0) return "—";
  return `${dec(part).times(100).dividedBy(whole).toFixed(places, Prisma.Decimal.ROUND_HALF_UP)}%`;
}

// ─── Pipeline: ten stages (guide p.14, 16A) ──────────────────────────────────

export const TEN_STAGES = [
  "new_lead",
  "contacted",
  "qualified",
  "visit_done",
  "proposal_sent",
  "quotation_sent",
  "accepted",
  "payment_done",
  "provisioned",
  "sale_closed",
] as const;
export type TenStage = (typeof TEN_STAGES)[number];

export const TEN_STAGE_LABELS: Record<TenStage, string> = {
  new_lead: "New lead",
  contacted: "Contacted",
  qualified: "Qualified",
  visit_done: "Visit done",
  proposal_sent: "Proposal sent",
  quotation_sent: "Quotation sent",
  accepted: "Accepted",
  payment_done: "Payment done",
  provisioned: "Provisioned",
  sale_closed: "Sale closed",
};

/** The event that moves an opportunity into each stage. */
export const TEN_STAGE_EVENTS: Record<TenStage, string> = {
  new_lead: "Lead added",
  contacted: "Two-way conversation logged",
  qualified: "Need, budget, decision-maker and timeline known",
  visit_done: "Meeting or visit held, value and close date known",
  proposal_sent: "Proposal sent without prices",
  quotation_sent: "Proposal and quotation sent",
  accepted: "Deal won",
  payment_done: "An instalment is fully paid",
  provisioned: "Client accepted the delivery",
  sale_closed: "Every instalment is fully paid",
};

export interface StageEvents {
  twoWay: boolean;
  qualified: boolean;
  /** A meeting or visit that has already happened, plus the requirement. */
  visitDone: boolean;
  /** Amounts of the proposals sent; here one document is both the proposal and the quotation (E-64). */
  sentAmounts: Decimal[];
  won: boolean;
  invoices: FunnelInvoice[];
  /** The deal has at least one project and the client accepted all of them. */
  delivered: boolean;
}

/**
 * The stage is the furthest event that has happened. Nobody drags it, and "sale closed" is the same
 * rule as "sale done" on the Business tab, so the two can't disagree.
 */
export function tenStage(e: StageEvents): TenStage {
  if (e.won) {
    if (isSaleDone(e.invoices)) return "sale_closed";
    if (e.delivered) return "provisioned";
    if (e.invoices.some((i) => i.kind !== "recurring" && i.status === "paid")) return "payment_done";
    return "accepted";
  }
  if (e.sentAmounts.some((a) => a.gt(0))) return "quotation_sent";
  if (e.sentAmounts.length) return "proposal_sent";
  if (e.visitDone) return "visit_done";
  if (e.qualified) return "qualified";
  return e.twoWay ? "contacted" : "new_lead";
}

// ─── Pipeline structure (the owner's, E-78) ──────────────────────────────────

/**
 * The owner's pipeline: Lead → Qualified lead → Sale confirmed → Advance payment → Full payment, with a
 * follow-up off Qualified lead and off Sale confirmed. Each of the ten stages falls in exactly one step,
 * so the steps add up to the same list and still move only when the event is recorded.
 */
export const PIPELINE_STEPS = [
  "lead",
  "qualified_lead",
  "follow_up",
  "sale_confirmed",
  "payment_follow_up",
  "advance_paid",
  "full_payment",
] as const;
export type PipelineStep = (typeof PIPELINE_STEPS)[number];

export const PIPELINE_STEP_LABELS: Record<PipelineStep, string> = {
  lead: "Lead",
  qualified_lead: "Qualified lead",
  follow_up: "Follow-up",
  sale_confirmed: "Sale confirmed",
  payment_follow_up: "Payment follow-up",
  advance_paid: "Advance payment",
  full_payment: "Full payment",
};

export const PIPELINE_STEP_HINTS: Record<PipelineStep, string> = {
  lead: "Contact details, requirement not gathered yet",
  qualified_lead: "Requirement gathered from the customer",
  follow_up: "Proposal or quotation sent, waiting for the customer",
  sale_confirmed: "Deal won, nothing paid yet",
  payment_follow_up: "Deal won, nothing paid, an invoice is past its due date",
  advance_paid: "Advance (or more) paid, not everything",
  full_payment: "Every instalment paid",
};

/** The ten stages each step holds (payment follow-up is the overdue part of "Accepted"). */
export const PIPELINE_STEP_STAGES: Record<PipelineStep, TenStage[]> = {
  lead: ["new_lead", "contacted"],
  qualified_lead: ["qualified", "visit_done"],
  follow_up: ["proposal_sent", "quotation_sent"],
  sale_confirmed: ["accepted"],
  payment_follow_up: ["accepted"],
  advance_paid: ["payment_done", "provisioned"],
  full_payment: ["sale_closed"],
};

/** E-78: the step of an opportunity from its stage; a won deal with nothing paid and an invoice past due needs a payment follow-up. */
export function pipelineStep(stage: TenStage, paymentOverdue: boolean): PipelineStep {
  if (stage === "accepted") return paymentOverdue ? "payment_follow_up" : "sale_confirmed";
  return PIPELINE_STEPS.find((s) => s !== "payment_follow_up" && PIPELINE_STEP_STAGES[s].includes(stage))!;
}

// ─── Operation states (16F) ──────────────────────────────────────────────────

export const PROJECT_STATES = ["received", "ongoing", "completed", "servicing"] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];

export const STATE_LABELS: Record<ProjectState, string> = {
  received: "Received for delivery",
  ongoing: "In delivery",
  completed: "Delivered",
  servicing: "After servicing",
};

export const STATE_HINTS: Record<ProjectState, string> = {
  received: "Sold, not started",
  ongoing: "In progress with a PM",
  completed: "Delivered and signed off",
  servicing: "Support and renewal",
};

/** Each project is in exactly one state; cancelled projects are in none. */
export function projectState(stage: string, clientAccepted: boolean): ProjectState | null {
  switch (stage) {
    case "planning":
      return "received";
    case "execution":
      return "ongoing";
    case "go_live":
      return clientAccepted ? "completed" : "ongoing";
    case "support":
    case "renewal":
      return "servicing";
    case "closed":
      return "completed";
    default:
      return null;
  }
}

/** 16F alert thresholds, in calendar days. */
export const ALERT_DAYS = { notStarted: 3, noUpdate: 5, renewalNear: 30 } as const;

// ─── HR teams (16G) ──────────────────────────────────────────────────────────

export const HR_TEAMS = ["management", "sales", "back_office", "admin"] as const;
export type HrTeam = (typeof HR_TEAMS)[number];
export const HR_TEAM_LABELS: Record<HrTeam, string> = {
  management: "Management team",
  sales: "Sales team",
  back_office: "Back office team",
  admin: "Admin team",
};
/** Who lands in each team, for the empty state (rule 9: name the next action). */
export const HR_TEAM_EMPTY: Record<HrTeam, string> = {
  management: "Nobody in this team yet. Set an employee's department to Management.",
  sales: "Nobody in this team yet. Put an employee in a sales team, or set their department to Sales.",
  back_office: "Nobody in this team yet. Add an employee with their department.",
  admin: "Nobody in this team yet. Set an employee's department to Admin.",
};

/**
 * Anyone in a sales team is Sales; otherwise the department decides (management, executive, directors,
 * board or leadership → Management; admin → Admin), and everything else is back office.
 */
export function hrTeam(inSalesTeam: boolean, department: string): HrTeam {
  const d = department.trim().toLowerCase();
  if (inSalesTeam || /\bsales\b/.test(d)) return "sales";
  if (/\b(management|executive|directors?|board|leadership)\b/.test(d)) return "management";
  return /\b(admin|administration)\b/.test(d) ? "admin" : "back_office";
}

// ─── Renewals (16I: the 90 / 60 / 30 / 7-day workflow) ───────────────────────

export const RENEWAL_WINDOWS = ["overdue", "d7", "d30", "d60", "d90", "later"] as const;
export type RenewalWindow = (typeof RENEWAL_WINDOWS)[number];
export const RENEWAL_WINDOW_LABELS: Record<RenewalWindow, string> = {
  overdue: "Overdue",
  d7: "7 days",
  d30: "30 days",
  d60: "60 days",
  d90: "90 days",
  later: "Later",
};
export const RENEWAL_WINDOW_HINTS: Record<RenewalWindow, string> = {
  overdue: "Past the renewal date",
  d7: "Due in 0 to 7 days",
  d30: "Due in 8 to 30 days",
  d60: "Due in 31 to 60 days",
  d90: "Due in 61 to 90 days",
  later: "More than 90 days away",
};

/** Each renewal is in exactly one window. */
export function renewalWindow(daysLeft: number): RenewalWindow {
  if (daysLeft < 0) return "overdue";
  if (daysLeft <= 7) return "d7";
  if (daysLeft <= 30) return "d30";
  if (daysLeft <= 60) return "d60";
  return daysLeft <= 90 ? "d90" : "later";
}

/** Whole days from one date key to another (negative when it has passed). */
export const daysBetween = (fromKey: string, toKey: string) =>
  Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / 86400_000);

// ─── Expenses (16I) ──────────────────────────────────────────────────────────

export const EXPENSE_STATES = ["pending", "approved", "paid", "rejected"] as const;
export type ExpenseState = (typeof EXPENSE_STATES)[number];
export const EXPENSE_STATE_LABELS: Record<ExpenseState, string> = {
  pending: "Waiting for approval",
  approved: "Approved, to pay",
  paid: "Paid",
  rejected: "Rejected or void",
};

export function expenseState(status: string): ExpenseState {
  if (status === "paid" || status === "approved") return status;
  return status === "rejected" || status === "void" ? "rejected" : "pending";
}

// ─── Where sales go (16H, E-77) ──────────────────────────────────────────────

/** The month's sales split three ways; the Sales share then goes to the pay teams of the Finance tab. */
export const SPLIT_SHARES = ["company", "sales", "expenses"] as const;
export type SplitShare = (typeof SPLIT_SHARES)[number];
export const SPLIT_SHARE_LABELS: Record<SplitShare, string> = {
  company: "Company",
  sales: "Sales",
  expenses: "Expenses",
};

export const PAY_TEAM_KEYS = ["sales", "management", "operation", "partner"] as const;
export type PayTeam = (typeof PAY_TEAM_KEYS)[number];
export const PAY_TEAM_LABELS: Record<PayTeam, string> = {
  sales: "Sales team",
  management: "Management team",
  operation: "Operation team",
  partner: "Partner team",
};
/** What each team is paid from the Sales share. */
export const SPLIT_TEAM_LABELS: Record<PayTeam, string> = {
  sales: "Salesperson commission + incentive",
  management: "Management OR commission + incentive",
  operation: "Operation commission + incentive",
  partner: "Partner commission",
};

/** Sales people are Sales, the HR tab's Management team is Management (E-76), everyone else is Operation. */
export function payTeam(inSalesTeam: boolean, department: string): Exclude<PayTeam, "partner"> {
  const t = hrTeam(inSalesTeam, department);
  return t === "sales" || t === "management" ? t : "operation";
}

/** E-81: an amount shared equally, to the cent; the first people take the leftover cents, so the parts add up exactly. */
export function splitEvenly(amount: Decimal, n: number): Decimal[] {
  if (n <= 0) return [];
  const cents = amount.times(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  const each = cents.dividedToIntegerBy(n);
  const left = cents.minus(each.times(n)).toNumber();
  return Array.from({ length: n }, (_, i) => each.plus(i < left ? 1 : 0).dividedBy(100));
}

/** E-77: a split group is set when it adds up to 100 %, and not set when it is all 0. Anything else is refused. */
export function splitAddsUp(parts: number[]): boolean {
  const total = parts.reduce((t, p) => t + p, 0);
  return total === 0 || Math.abs(total - 100) < 1e-6;
}

/**
 * Shares of an amount by percentage, to the cent. Rounding differences go to the last share that has a
 * percentage, so the shares always add up to amount × Σ% exactly (the whole amount when the % add up to 100).
 */
export function allocate(amount: Decimal, pcts: number[]): Decimal[] {
  const parts = pcts.map((p) => roundMoney(amount.times(p).dividedBy(100)));
  const whole = roundMoney(amount.times(pcts.reduce((t, p) => t + p, 0)).dividedBy(100));
  const last = pcts.findLastIndex((p) => p > 0);
  if (last >= 0) parts[last] = parts[last].plus(whole.minus(parts.reduce((t, x) => t.plus(x), dec(0))));
  return parts;
}

/**
 * Actual against plan, in words. A spending share has money left or is over; the Company share keeps
 * more or less than planned. No plan (the split isn't set) → "—".
 */
export function splitStatus(
  planned: Decimal | null,
  actual: Decimal,
  kind: "spend" | "keep" = "spend",
): { text: string; bad: boolean } {
  if (!planned) return { text: "—", bad: false };
  const diff = kind === "spend" ? planned.minus(actual) : actual.minus(planned);
  if (diff.isZero()) return { text: "On plan", bad: false };
  if (kind === "spend")
    return diff.gt(0)
      ? { text: `LKR ${rupees(diff)} left`, bad: false }
      : { text: `LKR ${rupees(diff.negated())} over`, bad: true };
  return diff.gt(0)
    ? { text: `LKR ${rupees(diff)} more than planned`, bad: false }
    : { text: `LKR ${rupees(diff.negated())} less than planned`, bad: true };
}

// ─── The one table shape ─────────────────────────────────────────────────────

export interface ReportColumn {
  label: string;
  align?: "left" | "right";
}

export interface ReportTable {
  key: string;
  title: string;
  note?: string;
  columns: ReportColumn[];
  rows: string[][];
  total?: string[];
}

/** "1,010,000" — whole rupees, as the tables on 16D print them. */
export function rupees(value: Decimal): string {
  return value.toFixed(0, Prisma.Decimal.ROUND_HALF_UP).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
