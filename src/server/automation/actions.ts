/**
 * The automation action whitelist (Section 7.8, P-4, AUT-E6) — code level, not
 * configurable. Automations may remind, create tasks and records, update
 * statuses, notify and escalate. They may never pay, approve, change a salary,
 * accept a contract, grant a discount exception or refund: those stay human.
 */

export const ALLOWED_ACTIONS = [
  "assign_owner",
  "create_task",
  "create_reminder",
  "notify",
  "escalate",
  "update_status",
  "create_draft",
  "generate_record",
  "schedule_review",
] as const;
export type AutomationAction = (typeof ALLOWED_ACTIONS)[number];

export const ACTION_LABELS: Record<AutomationAction, string> = {
  assign_owner: "Assign an owner",
  create_task: "Create a task",
  create_reminder: "Send a reminder",
  notify: "Notify",
  escalate: "Escalate",
  update_status: "Update a status",
  create_draft: "Create a draft (invoice, email, record) for a person to approve",
  generate_record: "Generate a recurring record",
  schedule_review: "Schedule a review",
};

/**
 * Functions no automation may call. AUT-E6: a unit test scans every rule's
 * implementation for these names; `assertWhitelisted` refuses any rule that
 * declares an action outside the whitelist.
 */
export const FORBIDDEN_CALLS = [
  "recordPayment",
  "markExpensePaid",
  "markRenewalPaid",
  "markRefundPaid",
  "decideApproval",
  "approveInvoice",
  "changeSalary",
  "acceptContract",
  "applyDiscountException",
  "issueRefund",
  "applyCredit",
] as const;
/** Any `approve…(` call is forbidden too. */
export const FORBIDDEN_PATTERNS: RegExp[] = [
  /\bapprove[A-Z]\w*\s*\(/,
  ...FORBIDDEN_CALLS.map((n) => new RegExp(`\\b${n}\\s*\\(`)),
];

export class ForbiddenAutomationActionError extends Error {
  constructor(rule: string, action: string) {
    super(`Automation ${rule} may not "${action}" — only people do that (P-4).`);
  }
}

export function assertWhitelisted(rule: string, actions: readonly string[]): void {
  for (const a of actions)
    if (!(ALLOWED_ACTIONS as readonly string[]).includes(a)) throw new ForbiddenAutomationActionError(rule, a);
}
