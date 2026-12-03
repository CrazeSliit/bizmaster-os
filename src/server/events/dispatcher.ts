/**
 * Outbox dispatcher (3.3). Claims unprocessed events with
 * `FOR UPDATE SKIP LOCKED` so several workers can run safely, runs every
 * handler for an event inside one savepoint, and retries with exponential
 * back-off. After MAX_ATTEMPTS an event is parked (`deadAt`) for replay.
 */
import type { DomainEvent } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { HANDLERS, type EventHandler } from "@/server/events/handlers";
import { logger } from "@/server/logger";

export const MAX_ATTEMPTS = 8;

/**
 * One event's handlers can make dozens of writes (Mark won: client, checklist, folders, project, milestones, invoices,
 * notifications). At ~0.3 s a statement to a distant database (measured 0.28 s from Colombo to Neon us-east-1) that
 * passes the shared 20 s limit (E-55) and the whole step was rolled back unseen, so events get two minutes (E-85).
 */
export const EVENT_TX = { maxWait: 15_000, timeout: 120_000 } as const;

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
      return handle(tx, event, handlers, now);
    }, EVENT_TX);
    if (outcome === "empty") break;
    report[outcome]++;
  }
  return report;
}

/** Every handler of one claimed event inside a savepoint; a failure is kept for the retry. */
async function handle(
  tx: Tx,
  event: DomainEvent,
  handlers: Record<string, EventHandler[]>,
  now: Date,
): Promise<"processed" | "failed" | "dead"> {
  await tx.$executeRaw`SAVEPOINT handlers`;
  try {
    for (const handler of handlers[event.type] ?? []) await handler(tx, event);
    await tx.domainEvent.update({ where: { id: event.id }, data: { processedAt: now, lastError: null } });
    return "processed";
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
    return dead ? "dead" : "failed";
  }
}

/**
 * E-85: handle the events one request just raised for one record, in that request, so what follows (Mark won →
 * client, project and invoices; a payment → commission and partner ledger) shows at once even when no worker is
 * running. The same handlers and rules as the worker; an event another process holds is left to it, and a failure
 * is kept for the worker's retry. Never throws: the user's own action has already succeeded.
 */
export async function dispatchFor(
  entityType: string,
  entityId: string,
  types: string[],
  opts: { handlers?: Record<string, EventHandler[]>; now?: Date } = {},
): Promise<{ processed: number; error: string | null }> {
  let processed = 0;
  let error: string | null = null;
  try {
    const events = await prisma.domainEvent.findMany({
      where: { entityType, entityId, type: { in: types }, processedAt: null, deadAt: null },
      orderBy: { seq: "asc" },
      select: { id: true },
    });
    for (const { id } of events) {
      const outcome = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<DomainEvent[]>`
          SELECT * FROM "DomainEvent" WHERE "id" = ${id} AND "processedAt" IS NULL AND "deadAt" IS NULL FOR UPDATE SKIP LOCKED`;
        return rows[0] ? handle(tx, rows[0], opts.handlers ?? HANDLERS, opts.now ?? new Date()) : ("skipped" as const);
      }, EVENT_TX);
      if (outcome === "processed") processed++;
      else if (outcome === "failed" || outcome === "dead")
        error =
          (await prisma.domainEvent.findUnique({ where: { id }, select: { lastError: true } }))?.lastError ??
          "the step failed";
    }
  } catch (err) {
    // The transaction itself gave out (time limit, lost connection): nothing was kept, so say why here.
    error =
      (err as Error).message
        .split("\n")
        .find((l) => l.trim())
        ?.slice(0, 300) ?? "the database did not answer in time";
    logger.warn({ err, entityType, entityId }, "inline dispatch failed — the worker will retry");
  }
  return { processed, error };
}

/** Re-queue a parked event (admin replay). */
export async function replayEvent(id: string, now: Date = new Date()): Promise<void> {
  await prisma.domainEvent.update({
    where: { id },
    data: { deadAt: null, attempts: 0, lastError: null, availableAt: now },
  });
}
