/**
 * Salary (HR-08, HR-S4, HR-S8): effective-dated, encrypted at rest, history kept.
 * A change only applies once the Owner approves it — never automated (P-4); a
 * payroll run uses the latest *approved* compensation and warns about pending ones.
 */
import type { Compensation } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { decryptField, encryptField } from "@/server/security/crypto";
import { requestApproval } from "@/server/services/approvals";
import { canSeeSalary } from "@/server/services/hr/employees";
import { dec } from "@/lib/money";
import { dateOnly } from "@/lib/periods";

const ENTITY = "Compensation";
const AMOUNT = /^\d+(\.\d{1,2})?$/;

export interface Pay {
  basic: string;
  allowance: string;
}

export function readPay(c: Pick<Compensation, "basicEncrypted" | "allowanceEncrypted">): Pay {
  return { basic: decryptField(c.basicEncrypted), allowance: decryptField(c.allowanceEncrypted) };
}

export async function proposeSalary(
  actor: Actor,
  employeeId: string,
  input: { basic: string; allowance: string; effectiveFrom: string; reason: string },
  now: Date = new Date(),
) {
  const ctx = { action: "salary.propose", entityType: ENTITY, entityId: employeeId, sensitivity: "hr" as const };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  if (!AMOUNT.test(input.basic) || dec(input.basic).lte(0))
    throw new ValidationError("Enter the monthly basic salary.", { basic: "Required" });
  if (!AMOUNT.test(input.allowance || "0"))
    throw new ValidationError("Enter the allowance (0 if none).", { allowance: "Invalid" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError("Pick the effective date.", { effectiveFrom: "Required" });
  if (input.reason.trim().length < 5)
    throw new ValidationError("Give the reason (at least 5 characters).", { reason: "Required" });
  const e = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!e) throw new NotFoundError("Employee not found.");
  const c = await prisma.$transaction(async (tx) => {
    const row = await tx.compensation.create({
      data: {
        employeeId,
        basicEncrypted: encryptField(input.basic),
        allowanceEncrypted: encryptField(input.allowance || "0"),
        effectiveFrom: dateOnly(input.effectiveFrom),
        reason: input.reason.trim(),
        createdById: user.userId,
      },
    });
    // Amounts never go into the audit log in clear.
    await writeAudit(tx, {
      actor,
      action: "salary.propose",
      entityType: ENTITY,
      entityId: row.id,
      sensitivity: "hr",
      meta: { employeeId, effectiveFrom: input.effectiveFrom },
    });
    return row;
  });
  // Salary changes → Owner only (5.6, OWNER_ONLY_TYPES); the amount travels encrypted-at-rest in the approval too.
  const approval = await requestApproval(
    actor,
    {
      type: "salary_change",
      subjectType: ENTITY,
      subjectId: c.id,
      title: `Salary change: ${e.fullName} from ${input.effectiveFrom}`,
      reason: input.reason.trim(),
      amount: dec(input.basic)
        .plus(input.allowance || "0")
        .toFixed(2),
      currency: "LKR",
      fxRate: "1",
    },
    now,
  );
  return prisma.compensation.update({ where: { id: c.id }, data: { approvalRequestId: approval.id } });
}

export async function applyCompensationDecision(tx: Tx, compensationId: string, approved: boolean, now: Date) {
  const c = await tx.compensation.findUnique({ where: { id: compensationId } });
  if (!c || c.status !== "pending_approval") return;
  await tx.compensation.update({
    where: { id: compensationId },
    data: { status: approved ? "approved" : "rejected", approvedAt: approved ? now : null },
  });
  await writeAudit(tx, {
    actor: null,
    action: approved ? "salary.approved" : "salary.rejected",
    entityType: ENTITY,
    entityId: compensationId,
    sensitivity: "hr",
  });
}

/** The approved compensation in force on a date. */
export async function currentCompensation(db: Tx | typeof prisma, employeeId: string, asOf: Date) {
  return db.compensation.findFirst({
    where: { employeeId, status: "approved", effectiveFrom: { lte: asOf } },
    orderBy: [{ effectiveFrom: "desc" }, { approvedAt: "desc" }],
  });
}

/** HR-S8: field-level — refused for anyone but the Owner, HR and Finance, and the refusal is audited. */
export async function salaryHistory(actor: Actor, employeeId: string) {
  const ctx = { action: "salary.view", entityType: ENTITY, entityId: employeeId, sensitivity: "hr" as const };
  const user = await requireHuman(actor, ctx);
  if (!canSeeSalary(user)) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied" });
    throw new ForbiddenError("Salary is visible to HR, Finance and the Owner only.");
  }
  const rows = await prisma.compensation.findMany({
    where: { employeeId },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
  });
  await writeAudit(prisma, { ...ctx, actor, meta: { rows: rows.length } });
  return rows.map((r) => ({
    id: r.id,
    effectiveFrom: r.effectiveFrom,
    status: r.status,
    reason: r.reason,
    approvedAt: r.approvedAt,
    ...readPay(r),
  }));
}
