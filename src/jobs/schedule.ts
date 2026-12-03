/**
 * Job schedule (Section 3.1: pg-boss, cron in Asia/Colombo). Each job is a
 * plain async function in a service, so it is unit/integration tested
 * without the scheduler.
 */
import { prisma } from "@/server/db";
import { runApprovalEscalations } from "@/server/services/approvals";
import { deliverPendingEmails, sendDailyDigests } from "@/server/services/notifications";
import { runQuarterlyAudit, runRenewalReminders } from "@/server/services/renewals";
import { deliverDueReminders, escalateOverdueTasks } from "@/server/services/tasks";
import { runRecurringExpenses } from "@/server/services/finance/expenses";
import { runClientRenewalBilling, runInvoiceReminders } from "@/server/services/finance/invoices";
import { runLeadSpeedChecks } from "@/server/services/crm/pipeline";
import { runProposalJobs } from "@/server/services/crm/proposals";
import { refreshGoals } from "@/server/services/goals";
import { runDecisionReviews } from "@/server/services/decisions";
import { snapshotKpis } from "@/server/kpi/snapshots";
import { runMilestoneJobs } from "@/server/services/ops/projects";
import { runHealthCheckReminders } from "@/server/services/ops/clients";
import { runSlaChecks } from "@/server/services/ops/support";
import { runExitAccessRevocation } from "@/server/services/hr/offboarding";
import { runNamingScan, runSopReviews } from "@/server/services/documents";
import { runMonthlyPack, runQuarterlyPack, runWeeklyPack } from "@/server/services/reviews";
import { runRiskReviews } from "@/server/services/adoption";
import { runMeetingPrompts, runMonthEnd, runQuarterStart, runRestoreTestReminder } from "@/server/automation/cadence";

export interface JobDef {
  name: string;
  /** Cron, evaluated in Asia/Colombo. */
  cron: string;
  description: string;
  run: (now: Date) => Promise<unknown>;
}

/** Housekeeping: drop long-expired sessions and old login attempts (the audit log keeps the history). */
export async function cleanupAuthRecords(now: Date): Promise<{ sessions: number; attempts: number }> {
  const sessions = await prisma.session.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - 30 * 86400_000) } },
  });
  const attempts = await prisma.loginAttempt.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 90 * 86400_000) } },
  });
  return { sessions: sessions.count, attempts: attempts.count };
}

export const JOBS: JobDef[] = [
  {
    name: "approvals-escalate",
    cron: "5 * * * *",
    description: "5.6 — remind approvers after 2 working days, escalate to an Owner after 5, re-route when away.",
    run: (now) => runApprovalEscalations(now),
  },
  {
    name: "notifications-digest",
    // Every 15 minutes in the morning; the service sends once per user per day at the configured time.
    cron: "*/15 6-10 * * *",
    description: "5.7 — daily digest at 07:30 (configurable), working days only.",
    run: (now) => sendDailyDigests(now),
  },
  {
    name: "notifications-email",
    cron: "* * * * *",
    description: "5.7 — deliver due email notifications (quiet hours respected).",
    run: (now) => deliverPendingEmails(now),
  },
  {
    name: "renewals-remind",
    cron: "0 7 * * *",
    description: "REN-01/02 — 90/60/30/7-day stage tasks, due-date escalation, lapse flag (AUT-7).",
    run: (now) => runRenewalReminders(now),
  },
  {
    name: "renewals-quarterly-audit",
    cron: "15 7 * * *",
    description: "REN-04 — open the subscription audit on the first working day of each quarter (AUT-13).",
    run: (now) => runQuarterlyAudit(now),
  },
  {
    name: "tasks-escalate",
    cron: "0 2 * * *",
    description: "MGT-S3 — escalate tasks overdue more than 7 days (AUT-9).",
    run: (now) => escalateOverdueTasks(now),
  },
  {
    name: "reminders-deliver",
    cron: "* * * * *",
    description: "MGT-02 — deliver due reminders as notifications.",
    run: (now) => deliverDueReminders(now),
  },
  {
    name: "finance-recurring-expenses",
    cron: "30 6 * * *",
    description: "FIN-S9 — generate recurring expenses ahead of their due date (AUT-6).",
    run: (now) => runRecurringExpenses(now),
  },
  {
    name: "finance-invoice-reminders",
    cron: "0 8 * * *",
    description: "FIN-04/S2 — overdue status, reminders at −3/0/+7/+14/+30 days as collection tasks, +30 to the Owner.",
    run: (now) => runInvoiceReminders(now),
  },
  {
    name: "renewals-client-billing",
    cron: "30 7 * * *",
    description:
      "REN-06/S11 — client invoice draft 60 days before a client-billable renewal; escalate if unpaid at 7 days.",
    run: (now) => runClientRenewalBilling(now),
  },
  {
    name: "crm-lead-speed",
    cron: "*/15 * * * *",
    description: "CRM-07 — remind at the 1-working-day first-contact deadline, escalate 4 working hours later (AUT-2).",
    run: (now) => runLeadSpeedChecks(now),
  },
  {
    name: "crm-proposals",
    cron: "10 * * * *",
    description: "CRM-S5 — proposal follow-up after 3 working days, escalate after 2 more (AUT-3).",
    run: (now) => runProposalJobs(now, { followUps: true, expiry: false }),
  },
  {
    name: "crm-proposals-expiry",
    cron: "20 0 * * *",
    description: "CRM-S6 — a sent proposal past its validity date expires, with a renew-or-close task (AUT-15).",
    run: (now) => runProposalJobs(now, { followUps: false, expiry: true }),
  },
  {
    name: "crm-meetings",
    cron: "*/30 * * * *",
    description:
      "AUT-2 — prompt the organiser to log a meeting's outcome an hour after it ends; remind after 1 working day.",
    run: (now) => runMeetingPrompts(now),
  },
  {
    name: "automation-quarter-start",
    cron: "20 7 * * *",
    description: "AUT-13 — first working day of a quarter: access review, Drive clean-up, management review prep.",
    run: (now) => runQuarterStart(now),
  },
  {
    name: "automation-month-end",
    cron: "25 7 * * *",
    description: "AUT-14 — after a month ends: close it (Finance) and review its pack (Owner).",
    run: (now) => runMonthEnd(now),
  },
  {
    name: "automation-restore-test",
    cron: "35 7 * * 1",
    description: "AUT-16 — every 6 months: a task to the admins to test a backup restore.",
    run: (now) => runRestoreTestReminder(now),
  },
  {
    name: "ops-milestones",
    cron: "15 8 * * *",
    description: "OPS-S8 — late milestone → reminder to the PM; +3 working days → escalate to the Owner.",
    run: (now) => runMilestoneJobs(now),
  },
  {
    name: "ops-health-checks",
    cron: "45 7 * * *",
    description: "OPS-06 — task to the account manager when a client health check is due.",
    run: (now) => runHealthCheckReminders(now),
  },
  {
    name: "ops-support-sla",
    cron: "*/15 * * * *",
    description: "OPS-S10 — SLA breach → PM task; still breached one more SLA period → Owner.",
    run: (now) => runSlaChecks(now),
  },
  {
    name: "hr-exit-access",
    cron: "*/30 * * * *",
    description:
      "HR-S6 — at the end of the exit day the leaver's app account is deactivated and every session revoked.",
    run: (now) => runExitAccessRevocation(now),
  },
  {
    name: "docs-naming-scan",
    cron: "30 1 * * *",
    description:
      "DOC-02 — nightly: flag file names that break YYYY-MM-DD_Client_DocType_v1.0 and tell the folder owner.",
    run: (now) => runNamingScan(now),
  },
  {
    name: "docs-sop-reviews",
    cron: "10 7 * * *",
    description: "DOC-S4 — an SOP past its yearly review date gives its owner a review task.",
    run: (now) => runSopReviews(now),
  },
  {
    name: "reviews-weekly",
    cron: "0 8 * * 1",
    description: "7.9 — Monday 08:00: the weekly review pack (pipeline, projects, collections, renewals, priorities).",
    run: (now) => runWeeklyPack(now),
  },
  {
    name: "reviews-monthly",
    cron: "50 7 * * *",
    description: "7.9 / DSH-S4 — the final monthly pack once last month is closed.",
    run: (now) => runMonthlyPack(now),
  },
  {
    name: "reviews-quarterly",
    cron: "40 7 * * *",
    description: "7.9 — first working day of a quarter: last quarter's pack and the goal reset prompt.",
    run: (now) => runQuarterlyPack(now),
  },
  {
    name: "adoption-risk-reviews",
    cron: "55 7 * * *",
    description: "ADP-05 — a risk past its review date gives its owner a review task.",
    run: (now) => runRiskReviews(now),
  },
  {
    name: "kpi-snapshot",
    cron: "45 23 * * *",
    description: "Section 10 — store every KPI (month-to-date, daily and weekly) into KpiSnapshot.",
    run: (now) => snapshotKpis(now),
  },
  {
    name: "goals-refresh",
    cron: "20 0 * * *",
    description: "MGT-03/S6 — update KPI-linked goal actuals; close goals whose period ended (achieved / missed).",
    run: (now) => refreshGoals(now),
  },
  {
    name: "decisions-review",
    cron: "5 7 * * *",
    description: "MGT-S7 — review task for the owner when a decision passes its review date.",
    run: (now) => runDecisionReviews(now),
  },
  {
    name: "maintenance-auth-cleanup",
    cron: "30 3 * * *",
    description: "11.4 — remove sessions expired > 30 days and login attempts > 90 days.",
    run: (now) => cleanupAuthRecords(now),
  },
];
