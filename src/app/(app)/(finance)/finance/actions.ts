"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checked, int, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { dispatchFor } from "@/server/events/dispatcher";
import { fileFromForm } from "@/server/services/files";
import {
  approveInvoice,
  createCreditNote,
  createInvoiceDraft,
  discardDraft,
  duplicateInvoice,
  requestVoid,
  requestWriteOff,
  sendInvoice,
  sendInvoiceToClient,
  updateInvoiceDraft,
  type InvoiceInput,
} from "@/server/services/finance/invoices";
import {
  applyCredit,
  markChequeBounced,
  markChequeRealised,
  markRefundPaid,
  recordPayment,
  requestRefund,
} from "@/server/services/finance/payments";
import {
  createBankAccount,
  ignoreLine,
  importStatement,
  manualMatch,
  unmatch,
  updateBankAccount,
  MAX_STATEMENT_BYTES,
  DATE_FORMATS,
} from "@/server/services/finance/bank";
import {
  attachExpenseReceipt,
  createExpense,
  createRecurringExpense,
  markExpensePaid,
  setBudgetLine,
  setRecurringActive,
  voidExpense,
} from "@/server/services/finance/expenses";
import { addForecastEntry, removeForecastEntry } from "@/server/services/finance/cashflow";
import { closeMonth, confirmReview, reopenMonth } from "@/server/services/finance/month-close";
import { EXPORT_KINDS, exportMonth, type ExportKind } from "@/server/services/finance/export";
import type { PaymentMethod } from "@prisma/client";
import type { ActionState } from "@/lib/action-state";

const INVOICES = { routeKey: "finance.invoices" };
const PAYMENTS = { routeKey: "finance.payments" };
const EXPENSES = { routeKey: "finance.expenses" };

function refresh(...paths: string[]) {
  for (const p of ["/finance", "/command", ...paths]) revalidatePath(p);
}

// ─── Invoices ────────────────────────────────────────────────────────────────

function invoiceFields(fd: FormData): InvoiceInput {
  const d = fd.getAll("lineDescription").map(String);
  const q = fd.getAll("lineQuantity").map(String);
  const p = fd.getAll("lineUnitPrice").map(String);
  const t = fd.getAll("lineTaxRateId").map(String);
  return {
    companyId: str(fd, "companyId"),
    dueDate: str(fd, "dueDate"),
    currency: (opt(fd, "currency") ?? "LKR").toUpperCase(),
    fxRate: opt(fd, "fxRate"),
    discountPct: opt(fd, "discountPct") ?? "0",
    scheduleLabel: opt(fd, "scheduleLabel"),
    paymentInstructions: opt(fd, "paymentInstructions"),
    notes: opt(fd, "notes"),
    lines: d
      .map((description, i) => ({
        description: description.trim(),
        quantity: q[i] || "1",
        unitPrice: (p[i] || "0").replace(/,/g, ""),
        taxRateId: t[i] || undefined,
      }))
      .filter((l) => l.description),
  };
}

export async function createInvoiceAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      target = `/finance/invoices/${(await createInvoiceDraft(actor, invoiceFields(fd))).id}`;
    },
    INVOICES,
  );
  if (!res.ok) return res;
  refresh("/finance/invoices");
  redirect(target);
}

export async function saveInvoiceAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      await updateInvoiceDraft(actor, id, invoiceFields(fd), int(fd, "version"));
      return "Draft saved.";
    },
    INVOICES,
  );
  if (res.ok) refresh("/finance/invoices", `/finance/invoices/${id}`);
  return res;
}

export async function invoiceStepAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "approve": {
          const inv = await approveInvoice(actor, id, int(fd, "version"));
          return `Approved as ${inv.number}. Send it next.`;
        }
        case "send": {
          const r = await sendInvoice(actor, id, int(fd, "version"));
          return r.emailed
            ? `Sent to ${r.recipient} with ${r.fileName} attached.`
            : `Marked sent — download ${r.fileName} and send it${r.recipient ? ` to ${r.recipient}` : ""}. No email transport is configured.`;
        }
        case "discard":
          await discardDraft(actor, id, str(fd, "reason"), int(fd, "version"));
          return "Draft discarded.";
        case "duplicate":
          target = `/finance/invoices/${(await duplicateInvoice(actor, id)).id}`;
          return;
        case "void":
          await requestVoid(actor, id, str(fd, "reason"));
          return "Sent to the Owner — the invoice is voided only when they approve.";
        case "write_off":
          await requestWriteOff(actor, id, str(fd, "reason"));
          return "Write-off sent to the Owner for approval.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    INVOICES,
  );
  if (!res.ok) return res;
  refresh("/finance/invoices", `/finance/invoices/${id}`);
  if (target) redirect(target);
  return res;
}

export async function creditNoteAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      const r = await createCreditNote(actor, id, {
        amount: str(fd, "amount").replace(/,/g, ""),
        reason: str(fd, "reason"),
      });
      return `Credit note ${r.creditNote.number} issued. ${r.invoice.status === "void" ? "The invoice is fully credited." : ""}`;
    },
    INVOICES,
  );
  if (res.ok) refresh("/finance/invoices", `/finance/invoices/${id}`);
  return res;
}

/** E-93: Finance sends an issued invoice to the client by email or WhatsApp. */
export async function financeSendInvoiceAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const channel = str(fd, "channel") === "whatsapp" ? "whatsapp" : "email";
      const r = await sendInvoiceToClient(actor, str(fd, "id"), {
        channel,
        to: channel === "email" ? str(fd, "email") : str(fd, "phone"),
      });
      return channel === "email"
        ? { message: `Invoice emailed to ${r.to}.`, data: { waUrl: null } }
        : {
            message: "Ready — press the button to open WhatsApp with the message and the link, then send it.",
            data: { waUrl: r.waUrl },
          };
    },
    INVOICES,
  );
  return res;
}

// ─── Payments ────────────────────────────────────────────────────────────────

export async function recordPaymentAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const ids = fd.getAll("allocInvoiceId").map(String);
      const amounts = fd.getAll("allocAmount").map(String);
      const rates = fd.getAll("allocRate").map(String);
      const allocations = ids
        .map((invoiceId, i) => ({
          invoiceId,
          amount: (amounts[i] ?? "").replace(/,/g, ""),
          rate: rates[i] || undefined,
        }))
        .filter((a) => a.amount && Number(a.amount) > 0);
      const r = await recordPayment(actor, {
        companyId: str(fd, "companyId"),
        amount: str(fd, "amount").replace(/,/g, ""),
        currency: (opt(fd, "currency") ?? "LKR").toUpperCase(),
        fxRate: opt(fd, "fxRate"),
        method: str(fd, "method") as PaymentMethod,
        reference: opt(fd, "reference"),
        receivedOn: str(fd, "receivedOn"),
        notes: opt(fd, "notes"),
        allocations,
      });
      // E-85: commission (AUT-17), partner earnings and goals follow the payment now rather than waiting for the worker.
      await dispatchFor("Payment", r.payment.id, ["payment.recorded"]);
      const credit = Number(r.payment.unallocated);
      return `Recorded ${r.payment.number}.${r.allocations.length ? ` ${r.allocations.map((a) => `${a.number} → ${a.status.replace("_", " ")}`).join(", ")}.` : ""}${credit > 0 ? ` ${r.payment.currency} ${r.payment.unallocated.toFixed(2)} kept as the client's credit.` : ""}`;
    },
    PAYMENTS,
  );
  if (res.ok) refresh("/finance/payments", "/finance/invoices");
  return res;
}

export async function paymentStepAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "realised":
          await markChequeRealised(actor, id, str(fd, "date"));
          return "Cheque marked realised.";
        case "bounced": {
          const r = await markChequeBounced(actor, id, str(fd, "reason"));
          return `Cheque bounced — ${r.reversed.length} invoice${r.reversed.length === 1 ? "" : "s"} unpaid again; a task was created to collect.`;
        }
        case "credit":
          await applyCredit(actor, id, {
            invoiceId: str(fd, "invoiceId"),
            amount: str(fd, "amount").replace(/,/g, ""),
            rate: opt(fd, "rate"),
          });
          return "Credit applied.";
        case "refund":
          await requestRefund(actor, id, { amount: str(fd, "amount").replace(/,/g, ""), reason: str(fd, "reason") });
          return "Refund sent to the Owner for approval.";
        case "refund_paid":
          await markRefundPaid(actor, id, str(fd, "date"));
          return "Refund marked paid.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    PAYMENTS,
  );
  if (res.ok) refresh("/finance/payments", "/finance/invoices");
  return res;
}

// ─── Bank ────────────────────────────────────────────────────────────────────

function mappingFields(fd: FormData) {
  const format = str(fd, "dateFormat");
  return {
    date: str(fd, "mapDate") || "Date",
    description: str(fd, "mapDescription") || "Description",
    reference: opt(fd, "mapReference"),
    amount: opt(fd, "mapAmount"),
    debit: opt(fd, "mapDebit"),
    credit: opt(fd, "mapCredit"),
    dateFormat: ((DATE_FORMATS as readonly string[]).includes(format)
      ? format
      : "DD/MM/YYYY") as (typeof DATE_FORMATS)[number],
    skipRows: Number(opt(fd, "skipRows") ?? "0") || 0,
  };
}

export async function createBankAccountAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      await createBankAccount(actor, {
        name: str(fd, "name"),
        bankName: str(fd, "bankName"),
        accountLast4: str(fd, "accountLast4"),
        currency: opt(fd, "currency") ?? "LKR",
        balance: str(fd, "balance").replace(/,/g, ""),
        balanceAsOf: str(fd, "balanceAsOf"),
        csvMapping: mappingFields(fd),
      });
      return "Bank account added.";
    },
    PAYMENTS,
  );
  if (res.ok) refresh("/finance/payments", "/finance/cash-flow");
  return res;
}

export async function updateBankAccountAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      await updateBankAccount(actor, str(fd, "id"), {
        balance: opt(fd, "balance")?.replace(/,/g, ""),
        balanceAsOf: opt(fd, "balanceAsOf"),
        csvMapping: checked(fd, "saveMapping") ? mappingFields(fd) : undefined,
      });
      return "Saved.";
    },
    PAYMENTS,
  );
  if (res.ok) refresh("/finance/payments", "/finance/cash-flow");
  return res;
}

export async function importStatementAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const f = fd.get("statement");
      if (!(f instanceof File) || f.size === 0)
        throw new ValidationError("Choose the statement CSV.", { statement: "Required" });
      if (f.size > MAX_STATEMENT_BYTES) throw new ValidationError("The statement is larger than 2 MB.");
      const r = await importStatement(actor, str(fd, "bankAccountId"), await f.text());
      if (r.errors.length)
        throw new ValidationError(
          `Nothing imported — fix the file or the column mapping: ${r.errors
            .slice(0, 5)
            .map((e) => `line ${e.line}: ${e.message}`)
            .join("; ")}`,
        );
      return `Imported ${r.imported} line${r.imported === 1 ? "" : "s"} (${r.skipped} already imported); ${r.matched} matched automatically.`;
    },
    PAYMENTS,
  );
  if (res.ok) refresh("/finance/payments", "/finance/month-close");
  return res;
}

export async function bankLineAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      if (step === "match") {
        const target = str(fd, "target");
        const [kind, targetId] = target.split(":");
        if (!targetId) throw new ValidationError("Choose a payment or an expense.", { target: "Required" });
        await manualMatch(actor, id, kind === "payment" ? { paymentId: targetId } : { expenseId: targetId });
        return "Matched.";
      }
      if (step === "ignore") {
        await ignoreLine(actor, id, str(fd, "reason"));
        return "Marked as reconciled without a record.";
      }
      if (step === "unmatch") {
        await unmatch(actor, id);
        return "Unmatched.";
      }
      throw new ValidationError("Unknown step.");
    },
    PAYMENTS,
  );
  if (res.ok) refresh("/finance/payments", "/finance/month-close");
  return res;
}

// ─── Expenses ────────────────────────────────────────────────────────────────

export async function createExpenseAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const receipt = await fileFromForm(fd.get("receipt"));
      const e = await createExpense(
        actor,
        {
          date: str(fd, "date"),
          categoryId: str(fd, "categoryId"),
          vendorId: str(fd, "vendorId"),
          description: str(fd, "description"),
          amount: str(fd, "amount").replace(/,/g, ""),
          currency: (opt(fd, "currency") ?? "LKR").toUpperCase(),
          fxRate: opt(fd, "fxRate"),
          paymentMethod: str(fd, "paymentMethod") as "bank",
          responsibleUserId: str(fd, "responsibleUserId"),
          type: (opt(fd, "type") ?? "one_off") as "one_off",
        },
        receipt,
      );
      const route = e.status === "pending_approval" ? "Sent for approval." : e.status === "approved" ? "Approved." : "";
      return `Recorded ${e.number}. ${route}${e.receiptFileId ? "" : " Receipt pending — a 3-working-day task was created."}`;
    },
    EXPENSES,
  );
  if (res.ok) refresh("/finance/expenses", "/finance/month-close");
  return res;
}

export async function expenseStepAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "receipt": {
          const receipt = await fileFromForm(fd.get("receipt"));
          if (!receipt) throw new ValidationError("Choose the receipt (PDF or photo).", { receipt: "Required" });
          await attachExpenseReceipt(actor, id, receipt);
          return "Receipt attached.";
        }
        case "paid":
          await markExpensePaid(actor, id, { paidOn: str(fd, "paidOn"), version: int(fd, "version") });
          return "Marked paid.";
        case "void":
          await voidExpense(actor, id, str(fd, "reason"), int(fd, "version"));
          return "Expense voided.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    EXPENSES,
  );
  if (res.ok) refresh("/finance/expenses", "/finance/month-close");
  return res;
}

export async function setBudgetAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const [y, m] = str(fd, "month").split("-").map(Number);
      await setBudgetLine(actor, {
        year: y,
        month: m,
        categoryId: str(fd, "categoryId"),
        amount: str(fd, "amount").replace(/,/g, ""),
      });
      return "Budget saved.";
    },
    EXPENSES,
  );
  if (res.ok) refresh("/finance/expenses");
  return res;
}

export async function createRecurringAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      await createRecurringExpense(actor, {
        name: str(fd, "name"),
        vendorId: str(fd, "vendorId"),
        categoryId: str(fd, "categoryId"),
        amount: str(fd, "amount").replace(/,/g, ""),
        currency: (opt(fd, "currency") ?? "LKR").toUpperCase(),
        fxRate: opt(fd, "fxRate"),
        paymentMethod: (opt(fd, "paymentMethod") ?? "bank") as "bank",
        cycle: str(fd, "cycle") as "monthly",
        nextDueDate: str(fd, "nextDueDate"),
        leadDays: Number(opt(fd, "leadDays") ?? "4"),
        ownerId: str(fd, "ownerId"),
      });
      return "Recurring expense added — it is raised before each due date.";
    },
    { routeKey: "finance.recurring" },
  );
  if (res.ok) refresh("/finance/recurring", "/finance/cash-flow");
  return res;
}

export async function toggleRecurringAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const active = str(fd, "active") === "true";
      await setRecurringActive(actor, str(fd, "id"), active);
      return active ? "Resumed." : "Paused.";
    },
    { routeKey: "finance.recurring" },
  );
  if (res.ok) refresh("/finance/recurring", "/finance/cash-flow");
  return res;
}

// ─── Cash flow and close ─────────────────────────────────────────────────────

export async function forecastEntryAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      if (str(fd, "step") === "remove") {
        await removeForecastEntry(actor, str(fd, "id"));
        return "Removed.";
      }
      await addForecastEntry(actor, {
        date: str(fd, "date"),
        direction: str(fd, "direction") as "inflow",
        label: str(fd, "label"),
        amount: str(fd, "amount").replace(/,/g, ""),
      });
      return "Added to the forecast.";
    },
    { routeKey: "finance.cashflow" },
  );
  if (res.ok) refresh("/finance/cash-flow");
  return res;
}

export async function monthCloseAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const period = str(fd, "period");
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      if (step === "review") {
        await confirmReview(actor, period);
        return "Review confirmed.";
      }
      if (step === "close") {
        await closeMonth(actor, period);
        return `${period} is closed and locked.`;
      }
      if (step === "reopen") {
        await reopenMonth(actor, period, str(fd, "reason"));
        return `${period} reopened — changes are audited; confirm the review again before closing.`;
      }
      throw new ValidationError("Unknown step.");
    },
    { routeKey: "finance.close" },
  );
  if (res.ok) refresh("/finance/month-close");
  return res;
}

export async function exportAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return runAction(
    fd,
    async (actor) => {
      const kind = str(fd, "kind");
      if (!(EXPORT_KINDS as readonly string[]).includes(kind)) throw new ValidationError("Choose what to export.");
      const r = await exportMonth(actor, str(fd, "period"), kind as ExportKind);
      return {
        message: `${r.rows} record${r.rows === 1 ? "" : "s"} exported${r.provisional ? " (provisional — the month is not closed)" : ""}.`,
        data: { fileName: r.fileName, csv: r.csv },
      };
    },
    { routeKey: "finance.close" },
  );
}
