/**
 * Finance tab (16H, E-67): what each person is paid for one month — salary, commission, incentive, bonus and
 * promotion — for the sales team, the operation team (everyone else) and the partners. Owner and Finance only; every view is written to the audit log as an HR entry (HR-S8).
 *
 *  • Salary    = the pay in force before the month began (gross of the approved payroll run once there is one)
 *  • Promotion = the increase that took effect in the month (the 1st included), so salary + promotion is never more than
 *                what payroll pays
 *  • Commission, incentive, bonus = approved and paid entries; entries still waiting are shown apart
 *  • Suggested commission = the percentage in Settings × the value of the person's sales settled in the month
 *    (the Sales tab's own figure, before tax). A suggestion only: it pays nothing until Finance enters it.
 */
import type { StaffPaymentType } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ValidationError } from "@/server/errors";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import { decryptField } from "@/server/security/crypto";
import type { CommandFilters } from "@/server/services/command-centre/filters";
import { partnerBalances } from "@/server/services/command-centre/partners";
import { closedSales } from "@/server/services/command-centre/sales";
import { PAY_STATUS_LABELS, PAY_TYPE_LABELS, amountOf } from "@/server/services/finance/staff-payments";
import { readPay } from "@/server/services/hr/compensation";
import { getSetting } from "@/server/services/settings";
import { addMonths, hrTeam, monthLabel, rupees, type ReportTable } from "@/lib/command";
import { dec, roundMoney, type Decimal } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const TYPES: StaffPaymentType[] = ["commission", "incentive", "bonus"];
export const PAY_TEAMS = [
  { key: "sales", label: "Sales team" },
  { key: "operation", label: "Operation team" },
  { key: "partner", label: "Partner team" },
] as const;

interface PayRow {
  id: string;
  name: string;
  team: "sales" | "operation" | "partner";
  salary: Decimal;
  promotion: Decimal;
  commission: Decimal;
  incentive: Decimal;
  bonus: Decimal;
  total: Decimal;
  waiting: Decimal;
}

/** Salary and promotion of one month from the pay at its start, the pay at its end and, once approved, the payslip. */
export function splitSalary(atStart: Decimal | null, atEnd: Decimal | null, payslipGross: Decimal | null): { salary: Decimal; promotion: Decimal } {
  const end = atEnd ?? dec(0);
  const increase = atStart ? end.minus(atStart) : dec(0);
  const promotion = increase.gt(0) ? increase : dec(0);
  const gross = payslipGross ?? end;
  // A no-pay deduction can leave less than the increase; salary then never goes below zero.
  return gross.lt(promotion) ? { salary: dec(0), promotion: gross } : { salary: gross.minus(promotion), promotion };
}

export async function pay(actor: Actor, f: Pick<CommandFilters, "period">, now: Date = new Date()) {
  const { user } = await requireTab(actor, "finance");
  const thisMonth = toDateKey(now, TIME_ZONE).slice(0, 7);
  const month = f.period && f.period !== "ytd" ? f.period : thisMonth;
  if (!MONTH.test(month)) throw new ValidationError("The Finance tab works by month. Pick one month.");
  const first = `${month}-01`;
  const next = `${addMonths(month, 1)}-01`;
  const last = addDaysToKey(next, -1);

  const [settings, employees, entries, run, sales, partners, balances] = await Promise.all([
    getSetting(prisma, "finance.staffPay"),
    prisma.employee.findMany({
      // Anyone employed at some point in the month.
      where: { status: { not: "candidate" }, joinDate: { lt: dateOnly(next) }, OR: [{ exitDate: null }, { exitDate: { gte: dateOnly(first) } }] },
      orderBy: { fullName: "asc" },
      select: { id: true, fullName: true, department: true, userId: true, user: { select: { salesTeamId: true } }, compensations: { where: { status: "approved", effectiveFrom: { lt: dateOnly(next) } }, orderBy: [{ effectiveFrom: "desc" }, { approvedAt: "desc" }] } },
    }),
    prisma.staffPayment.findMany({ where: { month }, orderBy: { createdAt: "desc" }, include: { partner: { select: { name: true } }, employee: { select: { fullName: true, userId: true, department: true, user: { select: { salesTeamId: true } } } } } }),
    prisma.payrollRun.findFirst({ where: { period: month, status: { in: ["approved", "paid", "locked"] } }, select: { status: true, payslips: { select: { employeeId: true, dataEncrypted: true } } } }),
    closedSales({ fromKey: first, toKey: next }, {}),
    prisma.partner.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, active: true } }),
    partnerBalances(prisma, next.slice(0, 7)),
    writeAudit(prisma, { actor: user, action: "command.finance.view", entityType: "Dashboard", entityId: "finance", sensitivity: "hr", meta: { month } }),
  ]);
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(entries.map((e) => e.createdById))] } }, select: { id: true, name: true } });
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const gross = new Map((run?.payslips ?? []).map((s) => [s.employeeId, dec((JSON.parse(decryptField(s.dataEncrypted)) as { gross: string }).gross)]));

  const sum = (list: typeof entries) => list.reduce((t, e) => t.plus(amountOf(e)), dec(0));
  const byPerson = Map.groupBy(entries.filter((e) => e.employeeId), (e) => e.employeeId!);
  const byPartner = Map.groupBy(entries.filter((e) => e.partnerId), (e) => e.partnerId!);
  const payIn = (list: { effectiveFrom: Date; basicEncrypted: string; allowanceEncrypted: string }[], before: string): Decimal | null => {
    const c = list.find((x) => x.effectiveFrom.toISOString().slice(0, 10) < before);
    if (!c) return null;
    const p = readPay(c);
    return dec(p.basic).plus(p.allowance);
  };
  const teamOf = (e: { department: string; user: { salesTeamId: string | null } | null }) => (hrTeam(!!e.user?.salesTeamId, e.department) === "sales" ? ("sales" as const) : ("operation" as const));

  // Someone who left before the month but still has an entry for it keeps a row, so the totals match the entries.
  const listed = new Set(employees.map((e) => e.id));
  const extra = [...byPerson].filter(([id]) => !listed.has(id)).map(([id, list]) => ({ id, fullName: list[0].employee!.fullName, department: list[0].employee!.department, user: list[0].employee!.user, compensations: [] }));
  const rows: PayRow[] = [...employees, ...extra].map((e) => {
    const mine = byPerson.get(e.id) ?? [];
    const live = mine.filter((x) => x.status === "approved" || x.status === "paid");
    const { salary, promotion } = splitSalary(payIn(e.compensations, first), payIn(e.compensations, next), gross.get(e.id) ?? null);
    const of = (t: StaffPaymentType) => sum(live.filter((x) => x.type === t));
    const [commission, incentive, bonus] = TYPES.map(of);
    return { id: e.id, name: e.fullName, team: teamOf(e), salary, promotion, commission, incentive, bonus, total: salary.plus(promotion).plus(commission).plus(incentive).plus(bonus), waiting: sum(mine.filter((x) => x.status === "pending_finance" || x.status === "pending_owner")) };
  });

  // 16H: a partner's commission is what the ledger owes them at the end of the month; a paid payout has left it.
  for (const p of partners) {
    const mine = byPartner.get(p.id) ?? [];
    const live = mine.filter((x) => x.status === "approved" || x.status === "paid");
    const commission = balances.get(p.id)?.payable ?? dec(0);
    if (!p.active && commission.isZero() && !mine.length) continue;
    const [, incentive, bonus] = TYPES.map((t) => sum(live.filter((x) => x.type === t)));
    rows.push({ id: p.id, name: p.name, team: "partner", salary: dec(0), promotion: dec(0), commission, incentive, bonus, total: commission.plus(incentive).plus(bonus), waiting: sum(mine.filter((x) => x.status === "pending_finance" || x.status === "pending_owner")) });
  }

  const salesBy = Map.groupBy(sales, (s) => s.ownerId);
  const suggestions = employees
    .filter((e) => e.userId && salesBy.has(e.userId))
    .map((e) => {
      const list = salesBy.get(e.userId!)!;
      const value = list.reduce((t, s) => t.plus(s.value), dec(0));
      const suggested = roundMoney(value.times(settings.commissionPct).dividedBy(100));
      const entered = sum((byPerson.get(e.id) ?? []).filter((x) => x.type === "commission" && x.status !== "rejected"));
      return { id: e.id, name: e.fullName, deals: list.length, value, suggested, entered, left: suggested.minus(entered) };
    });
  // Sales of people without an employee record would otherwise vanish from this table.
  const matched = new Set(employees.map((e) => e.userId));
  const unmatchedSales = sales.filter((s) => !matched.has(s.ownerId)).length;

  const mayDecide = (e: (typeof entries)[number]) => e.createdById !== user.userId && e.employee?.userId !== user.userId && (e.status === "pending_finance" || (e.status === "pending_owner" && user.isOwner));
  return {
    month,
    label: monthLabel(month),
    lastDay: last,
    settings,
    payroll: run?.status ?? null,
    teams: PAY_TEAMS.map((t) => ({ ...t, rows: rows.filter((r) => r.team === t.key) })),
    suggestions,
    unmatchedSales,
    employees: employees.map((e) => ({ id: e.id, name: e.fullName })),
    partners: partners.filter((p) => p.active).map((p) => ({ id: p.id, name: p.name })),
    entries: entries.map((e) => ({
      id: e.id,
      version: e.version,
      payee: e.partnerId ? `partner:${e.partnerId}` : `employee:${e.employeeId}`,
      name: e.partner?.name ?? e.employee?.fullName ?? "—",
      type: e.type,
      amount: amountOf(e),
      reason: e.reason,
      status: e.status,
      correctsId: e.correctsId,
      madeBy: nameOf.get(e.createdById) ?? "—",
      paidOn: e.paidOn ? e.paidOn.toISOString().slice(0, 10) : null,
      rejectReason: e.rejectReason,
      canDecide: mayDecide(e),
      canWithdraw: e.createdById === user.userId && (e.status === "pending_finance" || e.status === "pending_owner"),
      canPay: e.status === "approved" && e.employee?.userId !== user.userId,
    })),
    waiting: entries.filter((e) => e.status === "pending_finance" || e.status === "pending_owner").length,
    unpaid: entries.filter((e) => e.status === "approved").length,
    payable: rows.reduce((t, r) => t.plus(r.total), dec(0)),
  };
}

export type Pay = Awaited<ReturnType<typeof pay>>;

const num = (label: string) => ({ label, align: "right" as const });
const cell = (v: Decimal) => (v.isZero() ? "—" : rupees(v));
const CELLS = ["salary", "commission", "incentive", "bonus", "promotion", "total", "waiting"] as const;

export function payTables(p: Pay): ReportTable[] {
  return [
    ...p.teams.map((t) => ({
      key: `pay_${t.key}`,
      title: `${t.label} · ${p.label} · LKR`,
      note: t.key === "partner" ? "Commission is what the partner ledger owes at the end of the month; pay it from the Partners tab. Incentive and bonus are entries below." : p.payroll ? "Salary is from the approved payroll run." : "Salary is the approved pay for the month; there is no approved payroll run for it yet.",
      columns: [{ label: "Name" }, num("Salary"), num("Commission"), num("Incentive"), num("Bonus"), num("Promotion"), num("Total payable"), num("Waiting approval")],
      rows: t.rows.map((r) => [r.name, ...CELLS.map((k) => cell(r[k]))]),
      total: ["Team total", ...CELLS.map((k) => cell(t.rows.reduce((s, r) => s.plus(r[k]), dec(0))))],
    })),
    {
      key: "commission",
      title: `Suggested commission · ${p.label}`,
      note: p.settings.commissionPct ? `${p.settings.commissionPct}% of sales fully paid in the month, before tax. A suggestion: nothing is paid until it is entered and approved.` : "Set the commission percentage in Settings to see a suggestion. Sales fully paid in the month are listed without one.",
      columns: [{ label: "Name" }, num("Deals"), num("Sales value (LKR)"), num("Suggested"), num("Entered"), num("Still to enter")],
      rows: p.suggestions.map((s) => [s.name, String(s.deals), rupees(s.value), rupees(s.suggested), rupees(s.entered), rupees(s.left)]),
    },
    {
      key: "entries",
      title: `Pay entries · ${p.label}`,
      note: "Entries are never edited. To correct one, add a correction.",
      columns: [{ label: "Name" }, { label: "Type" }, num("Amount (LKR)"), { label: "Reason" }, { label: "Made by" }, { label: "Status" }],
      rows: p.entries.map((e) => [e.name, `${PAY_TYPE_LABELS[e.type]}${e.correctsId ? " (correction)" : ""}`, rupees(e.amount), e.reason, e.madeBy, `${PAY_STATUS_LABELS[e.status]}${e.paidOn ? ` ${e.paidOn}` : ""}${e.rejectReason ? `: ${e.rejectReason}` : ""}`]),
    },
  ];
}
