/**
 * Expenses tab (16A, 16I): one-off and recurring expenses dated in the period, with approval status, and
 * the recurring schedules behind them. Approving and paying stay where their rules and step-ups are:
 * the Approvals and Expenses screens. The total leaves out rejected and void entries, as the P&L does.
 */
import { prisma } from "@/server/db";
import type { Actor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import { rangeFor, type CommandFilters } from "@/server/services/command-centre/filters";
import { EXPENSE_TYPE_LABELS } from "@/server/services/finance/expenses";
import { EXPENSE_STATES, EXPENSE_STATE_LABELS, expenseState, rupees, type ReportTable } from "@/lib/command";
import { dec, roundMoney, type Decimal } from "@/lib/money";
import { dateOnly } from "@/lib/periods";

const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const PER_YEAR: Record<string, number> = { monthly: 12, quarterly: 4, annual: 1 };

export async function expenses(actor: Actor, f: CommandFilters, now: Date = new Date()) {
  await requireTab(actor, "expenses");
  const { range } = await rangeFor(f, now);
  const [items, schedules, categories] = await Promise.all([
    prisma.expense.findMany({
      where: { deletedAt: null, date: { gte: dateOnly(range.fromKey), lt: dateOnly(range.toKey) } },
      orderBy: [{ date: "desc" }, { number: "desc" }],
      select: {
        id: true,
        number: true,
        date: true,
        type: true,
        status: true,
        payeeName: true,
        baseAmount: true,
        category: { select: { name: true } },
        responsible: { select: { name: true } },
      },
    }),
    prisma.recurringExpense.findMany({
      where: { active: true },
      orderBy: [{ nextDueDate: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        cycle: true,
        amount: true,
        fxRate: true,
        nextDueDate: true,
        categoryId: true,
        vendor: { select: { name: true } },
        owner: { select: { name: true } },
      },
    }),
    prisma.expenseCategory.findMany({ select: { id: true, name: true } }),
  ]);
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const all = items.map((e) => ({
    id: e.id,
    number: e.number,
    date: keyOf(e.date),
    type: EXPENSE_TYPE_LABELS[e.type],
    category: e.category.name,
    payee: e.payeeName,
    requester: e.responsible.name,
    amount: e.baseAmount,
    state: expenseState(e.status),
  }));
  const sum = (list: { amount: Decimal }[]) => list.reduce((t, e) => t.plus(e.amount), dec(0));
  const selected = EXPENSE_STATES.find((s) => s === f.state) ?? null;
  const recurring = schedules.map((r) => {
    const amount = roundMoney(r.amount.times(r.fxRate));
    return {
      id: r.id,
      name: r.name,
      vendor: r.vendor.name,
      category: categoryName.get(r.categoryId) ?? "—",
      cycle: r.cycle,
      nextDue: keyOf(r.nextDueDate),
      owner: r.owner.name,
      amount,
      monthly: roundMoney(amount.times(PER_YEAR[r.cycle] ?? 12).dividedBy(12)),
    };
  });
  return {
    range,
    selected,
    states: EXPENSE_STATES.map((s) => {
      const list = all.filter((e) => e.state === s);
      return { state: s, label: EXPENSE_STATE_LABELS[s], count: list.length, value: sum(list) };
    }),
    rows: selected ? all.filter((e) => e.state === selected) : all,
    recurring,
    monthlyRecurring: recurring.reduce((t, r) => t.plus(r.monthly), dec(0)),
  };
}

export type Expenses = Awaited<ReturnType<typeof expenses>>;

export function expensesTables(x: Expenses): ReportTable[] {
  // A list of rejected entries still adds up to what it shows.
  const counted = x.selected === "rejected" ? x.rows : x.rows.filter((e) => e.state !== "rejected");
  return [
    {
      key: "expenses",
      title: x.selected ? EXPENSE_STATE_LABELS[x.selected] : "All expenses",
      note: x.selected ? undefined : "The total leaves out rejected and void entries.",
      columns: [
        { label: "ID" },
        { label: "Date" },
        { label: "Type" },
        { label: "Category" },
        { label: "Payee" },
        { label: "Requested by" },
        { label: "Amount (LKR)", align: "right" },
        { label: "Status" },
      ],
      rows: x.rows.map((e) => [
        e.number,
        e.date,
        e.type,
        e.category,
        e.payee,
        e.requester,
        rupees(e.amount),
        EXPENSE_STATE_LABELS[e.state],
      ]),
      total: [
        `${x.rows.length} entr${x.rows.length === 1 ? "y" : "ies"}`,
        "",
        "",
        "",
        "",
        "",
        rupees(counted.reduce((t, e) => t.plus(e.amount), dec(0))),
        "",
      ],
    },
    {
      key: "recurring",
      title: "Recurring expenses",
      note: "Active schedules. The monthly column spreads quarterly and annual costs evenly.",
      columns: [
        { label: "Expense" },
        { label: "Vendor" },
        { label: "Category" },
        { label: "Cycle" },
        { label: "Next due" },
        { label: "Owner" },
        { label: "Amount (LKR)", align: "right" },
        { label: "Per month (LKR)", align: "right" },
      ],
      rows: x.recurring.map((r) => [
        r.name,
        r.vendor,
        r.category,
        r.cycle[0].toUpperCase() + r.cycle.slice(1),
        r.nextDue,
        r.owner,
        rupees(r.amount),
        rupees(r.monthly),
      ]),
      total: ["Total", "", "", "", "", "", "", rupees(x.monthlyRecurring)],
    },
  ];
}
