/**
 * Monthly close (FIN-11, FIN-S10, FIN-S11).
 *
 * The system checks the first three items itself; the Owner confirms the fourth:
 *  1. every expense dated in the month has its receipt
 *  2. bank lines and payments of the month are reconciled (cheques realised)
 *  3. every overdue invoice is being chased (its reminder schedule ran, no collection task left > 7 days overdue)
 *  4. the P&L and cash flow were reviewed with the Owner
 * A closed month is locked: records dated in it cannot change until an Owner
 * reopens it with a reason (audited). Exports (FIN-14) follow the close.
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireOwner } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { dateOnly, periodFromKey } from "@/lib/periods";

const ENTITY = "MonthClose";

export interface CloseCheck {
  key: "receipts" | "reconciled" | "chased" | "reviewed";
  label: string;
  ok: boolean;
  detail: string;
  blockers: { label: string; href: string }[];
}

export async function closeChecks(
  period: string,
  now: Date = new Date(),
): Promise<{ checks: CloseCheck[]; ended: boolean }> {
  const p = periodFromKey(period);
  if (p.kind !== "month") throw new ValidationError("Use YYYY-MM.");
  const range = { gte: dateOnly(p.fromKey), lt: dateOnly(p.toKey) };

  const missingReceipts = await prisma.expense.findMany({
    where: {
      deletedAt: null,
      date: range,
      status: { in: ["pending_approval", "approved", "paid"] },
      receiptFileId: null,
    },
    select: { id: true, number: true, payeeName: true },
  });

  const [unmatchedLines, unreconciled, openCheques] = await Promise.all([
    prisma.bankTransaction.findMany({
      where: { date: range, status: "unmatched" },
      select: { id: true, description: true, amount: true },
    }),
    prisma.payment.findMany({
      where: { receivedOn: range, status: { not: "bounced" }, method: { not: "cash" }, reconciledAt: null },
      select: { id: true, number: true },
    }),
    prisma.payment.findMany({
      where: { receivedOn: range, method: "cheque", status: "recorded" },
      select: { id: true, number: true, reference: true },
    }),
  ]);

  const endOfMonth = p.to < now ? p.to : now;
  const overdue = await prisma.invoice.findMany({
    where: { status: { in: ["sent", "partly_paid", "overdue"] }, dueDate: { lt: dateOnly(p.toKey) } },
    select: { id: true, number: true, lastReminderStep: true },
  });
  const staleTasks = await prisma.task.findMany({
    where: {
      relatedEntityType: "Invoice",
      relatedEntityId: { in: overdue.map((i) => i.id) },
      status: { in: ["open", "in_progress"] },
      dueAt: { lt: new Date(endOfMonth.getTime() - 7 * 86400_000) },
    },
    select: { relatedEntityId: true },
  });
  const stale = new Set(staleTasks.map((t) => t.relatedEntityId));
  const notChased = overdue.filter((i) => i.lastReminderStep === null || stale.has(i.id));

  const row = await prisma.monthClose.findUnique({ where: { period } });
  const checks: CloseCheck[] = [
    {
      key: "receipts",
      label: "All receipts attached",
      ok: missingReceipts.length === 0,
      detail: missingReceipts.length
        ? `${missingReceipts.length} expense${missingReceipts.length === 1 ? "" : "s"} without a receipt`
        : "Every expense has its receipt",
      blockers: missingReceipts.map((e) => ({
        label: `${e.number} — ${e.payeeName}`,
        href: `/finance/expenses?focus=${e.id}`,
      })),
    },
    {
      key: "reconciled",
      label: "Bank and payments reconciled",
      ok: unmatchedLines.length === 0 && unreconciled.length === 0 && openCheques.length === 0,
      detail:
        [
          unmatchedLines.length &&
            `${unmatchedLines.length} unmatched bank line${unmatchedLines.length === 1 ? "" : "s"}`,
          unreconciled.length &&
            `${unreconciled.length} payment${unreconciled.length === 1 ? "" : "s"} not on a bank statement`,
          openCheques.length && `${openCheques.length} cheque${openCheques.length === 1 ? "" : "s"} not realised`,
        ]
          .filter(Boolean)
          .join(" · ") || "Bank lines, payments and cheques all match",
      blockers: [
        ...unmatchedLines.map((l) => ({
          label: `Bank line: ${l.description} (${l.amount.toFixed(2)})`,
          href: "/finance/payments?tab=bank",
        })),
        ...unreconciled.map((x) => ({
          label: `Payment ${x.number} not reconciled`,
          href: `/finance/payments?focus=${x.id}`,
        })),
        ...openCheques.map((c) => ({
          label: `Cheque ${c.reference ?? c.number} not realised`,
          href: `/finance/payments?focus=${c.id}`,
        })),
      ],
    },
    {
      key: "chased",
      label: "Outstanding invoices chased",
      ok: notChased.length === 0,
      detail: notChased.length
        ? `${notChased.length} overdue invoice${notChased.length === 1 ? "" : "s"} not chased`
        : overdue.length
          ? `${overdue.length} overdue, all being chased`
          : "No overdue invoices",
      blockers: notChased.map((i) => ({
        label: `${i.number} — reminder task open more than 7 days`,
        href: `/finance/invoices/${i.id}`,
      })),
    },
    {
      key: "reviewed",
      label: "P&L and cash flow reviewed with the Owner",
      // Reopening clears the confirmation, so a re-close needs a fresh review.
      ok: !!row?.reviewedWithOwnerAt,
      detail: row?.reviewedWithOwnerAt
        ? `Confirmed ${row.reviewedWithOwnerAt.toISOString().slice(0, 10)}`
        : "Waiting for the Owner's confirmation",
      blockers: [],
    },
  ];
  return { checks, ended: p.to <= now };
}

export async function getMonthClose(actor: Actor, period: string, now: Date = new Date()) {
  await requireHuman(actor, { action: "month_close.view", entityType: ENTITY, entityId: period });
  await requireArea(actor, "finance", "full", { action: "month_close.view", entityType: ENTITY, entityId: period });
  const [row, result, history] = await Promise.all([
    prisma.monthClose.findUnique({ where: { period } }),
    closeChecks(period, now),
    prisma.monthClose.findMany({ orderBy: { period: "desc" }, take: 12 }),
  ]);
  return { row, ...result, history };
}

/** Item 4: the Owner confirms the P&L and cash flow were reviewed. */
export async function confirmReview(actor: Actor, period: string, now: Date = new Date()) {
  const user = await requireOwner(actor, { action: "month_close.review", entityType: ENTITY, entityId: period });
  periodFromKey(period);
  return prisma.$transaction(async (tx) => {
    const row = await tx.monthClose.upsert({
      where: { period },
      create: { period, reviewedWithOwnerAt: now, reviewedById: user.userId },
      update: { reviewedWithOwnerAt: now, reviewedById: user.userId },
    });
    await writeAudit(tx, {
      actor,
      action: "month_close.review",
      entityType: ENTITY,
      entityId: period,
      after: { reviewedAt: now },
    });
    return row;
  });
}

/** FIN-S10: blocked until every check passes; the month must have ended. */
export async function closeMonth(actor: Actor, period: string, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "month_close.close", entityType: ENTITY, entityId: period });
  await requireArea(actor, "finance", "full", { action: "month_close.close", entityType: ENTITY, entityId: period });
  if (!user.isOwner && !user.roleKeys.includes("finance"))
    throw new ForbiddenError("Only Finance or an Owner can close a month.");
  const { checks, ended } = await closeChecks(period, now);
  if (!ended) throw new ValidationError(`${period} hasn't ended yet.`);
  const failing = checks.filter((c) => !c.ok);
  if (failing.length) {
    await writeAudit(prisma, {
      actor,
      action: "month_close.close",
      entityType: ENTITY,
      entityId: period,
      outcome: "denied",
      meta: { failing: failing.map((c) => c.key) },
    });
    throw new ValidationError(
      `Can't close ${period}: ${failing.map((c) => `${c.label.toLowerCase()} (${c.detail})`).join("; ")}.`,
    );
  }
  return prisma.$transaction(async (tx) => {
    const row = await tx.monthClose.update({
      where: { period },
      data: {
        status: "closed",
        closedAt: now,
        closedById: user.userId,
        checks: Object.fromEntries(checks.map((c) => [c.key, { ok: c.ok, detail: c.detail }])),
      },
    });
    await writeAudit(tx, {
      actor,
      action: "month_close.close",
      entityType: ENTITY,
      entityId: period,
      after: { status: "closed" },
    });
    await emitEvent(tx, { type: "month.closed", entityType: ENTITY, entityId: row.id, actor, payload: { period } });
    return row;
  });
}

/** FIN-S11: only an Owner reopens, with a reason; the review must be confirmed again before re-closing. */
export async function reopenMonth(actor: Actor, period: string, reason: string, now: Date = new Date()) {
  const user = await requireOwner(actor, { action: "month_close.reopen", entityType: ENTITY, entityId: period });
  if (reason.trim().length < 10)
    throw new ValidationError("Give the reason for reopening (at least 10 characters).", { reason: "Required" });
  const row = await prisma.monthClose.findUnique({ where: { period } });
  if (row?.status !== "closed") throw new ValidationError(`${period} is not closed.`);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.monthClose.update({
      where: { period },
      data: {
        status: "reopened",
        reopenedAt: now,
        reopenedById: user.userId,
        reopenReason: reason.trim(),
        reviewedWithOwnerAt: null,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "month_close.reopen",
      entityType: ENTITY,
      entityId: period,
      before: { status: "closed" },
      after: { status: "reopened" },
      meta: { reason: reason.trim() },
    });
    return updated;
  });
}
