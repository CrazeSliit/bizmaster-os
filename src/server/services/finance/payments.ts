/**
 * Payments (FIN-05, FIN-S3/S4/S5/S12) and refunds (FIN-06).
 *
 * Recorded only by Finance or an Owner, by hand, with a fresh 2FA step-up —
 * never by automation (P-4). One payment can settle several invoices; what is
 * not allocated stays as the customer's credit and can be applied later or
 * refunded (Owner approval). A bounced cheque reverses its allocations.
 *
 * Cross-currency (FIN-S12): allocations are entered in the payment currency.
 *  • same currency → FX gain/loss = amount × (payment rate − invoice rate)
 *  • LKR paid against a foreign invoice → the bank's rate converts it; gain/loss
 *    = LKR received − invoice amount × the invoice's issue-date rate
 *  • foreign currency paid against an LKR invoice → converted at the payment rate
 */
import { z } from "zod";
import type { PaymentMethod, Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireStepUp } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { createSystemTask } from "@/server/services/tasks";
import { assertPeriodOpen } from "@/server/services/finance/period";
import { outstandingOf, settleStatus } from "@/server/services/finance/invoices";
import { PAYMENT_METHODS } from "@/server/services/finance/expenses";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { dec, isCurrencyCode, roundMoney } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { addWorkingDays, toDateKey } from "@/lib/workdays";

const ENTITY = "Payment";
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const RATE = /^\d+(\.\d{1,6})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const allocationInput = z.object({
  invoiceId: z.string().min(1),
  /** In the payment currency. */
  amount: z.string().regex(AMOUNT, "Amount"),
  /** LKR per 1 unit of the invoice currency — only when LKR pays a foreign-currency invoice. */
  rate: z.string().regex(RATE).optional(),
});

export const paymentInput = z.object({
  companyId: z.string().min(1, "Choose the client"),
  amount: z.string().regex(AMOUNT, "Enter the amount received"),
  currency: z.string().default(BASE_CURRENCY),
  fxRate: z.string().regex(RATE, "Rate to LKR").optional(),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().trim().max(120).optional(),
  receivedOn: z.string().regex(DATE, "Date received"),
  notes: z.string().trim().max(1000).optional(),
  allocations: z.array(allocationInput).max(30).default([]),
});
export type PaymentInput = z.input<typeof paymentInput>;

/** Recording money is Finance's job — or an Owner's (FIN-05, P-4). */
async function requireFinanceRole(
  actor: Actor,
  action: string,
  entityId?: string,
  now: Date = new Date(),
): Promise<UserActor> {
  const ctx = { action, entityType: ENTITY, entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "full", ctx);
  if (!user.isOwner && !user.roleKeys.includes("finance")) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "finance or owner only (P-4)" } });
    throw new ForbiddenError("Only Finance or an Owner can record money.");
  }
  requireStepUp(user, now);
  return user;
}

type PayCurrency = { currency: string; fxRate: Prisma.Decimal };

/** Convert one allocation to the invoice currency and compute its realised FX gain/loss in LKR. */
export function convertAllocation(pay: PayCurrency, inv: PayCurrency, amount: Prisma.Decimal, rate?: string) {
  if (pay.currency === inv.currency) {
    return { invoiceAmount: amount, fxGainLoss: roundMoney(amount.times(pay.fxRate.minus(inv.fxRate))) };
  }
  if (pay.currency === BASE_CURRENCY) {
    if (!rate || dec(rate).lte(0))
      throw new ValidationError(`Enter the bank's LKR rate for the ${inv.currency} invoice.`, { rate: "Required" });
    const invoiceAmount = roundMoney(amount.dividedBy(rate));
    return { invoiceAmount, fxGainLoss: roundMoney(amount.minus(invoiceAmount.times(inv.fxRate))) };
  }
  if (inv.currency === BASE_CURRENCY)
    return { invoiceAmount: roundMoney(amount.times(pay.fxRate)), fxGainLoss: dec(0) };
  throw new ValidationError("Record a payment in LKR or in the invoice's own currency.");
}

async function allocate(
  tx: Tx,
  payment: { id: string; companyId: string; currency: string; fxRate: Prisma.Decimal },
  alloc: z.output<typeof allocationInput>,
  now: Date,
) {
  const inv = await tx.invoice.findUnique({ where: { id: alloc.invoiceId } });
  if (!inv || inv.companyId !== payment.companyId) throw new ValidationError("That invoice belongs to another client.");
  if (!["approved", "sent", "partly_paid", "overdue"].includes(inv.status))
    throw new ValidationError(
      `Invoice ${inv.number ?? ""} is ${inv.status.replace("_", " ")} — it can't take a payment.`,
    );
  const { invoiceAmount, fxGainLoss } = convertAllocation(payment, inv, dec(alloc.amount), alloc.rate);
  const balance = outstandingOf(inv);
  if (invoiceAmount.gt(balance)) {
    throw new ValidationError(
      `Invoice ${inv.number} has ${inv.currency} ${balance.toFixed(2)} left — allocate at most that; the rest stays as the client's credit (FIN-S4).`,
    );
  }
  await tx.paymentAllocation.create({
    data: { paymentId: payment.id, invoiceId: inv.id, amount: invoiceAmount, fxGainLoss },
  });
  await tx.invoice.update({ where: { id: inv.id }, data: { amountPaid: { increment: invoiceAmount } } });
  const after = await settleStatus(tx, inv.id, now);
  return {
    invoiceId: inv.id,
    number: inv.number,
    invoiceAmount: invoiceAmount.toFixed(2),
    fxGainLoss: fxGainLoss.toFixed(2),
    status: after.status,
  };
}

/** FIN-05: full, partial, over-payment, several invoices, cheque. */
export async function recordPayment(actor: Actor, raw: PaymentInput, now: Date = new Date()) {
  const user = await requireFinanceRole(actor, "payment.record", undefined, now);
  const p = paymentInput.safeParse(raw);
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
    throw new ValidationError(p.error.issues[0]?.message ?? "Invalid payment", fieldErrors);
  }
  const input = p.data;
  input.currency = input.currency.toUpperCase();
  if (!isCurrencyCode(input.currency))
    throw new ValidationError("Use a 3-letter currency code.", { currency: "Invalid" });
  if (input.currency !== BASE_CURRENCY && !input.fxRate)
    throw new ValidationError(`Enter the ${input.currency} → LKR rate on the day received.`, { fxRate: "Required" });
  if (dec(input.amount).lte(0)) throw new ValidationError("The amount must be above zero.", { amount: "Above zero" });
  if (input.receivedOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("The payment date can't be in the future.", { receivedOn: "Not in the future" });
  if (input.method === "cheque" && !input.reference)
    throw new ValidationError("Enter the cheque number.", { reference: "Required for cheques" });
  const allocated = input.allocations.reduce((t, a) => t.plus(a.amount), dec(0));
  if (allocated.gt(input.amount)) throw new ValidationError("The allocations add up to more than the amount received.");
  if (new Set(input.allocations.map((a) => a.invoiceId)).size !== input.allocations.length)
    throw new ValidationError("Each invoice only once per payment.");
  await assertPeriodOpen(prisma, dateOnly(input.receivedOn));
  const company = await prisma.company.findFirst({ where: { id: input.companyId, deletedAt: null } });
  if (!company) throw new ValidationError("Client not found.", { companyId: "Not found" });

  return prisma.$transaction(async (tx) => {
    const number = await allocateNumber(tx, "RCPT", now);
    const payment = await tx.payment.create({
      data: {
        number,
        companyId: company.id,
        amount: dec(input.amount),
        currency: input.currency,
        fxRate: dec(input.currency === BASE_CURRENCY ? "1" : input.fxRate!),
        method: input.method as PaymentMethod,
        reference: input.reference ?? null,
        receivedOn: dateOnly(input.receivedOn),
        status: input.method === "cheque" ? "recorded" : "realised",
        unallocated: roundMoney(dec(input.amount).minus(allocated)),
        recordedById: user.userId,
        notes: input.notes ?? null,
      },
    });
    const results = [];
    for (const a of input.allocations) results.push(await allocate(tx, payment, a, now));
    await writeAudit(tx, {
      actor,
      action: "payment.record",
      entityType: ENTITY,
      entityId: payment.id,
      after: {
        number,
        amount: input.amount,
        currency: input.currency,
        method: input.method,
        allocations: results,
        credit: payment.unallocated.toString(),
      },
    });
    await emitEvent(tx, {
      type: "payment.recorded",
      entityType: ENTITY,
      entityId: payment.id,
      actor,
      payload: { companyId: company.id, invoiceIds: results.map((r) => r.invoiceId) },
    });
    return { payment, allocations: results };
  });
}

/** FIN-S4: apply a customer's credit (unallocated money) to another invoice. */
export async function applyCredit(
  actor: Actor,
  paymentId: string,
  alloc: z.input<typeof allocationInput>,
  now: Date = new Date(),
) {
  await requireFinanceRole(actor, "payment.apply_credit", paymentId, now);
  const a = allocationInput.parse(alloc);
  return prisma.$transaction(async (tx) => {
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.status === "bounced") throw new NotFoundError("Payment not found.");
    if (dec(a.amount).gt(payment.unallocated))
      throw new ValidationError(`Only ${payment.currency} ${payment.unallocated.toFixed(2)} of credit is left.`);
    await assertPeriodOpen(tx, dateOnly(toDateKey(now, TIME_ZONE)));
    const res = await tx.payment.updateMany({
      where: { id: paymentId, version: payment.version },
      data: { unallocated: { decrement: dec(a.amount) }, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    const r = await allocate(tx, payment, a, now);
    await writeAudit(tx, { actor, action: "payment.apply_credit", entityType: ENTITY, entityId: paymentId, after: r });
    await emitEvent(tx, {
      type: "payment.recorded",
      entityType: ENTITY,
      entityId: paymentId,
      actor,
      payload: { companyId: payment.companyId, invoiceIds: [r.invoiceId], credit: true },
    });
    return r;
  });
}

export async function markChequeRealised(actor: Actor, id: string, realisedOn: string, now: Date = new Date()) {
  await requireFinanceRole(actor, "payment.cheque_realised", id, now);
  if (!DATE.test(realisedOn) || realisedOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("Enter the date the cheque cleared.", { realisedOn: "Invalid" });
  return prisma.$transaction(async (tx) => {
    const res = await tx.payment.updateMany({
      where: { id, method: "cheque", status: "recorded" },
      data: { status: "realised", chequeRealisedOn: dateOnly(realisedOn), version: { increment: 1 } },
    });
    if (res.count === 0) throw new ValidationError("Only a recorded cheque can be marked realised.");
    await writeAudit(tx, {
      actor,
      action: "payment.cheque_realised",
      entityType: ENTITY,
      entityId: id,
      after: { realisedOn },
    });
    return tx.payment.findUniqueOrThrow({ where: { id } });
  });
}

/** FIN-S5: the cheque bounced — allocations reversed, invoices back to unpaid/overdue, task to Finance, audited. */
export async function markChequeBounced(actor: Actor, id: string, reason: string, now: Date = new Date()) {
  const user = await requireFinanceRole(actor, "payment.cheque_bounced", id, now);
  if (reason.trim().length < 3) throw new ValidationError("Give the bank's reason.", { reason: "Required" });
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: { allocations: { include: { invoice: true } }, company: { select: { name: true } } },
  });
  if (!payment) throw new NotFoundError("Payment not found.");
  if (payment.method !== "cheque" || payment.status === "bounced")
    throw new ValidationError("Only a cheque that has not bounced can be marked bounced.");
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const res = await tx.payment.updateMany({
      where: { id, version: payment.version },
      data: {
        status: "bounced",
        bouncedAt: now,
        unallocated: 0,
        notes: [payment.notes, `Bounced: ${reason.trim()}`].filter(Boolean).join("\n"),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const reversed = [];
    for (const a of payment.allocations) {
      await tx.invoice.update({ where: { id: a.invoiceId }, data: { amountPaid: { decrement: a.amount } } });
      await tx.paymentAllocation.delete({ where: { id: a.id } });
      const inv = await settleStatus(tx, a.invoiceId, now);
      reversed.push({ invoice: a.invoice.number, amount: a.amount.toString(), status: inv.status });
      await notify(tx, {
        userId: a.invoice.ownerId,
        type: "task.escalated",
        title: "Cheque bounced",
        body: `The cheque for ${a.invoice.number} (${payment.company.name}) bounced — the invoice is unpaid again.`,
        link: `/finance/invoices/${a.invoiceId}`,
        priority: "high",
      });
    }
    await createSystemTask(tx, {
      sourceKey: `payment:${id}:bounced`,
      source: "finance",
      title: `Cheque ${payment.reference ?? ""} from ${payment.company.name} bounced — contact them and collect again`,
      ownerId: payment.recordedById === user.userId ? user.userId : payment.recordedById,
      dueAt: addWorkingDays(now, 1, cal),
      priority: "high",
      relatedEntityType: ENTITY,
      relatedEntityId: id,
      link: `/finance/payments?focus=${id}`,
    });
    await writeAudit(tx, {
      actor,
      action: "payment.cheque_bounced",
      entityType: ENTITY,
      entityId: id,
      before: { status: payment.status },
      after: { status: "bounced", reversed },
      meta: { reason },
    });
    await emitEvent(tx, {
      type: "payment.bounced",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { companyId: payment.companyId, invoiceIds: payment.allocations.map((a) => a.invoiceId) },
    });
    return { reversed };
  });
}

// ─── Refunds (FIN-06) ────────────────────────────────────────────────────────

/** Refund a customer's credit: the money is reserved now and goes back to credit if the Owner rejects. */
export async function requestRefund(
  actor: Actor,
  paymentId: string,
  input: { amount: string; reason: string },
  now: Date = new Date(),
) {
  const user = await requireFinanceRole(actor, "refund.request", paymentId, now);
  if (!AMOUNT.test(input.amount) || dec(input.amount).lte(0))
    throw new ValidationError("Enter the refund amount.", { amount: "Above zero" });
  if (input.reason.trim().length < 5)
    throw new ValidationError("Explain the refund (at least 5 characters).", { reason: "Required" });
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { company: { select: { name: true } } },
  });
  if (!payment || payment.status === "bounced") throw new NotFoundError("Payment not found.");
  if (dec(input.amount).gt(payment.unallocated))
    throw new ValidationError(
      `Only the client's credit of ${payment.currency} ${payment.unallocated.toFixed(2)} can be refunded.`,
    );
  const refund = await prisma.$transaction(async (tx) => {
    const res = await tx.payment.updateMany({
      where: { id: paymentId, version: payment.version },
      data: { unallocated: { decrement: dec(input.amount) }, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    const r = await tx.refund.create({
      data: {
        companyId: payment.companyId,
        paymentId,
        amount: dec(input.amount),
        currency: payment.currency,
        reason: input.reason.trim(),
        createdById: user.userId,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "refund.request",
      entityType: "Refund",
      entityId: r.id,
      after: { amount: input.amount, currency: payment.currency, paymentId },
    });
    return r;
  });
  const approval = await requestApproval(
    actor,
    {
      type: "refund",
      subjectType: "Refund",
      subjectId: refund.id,
      title: `Refund ${payment.currency} ${dec(input.amount).toFixed(2)} to ${payment.company.name}`,
      reason: input.reason.trim(),
      amount: dec(input.amount).toFixed(2),
      currency: payment.currency,
      fxRate: payment.fxRate.toString(),
    },
    now,
  );
  return prisma.refund.update({ where: { id: refund.id }, data: { approvalRequestId: approval.id } });
}

export async function applyRefundDecision(tx: Tx, refundId: string, approved: boolean) {
  const r = await tx.refund.findUnique({ where: { id: refundId } });
  if (!r || r.status !== "pending_approval") return;
  await tx.refund.update({ where: { id: refundId }, data: { status: approved ? "approved" : "rejected" } });
  // Rejected: the reserved amount is the client's credit again.
  if (!approved && r.paymentId)
    await tx.payment.update({ where: { id: r.paymentId }, data: { unallocated: { increment: r.amount } } });
}

export async function markRefundPaid(actor: Actor, refundId: string, paidOn: string, now: Date = new Date()) {
  await requireFinanceRole(actor, "refund.mark_paid", refundId, now);
  if (!DATE.test(paidOn) || paidOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("Enter the date the refund was paid.", { paidOn: "Invalid" });
  await assertPeriodOpen(prisma, dateOnly(paidOn));
  return prisma.$transaction(async (tx) => {
    const res = await tx.refund.updateMany({
      where: { id: refundId, status: "approved" },
      data: { status: "paid", paidAt: dateOnly(paidOn) },
    });
    if (res.count === 0) throw new ValidationError("Only an approved refund can be marked paid.");
    await writeAudit(tx, {
      actor,
      action: "refund.mark_paid",
      entityType: "Refund",
      entityId: refundId,
      after: { paidOn },
    });
    return tx.refund.findUniqueOrThrow({ where: { id: refundId } });
  });
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export type PaymentView = "all" | "cheques" | "credit" | "bounced" | "unreconciled";

export async function listPayments(actor: Actor, filter: { view?: PaymentView; q?: string } = {}) {
  await requireArea(actor, "finance", "full", { action: "payment.list", entityType: ENTITY });
  const q = filter.q?.trim();
  const byView: Record<PaymentView, Prisma.PaymentWhereInput> = {
    all: {},
    cheques: { method: "cheque", status: "recorded" },
    credit: { unallocated: { gt: 0 }, status: { not: "bounced" } },
    bounced: { status: "bounced" },
    unreconciled: { reconciledAt: null, status: { not: "bounced" } },
  };
  return prisma.payment.findMany({
    where: {
      ...byView[filter.view ?? "all"],
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" } },
              { reference: { contains: q, mode: "insensitive" } },
              { company: { name: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    include: {
      company: { select: { id: true, name: true } },
      allocations: { include: { invoice: { select: { id: true, number: true, currency: true } } } },
    },
    orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }],
    take: 300,
  });
}

export async function listRefunds(actor: Actor) {
  await requireArea(actor, "finance", "full", { action: "refund.list", entityType: "Refund" });
  const rows = await prisma.refund.findMany({
    where: { status: { in: ["pending_approval", "approved"] } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const companies = new Map(
    (
      await prisma.company.findMany({
        where: { id: { in: rows.map((r) => r.companyId) } },
        select: { id: true, name: true },
      })
    ).map((c) => [c.id, c.name]),
  );
  return rows.map((r) => ({ ...r, companyName: companies.get(r.companyId) ?? "—" }));
}

/** Open invoices per client, for the payment form. */
export async function openInvoicesByCompany(actor: Actor) {
  await requireArea(actor, "finance", "full", { action: "payment.options", entityType: ENTITY });
  const invoices = await prisma.invoice.findMany({
    where: { status: { in: ["approved", "sent", "partly_paid", "overdue"] } },
    include: { company: { select: { id: true, name: true } } },
    orderBy: [{ dueDate: "asc" }],
  });
  const map = new Map<
    string,
    {
      id: string;
      name: string;
      invoices: { id: string; number: string; currency: string; balance: string; dueDate: string }[];
    }
  >();
  for (const i of invoices) {
    const entry = map.get(i.companyId) ?? { id: i.companyId, name: i.company.name, invoices: [] };
    entry.invoices.push({
      id: i.id,
      number: i.number ?? "draft",
      currency: i.currency,
      balance: outstandingOf(i).toFixed(2),
      dueDate: i.dueDate.toISOString().slice(0, 10),
    });
    map.set(i.companyId, entry);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}
