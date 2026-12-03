/**
 * Sales payment status badge (C-5, FIN-S13).
 *
 * Sales has no Finance access, but a deal's owner must chase its payment. The
 * owner of a won opportunity therefore sees one read-only word — Not invoiced /
 * Invoiced / Partly paid / Paid / Overdue — and nothing else from Finance.
 * The Owner can switch it off (`finance.salesPaymentBadge`).
 */
import { prisma } from "@/server/db";
import { requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { getSetting } from "@/server/services/settings";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";
import { dec } from "@/lib/money";

export type PaymentBadge = "Not invoiced" | "Invoiced" | "Partly paid" | "Paid" | "Overdue";

/** Invoices that the client has actually been asked to pay. */
const BILLED = ["approved", "sent", "partly_paid", "paid", "overdue"] as const;

interface BadgeInvoice {
  status: string;
  dueDate: Date;
  total: { toString(): string };
  amountPaid: { toString(): string };
  creditApplied: { toString(): string };
}

export function badgeFor(invoices: BadgeInvoice[], now: Date = new Date()): PaymentBadge {
  const billed = invoices.filter((i) => (BILLED as readonly string[]).includes(i.status));
  if (billed.length === 0) return "Not invoiced";
  const today = toDateKey(now, TIME_ZONE);
  const outstanding = (i: BadgeInvoice) =>
    dec(i.total.toString()).minus(i.amountPaid.toString()).minus(i.creditApplied.toString());
  // dueDate is a calendar date (stored as UTC midnight).
  if (
    billed.some((i) => i.status === "overdue" || (outstanding(i).gt(0) && i.dueDate.toISOString().slice(0, 10) < today))
  )
    return "Overdue";
  if (billed.every((i) => i.status === "paid" || outstanding(i).lte(0))) return "Paid";
  if (billed.some((i) => dec(i.amountPaid.toString()).gt(0))) return "Partly paid";
  return "Invoiced";
}

/**
 * The badge for one deal, or null when this person should not see it:
 * the Owner and Finance always; the opportunity's own owner when the setting is on.
 */
export async function paymentBadgeForDeal(
  actor: Actor,
  dealId: string,
  now: Date = new Date(),
): Promise<PaymentBadge | null> {
  const user = await requireHuman(actor, { action: "deal.payment_badge", entityType: "Deal", entityId: dealId });
  const deal = await prisma.deal.findUnique({
    where: { id: dealId },
    select: { opportunity: { select: { ownerId: true } } },
  });
  if (!deal) return null;
  const finance = user.access.finance !== "none";
  if (!user.isOwner && !finance) {
    if (deal.opportunity.ownerId !== user.userId) return null;
    const setting = await getSetting(prisma, "finance.salesPaymentBadge");
    if (!setting.enabled) return null;
  }
  const invoices = await prisma.invoice.findMany({
    where: { dealId },
    select: { status: true, dueDate: true, total: true, amountPaid: true, creditApplied: true },
  });
  return badgeFor(invoices, now);
}
