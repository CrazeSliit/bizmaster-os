/**
 * When a human approves or rejects a request (5.6), the subject record moves
 * on. Each module registers what "approved" means for its records here. The
 * decision itself is always human (P-4); this only applies its consequence.
 */
import type { DomainEvent } from "@prisma/client";
import type { Tx } from "@/server/db";
import { applyExpenseDecision } from "@/server/services/finance/expenses";
import { applyApprovedPrice } from "@/server/services/renewals";
import { applyVendorDecision } from "@/server/services/vendors";
import { applyDiscountDecision } from "@/server/services/crm/proposals";
import { applyInvoiceDecision } from "@/server/services/finance/invoices";
import { applyRefundDecision } from "@/server/services/finance/payments";
import { applyCompensationDecision } from "@/server/services/hr/compensation";
import { applyPayrollDecision } from "@/server/services/hr/payroll";
import { applyOfferDecision } from "@/server/services/hr/talent";
import { applyAssetWriteOff } from "@/server/services/assets";
import { applyToolDecision } from "@/server/services/adoption";

type SubjectHandler = (tx: Tx, subjectId: string, approved: boolean, approvalId: string, now: Date) => Promise<void>;

const SUBJECTS: Record<string, SubjectHandler> = {
  Expense: (tx, id, approved, _a, now) => applyExpenseDecision(tx, id, approved, now),
  Vendor: (tx, id, approved) => applyVendorDecision(tx, id, approved),
  RenewalItem: async (tx, id, approved, approvalId) => {
    if (approved) await applyApprovedPrice(tx, id, approvalId);
  },
  Proposal: (tx, id, approved) => applyDiscountDecision(tx, id, approved),
  Invoice: (tx, id, approved, approvalId, now) => applyInvoiceDecision(tx, id, approved, approvalId, now),
  Refund: (tx, id, approved) => applyRefundDecision(tx, id, approved),
  Compensation: (tx, id, approved, _a, now) => applyCompensationDecision(tx, id, approved, now),
  PayrollRun: (tx, id, approved, _a, now) => applyPayrollDecision(tx, id, approved, now),
  Candidate: (tx, id, approved) => applyOfferDecision(tx, id, approved),
  Asset: (tx, id, approved, approvalId) => applyAssetWriteOff(tx, id, approved, approvalId),
  ToolInventory: (tx, id, approved) => applyToolDecision(tx, id, approved),
};

/** Register a module's handler (used by modules that would otherwise import each other). */
export function registerSubject(subjectType: string, handler: SubjectHandler) {
  SUBJECTS[subjectType] = handler;
}

export async function applySubjectDecision(tx: Tx, e: DomainEvent, approved: boolean) {
  const p = (e.payload ?? {}) as Record<string, unknown>;
  const subjectType = typeof p.subjectType === "string" ? p.subjectType : null;
  const subjectId = typeof p.subjectId === "string" ? p.subjectId : null;
  if (!subjectType || !subjectId) return;
  const handler = SUBJECTS[subjectType];
  if (handler) await handler(tx, subjectId, approved, e.entityId, e.occurredAt);
}
