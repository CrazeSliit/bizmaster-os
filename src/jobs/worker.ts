/**
 * Background worker (3.1, 3.3): `pnpm worker` (or the `worker` Docker service).
 *
 *  • outbox dispatcher — polls DomainEvent every 2 s (SKIP LOCKED, safe to run several workers)
 *  • scheduled jobs   — pg-boss cron in Asia/Colombo (src/jobs/schedule.ts)
 *
 * The worker runs as the system actor: it can create notifications, reminders
 * and drafts, never approve, pay or change salary (P-4).
 */
import { PgBoss } from "pg-boss";
import { prisma } from "@/server/db";
import { logger } from "@/server/logger";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { TIME_ZONE } from "@/config/brand";
import { JOBS } from "@/jobs/schedule";
import { runJob } from "@/server/automation/engine";

const OUTBOX_POLL_MS = 2_000;

/** pg-boss uses `pg`, which does not understand Prisma's `?schema=` parameter. */
function pgConnectionString(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("schema");
  return u.toString();
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const boss = new PgBoss({ connectionString: pgConnectionString(url), schema: "pgboss" });
  boss.on("error", (err) => logger.error({ err }, "pg-boss error"));
  await boss.start();

  for (const job of JOBS) {
    await boss.createQueue(job.name);
    await boss.schedule(job.name, job.cron, null, { tz: TIME_ZONE });
    await boss.work(job.name, async () => {
      const started = Date.now();
      // Jobs that belong to an automation rule run only while it (and the global switch) is on (AUT-E5).
      const result = await runJob(job, new Date());
      logger.info({ job: job.name, ms: Date.now() - started, result }, "job done");
    });
  }
  logger.info({ jobs: JOBS.map((j) => j.name) }, "worker started");

  let stopping = false;
  let polling: Promise<void> = Promise.resolve();
  const poll = async () => {
    while (!stopping) {
      try {
        const report = await dispatchPendingEvents({ batch: 200 });
        if (report.processed || report.failed || report.dead) logger.info({ report }, "outbox dispatched");
      } catch (err) {
        logger.error({ err }, "outbox dispatch failed");
      }
      await new Promise((r) => setTimeout(r, OUTBOX_POLL_MS));
    }
  };
  polling = poll();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "worker stopping");
    stopping = true;
    await polling;
    await boss.stop({ graceful: true, timeout: 20_000 });
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.fatal({ err }, "worker crashed");
  process.exit(1);
});
