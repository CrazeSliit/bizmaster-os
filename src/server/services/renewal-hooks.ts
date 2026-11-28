/**
 * Cross-module hook for REN-07: a paid renewal becomes a linked Expense in
 * Finance (category from the renewal kind, receipt attached). Kept in its own
 * module so Renewals does not import Finance directly (P-1: each record has
 * one home; the expense lives in Finance and links back to the renewal).
 */
import type { RenewalEvent, RenewalItem } from "@prisma/client";
import type { Tx } from "@/server/db";
import type { UserActor } from "@/server/policies/actor";
import { createExpenseFromRenewal } from "@/server/services/finance/expenses";

/** Returns the id of the linked expense. */
export async function onRenewalPaid(
  tx: Tx,
  user: UserActor,
  item: RenewalItem,
  event: RenewalEvent,
  now: Date,
): Promise<string | null> {
  return createExpenseFromRenewal(tx, user, item, event, now);
}
