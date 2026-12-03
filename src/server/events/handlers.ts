/**
 * Event handlers — what happens after a domain event is committed. In M1 these
 * turn events into notifications. The automation rule engine (M6) subscribes
 * through the same registry; handlers may only create notifications, tasks,
 * reminders and drafts — never approve, pay or change salary (P-4).
 */
import type { DomainEvent } from "@prisma/client";
import type { Tx } from "@/server/db";
import { notify } from "@/server/services/notifications";
import { applySubjectDecision } from "@/server/events/subject-decisions";
import { refreshGoals } from "@/server/services/goals";
import { onboardDeal } from "@/server/services/ops/onboarding";
import { forRule } from "@/server/automation/engine";
import { reconcileFromEvent } from "@/server/services/partners";
import { commissionsForPayment } from "@/server/services/finance/auto-commission";
import { startOffboarding } from "@/server/services/hr/offboarding";

/** MGT-S6: KPI-linked goals move as soon as the number behind them moves. */
const refreshGoalsFor =
  (metricKeys: string[]): EventHandler =>
  async (tx) => {
    await refreshGoals(new Date(), { metricKeys }, tx);
  };

export type EventHandler = (tx: Tx, event: DomainEvent) => Promise<void>;

function str(payload: unknown, key: string): string | null {
  if (payload && typeof payload === "object" && key in payload) {
    const v = (payload as Record<string, unknown>)[key];
    return typeof v === "string" ? v : null;
  }
  return null;
}

const approvalLink = (id: string) => `/approvals?focus=${id}`;

async function ownersAndAdmins(tx: Tx): Promise<string[]> {
  const users = await tx.user.findMany({
    where: { status: "active", roles: { some: { role: { isAdmin: true } } } },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

export const HANDLERS: Record<string, EventHandler[]> = {
  "approval.requested": [
    async (tx, e) => {
      const ownerId = str(e.payload, "ownerId");
      if (!ownerId) return;
      const delegated = str(e.payload, "delegatedFromId");
      await notify(tx, {
        userId: ownerId,
        type: "approval.requested",
        title: "Approval waiting for you",
        body: `${str(e.payload, "title") ?? "A request"}${delegated ? " (delegated to you)" : ""} needs your decision.`,
        link: approvalLink(e.entityId),
        eventId: e.id,
      });
    },
  ],
  "approval.approved": [
    // The approved record moves on (expense payable, vendor usable, price applied …).
    (tx, e) => applySubjectDecision(tx, e, true),
    async (tx, e) => {
      const requester = str(e.payload, "requestedById");
      if (!requester) return;
      await notify(tx, {
        userId: requester,
        type: "approval.decided",
        title: "Approved",
        body: `${str(e.payload, "title") ?? "Your request"} was approved.`,
        link: approvalLink(e.entityId),
        eventId: e.id,
      });
    },
  ],
  "approval.rejected": [
    (tx, e) => applySubjectDecision(tx, e, false),
    async (tx, e) => {
      const requester = str(e.payload, "requestedById");
      if (!requester) return;
      await notify(tx, {
        userId: requester,
        type: "approval.decided",
        title: "Rejected",
        body: `${str(e.payload, "title") ?? "Your request"} was rejected. Open it to see why.`,
        link: approvalLink(e.entityId),
        eventId: e.id,
        priority: "high",
      });
    },
  ],
  "approval.reminder_due": [
    async (tx, e) => {
      const ownerId = str(e.payload, "ownerId");
      if (!ownerId) return;
      await notify(tx, {
        userId: ownerId,
        type: "approval.reminder",
        title: "Reminder: approval waiting",
        body: `${str(e.payload, "title") ?? "A request"} has waited more than 2 working days.`,
        link: approvalLink(e.entityId),
        eventId: e.id,
        priority: "high",
      });
    },
  ],
  "approval.escalated": [
    async (tx, e) => {
      const ownerId = str(e.payload, "ownerId");
      if (!ownerId) return;
      await notify(tx, {
        userId: ownerId,
        type: "approval.escalated",
        title: "Escalated: approval overdue",
        body: `${str(e.payload, "title") ?? "A request"} has waited more than 5 working days and is escalated to you.`,
        link: approvalLink(e.entityId),
        eventId: e.id,
        priority: "urgent",
      });
    },
  ],
  "approval.rerouted": [
    async (tx, e) => {
      const ownerId = str(e.payload, "ownerId");
      if (!ownerId) return;
      await notify(tx, {
        userId: ownerId,
        type: "approval.escalated",
        title: "Approval re-routed to you",
        body: `${str(e.payload, "title") ?? "A request"} was re-routed to you because its approver is away.`,
        link: approvalLink(e.entityId),
        eventId: e.id,
      });
    },
  ],
  "user.role_changed": [
    async (tx, e) => {
      await notify(tx, {
        userId: e.entityId,
        type: "account.role_changed",
        title: "Your access changed",
        body: "An Owner changed your roles. What you can open has been updated.",
        link: "/account",
        eventId: e.id,
      });
    },
  ],
  "security.concurrent_login": [
    async (tx, e) => {
      const recipients = new Set([e.entityId, ...(await ownersAndAdmins(tx))]);
      for (const userId of recipients) {
        await notify(tx, {
          userId,
          type: "security.alert",
          title: "Sign-in from two networks",
          body:
            userId === e.entityId
              ? "Your account signed in from a new network while another session was active. If this was not you, sign out everywhere and tell an admin."
              : `${str(e.payload, "email") ?? "A user"} signed in from two networks at the same time.`,
          link: userId === e.entityId ? "/account" : "/admin/users",
          eventId: e.id,
          priority: "high",
        });
      }
    },
  ],
  "security.account_locked": [
    async (tx, e) => {
      for (const userId of await ownersAndAdmins(tx)) {
        await notify(tx, {
          userId,
          type: "security.alert",
          title: "Account locked",
          body: `${str(e.payload, "email") ?? "An account"} was locked for 15 minutes after 5 failed sign-in attempts.`,
          link: "/admin/users",
          eventId: e.id,
          priority: "high",
        });
      }
    },
  ],
  "user.two_factor_reset": [
    async (tx, e) => {
      await notify(tx, {
        userId: e.entityId,
        type: "security.alert",
        title: "Two-factor authentication reset",
        body: "An admin reset your 2FA. Set it up again the next time you sign in.",
        eventId: e.id,
        priority: "high",
      });
    },
  ],
  // AUT-12 / HR-S6: the exit date starts the offboarding checklist.
  "employee.exit_set": [forRule("AUT-12", (tx, e) => startOffboarding(tx, e))],
  // Page 21 (E-69): partner commission follows the client's cash, up and down.
  // AUT-17 (E-81): the advance and the full payment put the sale's commission up for approval.
  "payment.recorded": [
    refreshGoalsFor(["finance.revenue_collected"]),
    (tx, e) => reconcileFromEvent(tx, e),
    forRule("AUT-17", (tx, e) => commissionsForPayment(tx, e)),
  ],
  "payment.bounced": [(tx, e) => reconcileFromEvent(tx, e)],
  "deal.cancelled": [(tx, e) => reconcileFromEvent(tx, e)],
  "invoice.approved": [refreshGoalsFor(["finance.revenue", "finance.net_position"])],
  // OPS-01: onboard first (client, project, invoice drafts, renewals), then move the goals that depend on it.
  "deal.won": [
    forRule("AUT-4", (tx, e) => onboardDeal(tx, e)),
    refreshGoalsFor(["sales.closed_revenue", "customers.new", "customers.active"]),
  ],
};
