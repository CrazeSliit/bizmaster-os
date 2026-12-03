/** Editable thresholds stored on the system rule (AutomationRule.config), read by the jobs that implement it. */
import type { Db } from "@/server/db";

export async function getRuleConfig(db: Db, key: string): Promise<Record<string, number | string | boolean>> {
  const rule = await db.automationRule.findUnique({ where: { key }, select: { config: true } });
  const cfg = rule?.config;
  return cfg && typeof cfg === "object" && !Array.isArray(cfg)
    ? (cfg as Record<string, number | string | boolean>)
    : {};
}

export async function ruleNumber(db: Db, key: string, field: string, fallback: number): Promise<number> {
  const v = Number((await getRuleConfig(db, key))[field]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
