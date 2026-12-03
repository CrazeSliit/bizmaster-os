/**
 * Background worker (3.1, 3.3): `pnpm worker` (or the `worker` Docker service).
 *
 *  • outbox dispatcher — woken by the change bus when events commit; a slow poll is the backstop
 *                        (SKIP LOCKED, safe to run several workers) (E-51)
 *  • scheduled jobs   — pg-boss cron in Asia/Colombo (src/jobs/schedule.ts), woken by pg-boss's
 *                        own LISTEN/NOTIFY; relaxed polling when that is unavailable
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
import { changeBus, pgConnectionString } from "@/server/cache/bus";
import { ensureCacheSync } from "@/server/cache/signals";

/** Backstop polls: events are normally dispatched the moment they commit (bus wake-up). */
const OUTBOX_IDLE_MS = 30_000;
const OUTBOX_IDLE_NO_BUS_MS = 5_000;
/** Cron jobs tolerate a minute's delay; pg-boss NOTIFY wakes them at once when it can LISTEN. */
const JOB_POLL_S = 60;
const JOB_POLL_WITH_NOTIFY_S = 300;

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const boss = new PgBoss({ connectionString: pgConnectionString(url), schema: "pgboss", useListenNotify: true });
  boss.on("warning", (w) => logger.warn({ warning: w }, "pg-boss warning"));
  boss.on("error", (err) => logger.error({ err }, "pg-boss error"));
  await boss.start();

  for (const job of JOBS) {
    await boss.createQueue(job.name, { notify: true });
    await boss.schedule(job.name, job.cron, null, { tz: TIME_ZONE });
    await boss.work(
      job.name,
      { pollingIntervalSeconds: JOB_POLL_S, notifyPollingIntervalSeconds: JOB_POLL_WITH_NOTIFY_S },
      async () => {
        const started = Date.now();
        // Jobs that belong to an automation rule run only while it (and the global switch) is on (AUT-E5).
        const result = await runJob(job, new Date());
        logger.info({ job: job.name, ms: Date.now() - started, result }, "job done");
      },
    );
  }
  logger.info({ jobs: JOBS.map((j) => j.name) }, "worker started");

  // Settings and calendar changes made in the app reach this process's cache (E-51).
  ensureCacheSync();
  const bus = changeBus();
  let stopping = false;
  let wake: (() => void) | null = null;
  let pending = true;
  bus.subscribe((e) => {
    if (e.t !== "outbox" && e.t !== "resync") return;
    pending = true;
    wake?.();
  });
  const poll = async () => {
    while (!stopping) {
      pending = false;
      try {
        const report = await dispatchPendingEvents({ batch: 200 });
        if (report.processed || report.failed || report.dead) logger.info({ report }, "outbox dispatched");
        // A full batch means there may be more.
        if (report.processed + report.failed + report.dead >= 200) pending = true;
      } catch (err) {
        logger.error({ err }, "outbox dispatch failed");
      }
      if (pending || stopping) continue;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, bus.isUp() ? OUTBOX_IDLE_MS : OUTBOX_IDLE_NO_BUS_MS);
        wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      wake = null;
    }
  };
  const polling = poll();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "worker stopping");
    stopping = true;
    wake?.();
    await polling;
    await bus.close();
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
