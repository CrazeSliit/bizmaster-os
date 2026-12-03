/**
 * Accounting export (FIN-14): invoices, payments, expenses and payroll journals
 * for one month, in the documented CSV format (docs/ACCOUNTING_EXPORT.md).
 * A sensitive export: Finance or an Owner, fresh 2FA step-up, audited (SEC-S5).
 * A month that is not closed yet is exported as "provisional".
 */
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { requireArea } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { requireSensitiveExport } from "@/server/services/audit-query";
import { isPeriodClosed } from "@/server/services/finance/period";
import { CsvAccountingAdapter, type AccountingAdapter } from "@/server/integrations/accounting/adapter";
import { dateOnly, periodFromKey } from "@/lib/periods";

export const EXPORT_KINDS = ["invoices", "payments", "expenses", "payroll"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

const key = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

/** Push one month's records through an adapter (CSV here; an API adapter takes the same calls). */
export async function pushPeriod(adapter: AccountingAdapter, period: string, kinds: readonly ExportKind[]) {
  const p = periodFromKey(period);
  const range = { gte: dateOnly(p.fromKey), lt: dateOnly(p.toKey) };
  let count = 0;
  if (kinds.includes("invoices")) {
    const invoices = await prisma.invoice.findMany({
      where: { issueDate: range, number: { not: null } },
      include: { company: { select: { name: true } }, lines: { orderBy: { sortOrder: "asc" } } },
      orderBy: { number: "asc" },
    });
    for (const i of invoices) {
      await adapter.pushInvoice({
        number: i.number!,
        issueDate: key(i.issueDate),
        dueDate: key(i.dueDate),
        customer: i.company.name,
        currency: i.currency,
        fxRate: i.fxRate.toString(),
        subtotal: i.subtotal.toFixed(2),
        discount: i.discountTotal.toFixed(2),
        tax: i.taxTotal.toFixed(2),
        total: i.total.toFixed(2),
        status: i.status,
        lines: i.lines.map((l) => ({
          description: l.description,
          quantity: l.quantity.toString(),
          unitPrice: l.unitPrice.toFixed(2),
          tax: l.taxAmount.toFixed(2),
          amount: l.lineTotal.toFixed(2),
        })),
      });
      count++;
    }
  }
  if (kinds.includes("payments")) {
    const payments = await prisma.payment.findMany({
      where: { receivedOn: range },
      include: {
        company: { select: { name: true } },
        allocations: { include: { invoice: { select: { number: true } } } },
      },
      orderBy: { number: "asc" },
    });
    for (const pay of payments) {
      await adapter.pushPayment({
        number: pay.number,
        receivedOn: key(pay.receivedOn),
        customer: pay.company.name,
        method: pay.method,
        reference: pay.reference ?? "",
        currency: pay.currency,
        fxRate: pay.fxRate.toString(),
        amount: pay.amount.toFixed(2),
        status: pay.status,
        allocations: pay.allocations.map((a) => ({
          invoice: a.invoice.number ?? "",
          amount: a.amount.toFixed(2),
          fxGainLoss: a.fxGainLoss.toFixed(2),
        })),
        unallocated: pay.unallocated.toFixed(2),
      });
      count++;
    }
  }
  if (kinds.includes("expenses") || kinds.includes("payroll")) {
    const types =
      kinds.includes("expenses") && kinds.includes("payroll")
        ? undefined
        : kinds.includes("payroll")
          ? ["payroll" as const]
          : ["one_off" as const, "monthly_recurring" as const, "annual_recurring" as const];
    const expenses = await prisma.expense.findMany({
      where: {
        deletedAt: null,
        date: range,
        status: { in: ["approved", "paid"] },
        ...(types ? { type: { in: types } } : {}),
      },
      orderBy: { number: "asc" },
    });
    const categories = new Map((await prisma.expenseCategory.findMany()).map((c) => [c.id, c.name]));
    for (const e of expenses) {
      await adapter.pushExpense({
        number: e.number,
        date: key(e.date),
        category: categories.get(e.categoryId) ?? "",
        payee: e.payeeName,
        description: e.description,
        currency: e.currency,
        fxRate: e.fxRate.toString(),
        amount: e.amount.toFixed(2),
        amountLkr: e.baseAmount.toFixed(2),
        method: e.paymentMethod,
        status: e.status,
        type: e.type,
        receipt: !!e.receiptFileId,
      });
      count++;
    }
  }
  return count;
}

export async function exportMonth(actor: Actor, period: string, kind: ExportKind, now: Date = new Date()) {
  await requireArea(actor, "finance", "full", { action: "finance.export", entityType: "AccountingExport" });
  if (actor.kind === "user" && !actor.isOwner && !actor.roleKeys.includes("finance"))
    throw new ForbiddenError("Only Finance or an Owner can export the books.");
  let p;
  try {
    p = periodFromKey(period);
  } catch {
    throw new ValidationError("Pick a month (YYYY-MM).");
  }
  if (p.kind !== "month") throw new ValidationError("Pick a month (YYYY-MM).");
  const adapter = new CsvAccountingAdapter();
  const rows = await pushPeriod(adapter, period, [kind]);
  // Payroll journals carry salary totals — HR-sensitive (5.8).
  await requireSensitiveExport(
    actor,
    {
      entityType: "AccountingExport",
      description: `${kind} ${period}`,
      rowCount: rows,
      sensitivity: kind === "payroll" ? "hr" : "normal",
    },
    now,
  );
  const closed = await isPeriodClosed(prisma, period);
  const csv =
    kind === "invoices"
      ? adapter.invoicesCsv()
      : kind === "payments"
        ? adapter.paymentsCsv()
        : kind === "payroll"
          ? adapter.expensesCsv("payroll")
          : adapter.expensesCsv();
  return {
    fileName: `${period}_BIZmaster_${kind}${closed ? "" : "_provisional"}.csv`,
    csv,
    rows,
    provisional: !closed,
  };
}
