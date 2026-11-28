import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { changeBus } from "@/server/cache/bus";
import { cacheStats } from "@/server/cache/memory";

export const dynamic = "force-dynamic";

/** Events older than this without being processed mean the worker is down or stuck. */
const OUTBOX_STALE_MS = 5 * 60_000;

/**
 * Health probe (Section 3.1 observability): database reachability and the
 * outbox backlog (worker liveness). No business data in the response.
 */
export async function GET() {
  const started = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    const oldest = await prisma.domainEvent.findFirst({
      where: { processedAt: null, deadAt: null },
      orderBy: { seq: "asc" },
      select: { occurredAt: true },
    });
    const dead = await prisma.domainEvent.count({ where: { deadAt: { not: null } } });
    const workerOk = !oldest || Date.now() - oldest.occurredAt.getTime() < OUTBOX_STALE_MS;
    return NextResponse.json({
      status: workerOk && dead === 0 ? "ok" : "degraded",
      service: "bizmaster-os",
      version: process.env.npm_package_version ?? "0.1.0",
      time: new Date().toISOString(),
      checks: {
        database: { status: "ok", latencyMs: Date.now() - started },
        worker: { status: workerOk ? "ok" : "stale", oldestPendingEventAt: oldest?.occurredAt ?? null },
        outbox: { status: dead === 0 ? "ok" : "attention", deadEvents: dead },
        // "up" = cross-process invalidation and pushed notifications; otherwise TTL / slow-poll fallback (E-51).
        cache: { bus: changeBus().state, ...cacheStats() },
      },
    });
  } catch {
    return NextResponse.json(
      {
        status: "down",
        service: "bizmaster-os",
        time: new Date().toISOString(),
        checks: { database: { status: "down" } },
      },
      { status: 503 },
    );
  }
}
