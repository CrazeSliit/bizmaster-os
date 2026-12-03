/**
 * Management P&L (FIN-13) — a decision view, not the statutory books (those stay
 * in the accounting system via the export / adapter, FIN-14).
 *
 *  revenue   = invoices issued in the period, net of discount and excluding tax,
 *              in LKR at the issue-date rate − credit notes issued in the period
 *  FX        = realised gains / losses on payments received in the period (FIN-S12)
 *  expenses  = approved and paid expenses dated in the period, by category
 *  gross     = revenue − direct costs;  net = revenue + FX − all expenses − write-offs
 */
import type { Prisma } from "@prisma/client";
import { prisma, together, type Db } from "@/server/db";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { dec, roundMoney } from "@/lib/money";
import { dateOnly, type Period } from "@/lib/periods";

const REVENUE_STATUSES = ["approved", "sent", "partly_paid", "paid", "overdue", "written_off"] as const;

export async function computePnl(db: Db, p: Period) {
  const range = { gte: dateOnly(p.fromKey), lt: dateOnly(p.toKey) };
  // Seven independent reads in one round; only the deals' business units depend on the invoices.
  const [invoices, unitRows, credits, fx, writeOffs, expenses, categories] = await together(
    db,
    () =>
      db.invoice.findMany({
        where: { status: { in: [...REVENUE_STATUSES] }, issueDate: range },
        select: { subtotal: true, discountTotal: true, taxTotal: true, fxRate: true, dealId: true },
      }),
    () => db.businessUnit.findMany({ select: { id: true, name: true } }),
    () =>
      db.creditNote.findMany({
        where: { status: "approved", approvedAt: { gte: p.from, lt: p.to } },
        include: { invoice: { select: { fxRate: true } } },
      }),
    () =>
      db.paymentAllocation.aggregate({
        where: { payment: { receivedOn: range, status: { not: "bounced" } } },
        _sum: { fxGainLoss: true },
      }),
    () =>
      db.invoice.findMany({
        where: { status: "written_off", writtenOffAt: { gte: p.from, lt: p.to } },
        select: { total: true, amountPaid: true, creditApplied: true, fxRate: true },
      }),
    () =>
      db.expense.findMany({
        where: { deletedAt: null, status: { in: ["approved", "paid"] }, date: range },
        select: { baseAmount: true, categoryId: true },
      }),
    () => db.expenseCategory.findMany({ orderBy: { sortOrder: "asc" } }),
  );
  const dealUnits = new Map(
    (
      await db.deal.findMany({
        where: { id: { in: invoices.map((i) => i.dealId).filter((x): x is string => !!x) } },
        select: { id: true, opportunity: { select: { businessUnitId: true } } },
      })
    ).map((d) => [d.id, d.opportunity.businessUnitId]),
  );
  const units = new Map(unitRows.map((u) => [u.id, u.name]));
  const byUnit = new Map<string, Prisma.Decimal>();
  let revenue = dec(0);
  let taxCollected = dec(0);
  for (const i of invoices) {
    const net = i.subtotal.minus(i.discountTotal).times(i.fxRate);
    revenue = revenue.plus(net);
    taxCollected = taxCollected.plus(i.taxTotal.times(i.fxRate));
    const unitId = i.dealId ? dealUnits.get(i.dealId) : null;
    const name = (unitId && units.get(unitId)) || "No business unit";
    byUnit.set(name, (byUnit.get(name) ?? dec(0)).plus(net));
  }
  const creditTotal = credits.reduce((t, c) => t.plus(c.amount.times(c.invoice.fxRate)), dec(0));
  revenue = revenue.minus(creditTotal);

  const fxGainLoss = fx._sum.fxGainLoss ?? dec(0);

  const writtenOff = writeOffs.reduce(
    (t, i) => t.plus(i.total.minus(i.amountPaid).minus(i.creditApplied).times(i.fxRate)),
    dec(0),
  );

  const byCategory = categories
    .map((c) => ({
      id: c.id,
      name: c.name,
      isDirect: c.isDirect,
      amount: expenses.filter((e) => e.categoryId === c.id).reduce((t, e) => t.plus(e.baseAmount), dec(0)),
    }))
    .filter((c) => !c.amount.isZero());
  const direct = byCategory.filter((c) => c.isDirect).reduce((t, c) => t.plus(c.amount), dec(0));
  const totalExpenses = byCategory.reduce((t, c) => t.plus(c.amount), dec(0));
  const gross = revenue.minus(direct);
  const net = revenue.plus(fxGainLoss).minus(totalExpenses).minus(writtenOff);
  const f = (d: Prisma.Decimal) => roundMoney(d).toFixed(2);
  return {
    period: p,
    revenue: f(revenue),
    revenueByUnit: [...byUnit.entries()]
      .map(([name, amount]) => ({ name, amount: f(amount) }))
      .sort((a, b) => Number(b.amount) - Number(a.amount)),
    creditNotes: f(creditTotal),
    taxCollected: f(taxCollected),
    fxGainLoss: f(fxGainLoss),
    writtenOff: f(writtenOff),
    expenses: byCategory.map((c) => ({ name: c.name, isDirect: c.isDirect, amount: f(c.amount) })),
    directCosts: f(direct),
    totalExpenses: f(totalExpenses),
    gross: f(gross),
    net: f(net),
  };
}

export async function managementPnl(actor: Actor, p: Period) {
  await requireHuman(actor, { action: "pnl.view", entityType: "Pnl" });
  await requireArea(actor, "finance", "full", { action: "pnl.view", entityType: "Pnl" });
  return computePnl(prisma, p);
}

export type Pnl = Awaited<ReturnType<typeof computePnl>>;
