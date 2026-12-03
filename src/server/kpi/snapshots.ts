/**
 * KPI snapshots (Section 10): a nightly job stores every KPI into KpiSnapshot —
 * flow KPIs month-to-date (period "YYYY-MM"), stock KPIs per day ("YYYY-MM-DD")
 * and per ISO week ("YYYY-Www", for 12-week trends such as overdue tasks).
 * "Today" tiles use live queries instead (readKpi).
 */
import type { Prisma } from "@prisma/client";
import { prisma, type Db } from "@/server/db";
import { hasArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { ForbiddenError } from "@/server/errors";
import { KPIS, getKpi, type KpiDef } from "@/server/kpi/definitions";
import { periodContaining, shiftPeriod, type Period } from "@/lib/periods";
import { kpiValue } from "@/server/kpi/cached";

async function upsert(db: Db, key: string, period: string, value: Prisma.Decimal, now: Date) {
  await db.kpiSnapshot.upsert({
    where: { key_period: { key, period } },
    create: { key, period, value, computedAt: now },
    update: { value, computedAt: now },
  });
}

export async function snapshotKpis(now: Date = new Date(), db: Db = prisma): Promise<{ stored: number }> {
  const month = periodContaining("month", now);
  const day = periodContaining("day", now);
  const week = periodContaining("week", now);
  let stored = 0;
  for (const k of KPIS) {
    const value = await k.compute(db, k.kind === "flow" ? month : day, now);
    if (value === null) continue;
    if (k.kind === "flow") {
      await upsert(db, k.key, month.key, value, now);
      stored++;
    } else {
      await upsert(db, k.key, day.key, value, now);
      await upsert(db, k.key, week.key, value, now);
      stored += 2;
    }
  }
  return { stored };
}

/** Live value of one KPI for a period — through the same policy layer as lists (Section 10). */
export async function readKpi(actor: Actor, key: string, period: Period, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "kpi.read", entityType: "Kpi", entityId: key });
  const k = getKpi(key);
  if (!hasArea(user, k.area, "limited")) throw new ForbiddenError();
  return { kpi: k, value: await kpiValue(key, period, now) };
}

/** KPIs this person may see, computed for one period (dashboards). */
export async function readKpis(
  actor: Actor,
  keys: string[],
  period: Period,
  now: Date = new Date(),
): Promise<{ kpi: KpiDef; value: Prisma.Decimal | null }[]> {
  const user = await requireHuman(actor, { action: "kpi.read", entityType: "Kpi" });
  // Access first, then every visible KPI at once (each is its own small set of queries).
  const visible = keys.map(getKpi).filter((k) => hasArea(user, k.area, "limited"));
  return Promise.all(visible.map(async (k) => ({ kpi: k, value: await kpiValue(k.key, period, now) })));
}

/** The last `weeks` weekly snapshots of a stock KPI, oldest first (missing weeks are null). */
export async function weeklyTrend(
  key: string,
  weeks: number,
  now: Date = new Date(),
): Promise<{ period: string; value: number | null }[]> {
  const periods: Period[] = [];
  let p = periodContaining("week", now);
  for (let i = 0; i < weeks; i++) {
    periods.unshift(p);
    p = shiftPeriod(p, -1);
  }
  const rows = await prisma.kpiSnapshot.findMany({ where: { key, period: { in: periods.map((x) => x.key) } } });
  const byPeriod = new Map(rows.map((r) => [r.period, Number(r.value)]));
  return periods.map((x) => ({ period: x.key, value: byPeriod.get(x.key) ?? null }));
}
