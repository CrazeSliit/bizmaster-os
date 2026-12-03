/**
 * Cash flow (FIN-10): current cash position, upcoming payments and expected
 * receipts, as a 13-week forecast in LKR.
 *
 *  in  = each open invoice's balance × collection probability (by how late it is
 *        — Settings › finance.collection), in the week it is due (overdue → this week)
 *  out = approved / pending expenses, recurring expenses (repeated by cycle),
 *        company-paid renewals, payroll (the last payroll's total, monthly on its
 *        pay day) and manual entries
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { getSetting } from "@/server/services/settings";
import { cashPosition } from "@/server/services/finance/bank";
import { outstandingOf } from "@/server/services/finance/invoices";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { dec, roundMoney } from "@/lib/money";
import { dateOnly, periodContaining, shiftPeriod, type Period } from "@/lib/periods";
import { addDaysToKey, toDateKey } from "@/lib/workdays";

export const FORECAST_WEEKS = 13;
const LIVE_RENEWAL = ["active", "reviewing", "budget_confirmed", "payment_prepared", "due", "lapsed"] as const;

export interface FlowItem {
  date: string;
  label: string;
  /** LKR, positive. */
  amount: string;
  kind: "invoice" | "expense" | "recurring" | "renewal" | "payroll" | "manual";
  href?: string;
}

export interface ForecastWeek {
  key: string;
  label: string;
  fromKey: string;
  inflow: string;
  outflow: string;
  net: string;
  closing: string;
  items: FlowItem[];
}

function addMonthsKey(key: string, months: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

const CYCLE_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, annual: 12 };

export async function cashFlowForecast(actor: Actor, now: Date = new Date()) {
  await requireHuman(actor, { action: "cashflow.view", entityType: "CashFlow" });
  await requireArea(actor, "finance", "full", { action: "cashflow.view", entityType: "CashFlow" });
  const today = toDateKey(now, TIME_ZONE);
  const weeks: Period[] = [];
  let w = periodContaining("week", now);
  for (let i = 0; i < FORECAST_WEEKS; i++) {
    weeks.push(w);
    w = shiftPeriod(w, 1);
  }
  const horizonKey = weeks[weeks.length - 1].toKey;
  const prob = await getSetting(prisma, "finance.collection");
  const items: (FlowItem & { direction: "in" | "out" })[] = [];
  const clampKey = (k: string) => (k < weeks[0].fromKey ? weeks[0].fromKey : k);

  // Expected receipts.
  const invoices = await prisma.invoice.findMany({
    where: { status: { in: ["approved", "sent", "partly_paid", "overdue"] } },
    include: { company: { select: { name: true } } },
  });
  for (const i of invoices) {
    const due = i.dueDate.toISOString().slice(0, 10);
    const late = Math.round((dateOnly(today).getTime() - dateOnly(due).getTime()) / 86400_000);
    const pct =
      late <= 0
        ? prob.notDue
        : late <= 30
          ? prob.late1to30
          : late <= 60
            ? prob.late31to60
            : late <= 90
              ? prob.late61to90
              : prob.lateOver90;
    const expected = roundMoney(outstandingOf(i).times(i.fxRate).times(pct).dividedBy(100));
    if (expected.lte(0) || due >= horizonKey) continue;
    items.push({
      direction: "in",
      date: clampKey(due),
      label: `${i.number ?? "Invoice"} — ${i.company.name} (${pct}% expected)`,
      amount: expected.toFixed(2),
      kind: "invoice",
      href: `/finance/invoices/${i.id}`,
    });
  }

  // Expenses already raised.
  const expenses = await prisma.expense.findMany({
    where: { deletedAt: null, status: { in: ["approved", "pending_approval"] } },
  });
  for (const e of expenses) {
    const key = clampKey(
      e.nextActionDueAt ? toDateKey(e.nextActionDueAt, TIME_ZONE) : e.date.toISOString().slice(0, 10),
    );
    if (key >= horizonKey) continue;
    items.push({
      direction: "out",
      date: key,
      label: `${e.number} — ${e.payeeName}${e.status === "pending_approval" ? " (awaiting approval)" : ""}`,
      amount: e.baseAmount.toFixed(2),
      kind: "expense",
      href: `/finance/expenses?focus=${e.id}`,
    });
  }

  // Recurring commitments not yet raised.
  const recurring = await prisma.recurringExpense.findMany({
    where: { active: true },
    include: { vendor: { select: { name: true } } },
  });
  for (const r of recurring) {
    let key = r.nextDueDate.toISOString().slice(0, 10);
    const step = CYCLE_MONTHS[r.cycle] ?? 1;
    for (let n = 0; key < horizonKey && n < 60; n++) {
      items.push({
        direction: "out",
        date: clampKey(key),
        label: `${r.name} — ${r.vendor.name} (recurring)`,
        amount: roundMoney(r.amount.times(r.fxRate)).toFixed(2),
        kind: "recurring",
        href: "/finance/recurring",
      });
      key = addMonthsKey(key, step);
    }
  }

  // Company-paid renewals (client-billable ones are paid to the provider too).
  const renewals = await prisma.renewalItem.findMany({
    where: { deletedAt: null, status: { in: [...LIVE_RENEWAL] }, renewalDate: { lt: dateOnly(horizonKey) } },
  });
  for (const r of renewals) {
    items.push({
      direction: "out",
      date: clampKey(r.renewalDate.toISOString().slice(0, 10)),
      label: `Renewal: ${r.name} (${r.provider})`,
      amount: roundMoney(r.cost.times(r.fxRate)).toFixed(2),
      kind: "renewal",
      href: `/renewals/${r.id}`,
    });
  }

  // Payroll: the last payroll's total, repeated monthly on its pay day.
  const lastPayroll = await prisma.expense.findFirst({
    where: { deletedAt: null, type: "payroll", status: { in: ["approved", "paid"] } },
    orderBy: { date: "desc" },
  });
  if (lastPayroll) {
    const runTotal = await prisma.expense.aggregate({
      where: {
        deletedAt: null,
        type: "payroll",
        payrollRunId: lastPayroll.payrollRunId,
        status: { in: ["approved", "paid"] },
      },
      _sum: { baseAmount: true },
    });
    const total = runTotal._sum.baseAmount ?? lastPayroll.baseAmount;
    let key = addMonthsKey(lastPayroll.date.toISOString().slice(0, 10), 1);
    for (let n = 0; key < horizonKey && n < 6; n++) {
      if (key >= weeks[0].fromKey)
        items.push({
          direction: "out",
          date: key,
          label: "Payroll (estimate from the last run)",
          amount: roundMoney(total).toFixed(2),
          kind: "payroll",
          href: "/hr/payroll",
        });
      key = addMonthsKey(key, 1);
    }
  }

  // Manual entries.
  const manual = await prisma.cashFlowForecastEntry.findMany({
    where: { date: { gte: dateOnly(weeks[0].fromKey), lt: dateOnly(horizonKey) } },
  });
  for (const m of manual)
    items.push({
      direction: m.direction === "inflow" ? "in" : "out",
      date: m.date.toISOString().slice(0, 10),
      label: `${m.label} (manual)`,
      amount: m.amount.toFixed(2),
      kind: "manual",
    });

  const accounts = await cashPosition();
  const opening = accounts.filter((a) => a.currency === BASE_CURRENCY).reduce((t, a) => t.plus(a.current), dec(0));
  let balance = opening;
  const out: ForecastWeek[] = weeks.map((p) => {
    const inWeek = items.filter((i) => i.date >= p.fromKey && i.date < p.toKey);
    const inflow = inWeek.filter((i) => i.direction === "in").reduce((t, i) => t.plus(i.amount), dec(0));
    const outflow = inWeek.filter((i) => i.direction === "out").reduce((t, i) => t.plus(i.amount), dec(0));
    balance = balance.plus(inflow).minus(outflow);
    return {
      key: p.key,
      label: `${p.fromKey.slice(8, 10)}/${p.fromKey.slice(5, 7)}`,
      fromKey: p.fromKey,
      inflow: inflow.toFixed(2),
      outflow: outflow.toFixed(2),
      net: inflow.minus(outflow).toFixed(2),
      closing: roundMoney(balance).toFixed(2),
      items: inWeek
        .sort((a, b) => a.date.localeCompare(b.date))
        .map(({ direction, ...rest }) => ({ ...rest, amount: direction === "out" ? `-${rest.amount}` : rest.amount })),
    };
  });
  return {
    opening: opening.toFixed(2),
    accounts,
    foreignAccounts: accounts.filter((a) => a.currency !== BASE_CURRENCY),
    weeks: out,
    lowest: out.reduce((min, w) => (dec(w.closing).lt(min.closing) ? w : min), out[0]),
    manual: await prisma.cashFlowForecastEntry.findMany({
      where: { date: { gte: dateOnly(addDaysToKey(today, -7)) } },
      orderBy: { date: "asc" },
    }),
  };
}

export const forecastEntryInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  direction: z.enum(["inflow", "outflow"]),
  label: z.string().trim().min(3, "Describe it").max(120),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "Amount in LKR"),
});

/** A known future movement the system can't see (loan, tax payment, capital injection). */
export async function addForecastEntry(actor: Actor, raw: z.input<typeof forecastEntryInput>) {
  const user = await requireHuman(actor, { action: "cashflow.add", entityType: "CashFlowForecastEntry" });
  await requireArea(actor, "finance", "full", { action: "cashflow.add", entityType: "CashFlowForecastEntry" });
  const p = forecastEntryInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid entry");
  return prisma.$transaction(async (tx) => {
    const e = await tx.cashFlowForecastEntry.create({
      data: {
        date: dateOnly(p.data.date),
        direction: p.data.direction,
        label: p.data.label,
        amount: dec(p.data.amount),
        createdById: user.userId,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "cashflow.add",
      entityType: "CashFlowForecastEntry",
      entityId: e.id,
      after: p.data,
    });
    return e;
  });
}

export async function removeForecastEntry(actor: Actor, id: string) {
  await requireHuman(actor, { action: "cashflow.remove", entityType: "CashFlowForecastEntry", entityId: id });
  await requireArea(actor, "finance", "full", {
    action: "cashflow.remove",
    entityType: "CashFlowForecastEntry",
    entityId: id,
  });
  return prisma.$transaction(async (tx) => {
    const e = await tx.cashFlowForecastEntry.findUnique({ where: { id } });
    if (!e) throw new NotFoundError("Entry not found.");
    await tx.cashFlowForecastEntry.delete({ where: { id } });
    await writeAudit(tx, {
      actor,
      action: "cashflow.remove",
      entityType: "CashFlowForecastEntry",
      entityId: id,
      before: e,
    });
  });
}

export type Forecast = Awaited<ReturnType<typeof cashFlowForecast>>;
