/**
 * Outbox dispatcher (3.3). Claims unprocessed events with
 * `FOR UPDATE SKIP LOCKED` so several workers can run safely, runs every
 * handler for an event inside one savepoint, and retries with exponential
 * back-off. After MAX_ATTEMPTS an event is parked (`deadAt`) for replay.
 */
import type { DomainEvent } from "@prisma/client";
import { prisma } from "@/server/db";
import { HANDLERS, type EventHandler } from "@/server/events/handlers";

export const MAX_ATTEMPTS = 8;

export interface DispatchReport {
  processed: number;
  failed: number;
  dead: number;
}

/** 2 s, 4 s, 8 s … capped at 15 minutes. */
export function backoffMs(attempts: number): number {
  return Math.min(2 ** attempts * 1000, 15 * 60_000);
}

export async function dispatchPendingEvents(
  opts: { batch?: number; now?: Date; handlers?: Record<string, EventHandler[]> } = {},
): Promise<DispatchReport> {
  const handlers = opts.handlers ?? HANDLERS;
  const report: DispatchReport = { processed: 0, failed: 0, dead: 0 };
  // Compare against the database clock (the one that stamped availableAt) unless a test injects one.
  const injected = opts.now ?? null;

  for (let i = 0; i < (opts.batch ?? 100); i++) {
    const now = opts.now ?? new Date();
    const outcome = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<DomainEvent[]>`
        SELECT * FROM "DomainEvent"
        WHERE "processedAt" IS NULL AND "deadAt" IS NULL
          AND "availableAt" <= COALESCE(${injected}::timestamp, clock_timestamp() AT TIME ZONE 'UTC')
        ORDER BY "seq" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED`;
      const event = rows[0];
      if (!event) return "empty" as const;
      await tx.$executeRaw`SAVEPOINT handlers`;
      try {
        for (const handler of handlers[event.type] ?? []) await handler(tx, event);
        await tx.domainEvent.update({ where: { id: event.id }, data: { processedAt: now, lastError: null } });
        return "processed" as const;
      } catch (e) {
        // Undo the handlers' partial writes; keep the event row lock.
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT handlers`;
        const attempts = event.attempts + 1;
        const dead = attempts >= MAX_ATTEMPTS;
        await tx.domainEvent.update({
          where: { id: event.id },
          data: {
            attempts,
            lastError: (e as Error).message.slice(0, 1000),
            availableAt: new Date(now.getTime() + backoffMs(attempts)),
            deadAt: dead ? now : null,
          },
        });
        return dead ? ("dead" as const) : ("failed" as const);
      }
    });
    if (outcome === "empty") break;
    report[outcome]++;
  }
  return report;
}

/** Re-queue a parked event (admin replay). */
export async function replayEvent(id: string, now: Date = new Date()): Promise<void> {
  await prisma.domainEvent.update({
    where: { id },
    data: { deadAt: null, attempts: 0, lastError: null, availableAt: now },
  });
}
