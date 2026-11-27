/**
 * Job schedule (Section 3.1: pg-boss, cron in Asia/Colombo). Each job is a
 * plain async function in a service, so it is unit/integration tested
 * without the scheduler.
 */
import { prisma } from "@/server/db";
import { runApprovalEscalations } from "@/server/services/approvals";
import { deliverPendingEmails, sendDailyDigests } from "@/server/services/notifications";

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
    name: "maintenance-auth-cleanup",
    cron: "30 3 * * *",
    description: "11.4 — remove sessions expired > 30 days and login attempts > 90 days.",
    run: (now) => cleanupAuthRecords(now),
  },
];
