/**
 * Notification types and their default channels (5.7). Users can override
 * per type in Account → Notifications. Security alerts cannot be turned off.
 */
export interface NotificationTypeDef {
  label: string;
  description: string;
  emailByDefault: boolean;
  /** Mandatory types are always delivered in-app (and by email if on). */
  mandatory: boolean;
}

export const NOTIFICATION_TYPES = {
  "approval.requested": {
    label: "Approval waiting for you",
    description: "Someone needs your decision on an approval request.",
    emailByDefault: true,
    mandatory: false,
  },
  "approval.decided": {
    label: "Your approval request was decided",
    description: "An approval you requested was approved or rejected.",
    emailByDefault: false,
    mandatory: false,
  },
  "approval.reminder": {
    label: "Approval reminder",
    description: "An approval assigned to you has waited more than the reminder period.",
    emailByDefault: true,
    mandatory: false,
  },
  "approval.escalated": {
    label: "Approval escalated",
    description: "An approval was escalated or re-routed to you.",
    emailByDefault: true,
    mandatory: false,
  },
  "account.role_changed": {
    label: "Your access changed",
    description: "Your roles were changed by an Owner.",
    emailByDefault: true,
    mandatory: true,
  },
  "security.alert": {
    label: "Security alert",
    description: "Locked accounts, sign-ins from two networks at once, 2FA resets.",
    emailByDefault: true,
    mandatory: true,
  },
  "task.assigned": {
    label: "Task assigned to you",
    description: "Someone gave you a task, or the system created a follow-up for you.",
    emailByDefault: false,
    mandatory: false,
  },
  "task.escalated": {
    label: "Overdue task escalated",
    description: "A task you are responsible for, or manage, is overdue more than 7 days.",
    emailByDefault: true,
    mandatory: false,
  },
  reminder: {
    label: "Reminders",
    description: "Reminders you or the system set for a specific time.",
    emailByDefault: false,
    mandatory: false,
  },
  "renewal.alert": {
    label: "Renewal due or lapsed",
    description: "A renewal reached its due date unpaid, or lapsed (REN-S2).",
    emailByDefault: true,
    mandatory: false,
  },
  "digest.daily": {
    label: "Daily digest (07:30)",
    description: "Your approvals waiting and unread notifications, every working morning.",
    emailByDefault: true,
    mandatory: false,
  },
} as const satisfies Record<string, NotificationTypeDef>;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export function isNotificationType(value: string): value is NotificationType {
  return value in NOTIFICATION_TYPES;
}
