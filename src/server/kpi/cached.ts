/**
 * Company-wide KPI values for dashboards, cache-first (E-51).
 *
 * A KPI is the same number for every reader allowed to see it, so one cached value serves all of
 * them — callers still check the reader's access before showing it. Every committed change
 * invalidates the cache (the audit logger raises the "data" tag); the 30 s TTL only covers values
 * that move with the clock. A back-dated `now` (tests, historical reports) is computed directly,
 * and so are review packs, goal refreshes, snapshots and drill-downs, which must be exact.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { KEY, POLICY } from "@/server/cache/keys";
import { cached } from "@/server/cache/memory";
import { ensureCacheSync } from "@/server/cache/signals";
import { getKpi } from "@/server/kpi/definitions";
import type { Period } from "@/lib/periods";

/** `now` within this of the real clock counts as "now". */
const LIVE_WINDOW_MS = 5_000;

export async function kpiValue(key: string, period: Period, now: Date = new Date()): Promise<Prisma.Decimal | null> {
  const k = getKpi(key);
  if (Math.abs(now.getTime() - Date.now()) > LIVE_WINDOW_MS) return k.compute(prisma, period, now);
  ensureCacheSync();
  return cached(KEY.kpi(key, period.key), POLICY.kpi, () => k.compute(prisma, period, new Date()));
}
