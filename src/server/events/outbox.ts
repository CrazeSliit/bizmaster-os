/**
 * Domain events — outbox pattern (BUILD_PROMPT 3.3). Events are inserted in
 * the same transaction as the state change, then delivered by the worker
 * (src/server/events/dispatcher.ts). Replayable: events are never deleted.
 */
import { Prisma } from "@prisma/client";
import type { Db } from "@/server/db";
import { sanitize } from "@/server/audit/logger";
import type { Actor } from "@/server/policies/actor";
import { signalOutbox } from "@/server/cache/signals";

/** Every event type in the system. New modules extend this union. */
export type DomainEventType =
  | "approval.requested"
  | "approval.approved"
  | "approval.rejected"
  | "approval.withdrawn"
  | "approval.reminder_due"
  | "approval.escalated"
  | "approval.rerouted"
  | "user.created"
  | "user.role_changed"
  | "user.deactivated"
  | "user.reactivated"
  | "user.two_factor_reset"
  | "security.concurrent_login"
  | "security.account_locked"
  | "access_matrix.changed"
  | "settings.changed"
  | "sales_team.saved"
  | "partner.saved"
  | "partner.order_changed"
  | "partner.ledger_changed"
  | "partner.payout_changed"
  | "staff_payment.created"
  | "staff_payment.approved"
  | "staff_payment.rejected"
  | "staff_payment.paid"
  | "task.created"
  | "renewal.created"
  | "renewal.stage_reached"
  | "renewal.paid"
  | "renewal.cancelled"
  | "renewal.lapsed"
  | "lead.created"
  | "opportunity.stage_changed"
  | "opportunity.lost"
  | "deal.won"
  | "deal.cancelled"
  | "proposal.sent"
  | "proposal.decided"
  | "invoice.created"
  | "invoice.approved"
  | "invoice.issue_planned"
  | "invoice.sent"
  | "invoice.overdue"
  | "payment.recorded"
  | "payment.bounced"
  | "project.stage_changed"
  | "milestone.accepted"
  | "ticket.breached"
  | "health_check.completed"
  | "employee.exit_set"
  | "payroll.approved"
  | "month.closed"
  | "goal.created"
  | "goal.updated"
  | "decision.recorded"
  | "decision.decided";

export interface EmitInput {
  type: DomainEventType;
  entityType: string;
  entityId: string;
  actor: Actor | null;
  payload?: Record<string, unknown>;
}

export async function emitEvent(db: Db, input: EmitInput): Promise<string> {
  const event = await db.domainEvent.create({
    data: {
      type: input.type,
      entityType: input.entityType,
      entityId: input.entityId,
      actorId: input.actor?.kind === "user" ? input.actor.userId : null,
      payload: (sanitize(input.payload ?? {}) ?? {}) as Prisma.InputJsonValue,
    },
    select: { id: true },
  });
  // Wakes the dispatcher the moment the transaction commits; its slow poll is only a backstop (E-51).
  await signalOutbox(db);
  return event.id;
}
