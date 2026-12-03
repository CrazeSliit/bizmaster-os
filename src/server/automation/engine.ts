/**
 * Automation engine (Section 7.8, AUT-E1..E5).
 *
 *  • every scheduled job and automation event handler belongs to a system rule;
 *    the rule (and the global switch) decides whether it runs — Owner only (AUT-E5)
 *  • each run is logged per rule, and per record for event rules (AUT-E3);
 *    an event is handled once per rule — the run log's (rule, event) key is unique (AUT-E1)
 *  • failed events retry with backoff and park as dead letters, visible here and replayable (AUT-E1)
 *  • a dry run shows what a rule would do now, read-only (AUT-E2)
 *  • thresholds are edited here; the jobs read them (rule config or the matching setting)
 */
import type { DomainEvent, Prisma } from "@prisma/client";
import { prisma, type Db, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireOwner } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { replayEvent } from "@/server/events/dispatcher";
import type { EventHandler } from "@/server/events/handlers";
import { getSetting, readSetting, updateSetting, type SettingKey } from "@/server/services/settings";
import { ACTION_LABELS } from "@/server/automation/actions";
import { RULES, RULE_BY_KEY, RULE_FOR_JOB, type Threshold } from "@/server/automation/registry";

export async function isAutomationOn(db: Db): Promise<boolean> {
  return (await getSetting(db, "automation.global")).enabled;
}

export async function isRuleEnabled(db: Db, key: string): Promise<boolean> {
  if (!(await isAutomationOn(db))) return false;
  const rule = await db.automationRule.findUnique({ where: { key }, select: { enabled: true } });
  return rule?.enabled ?? true;
}

/** Numbers > 0 in a job's result mean something happened — the only runs worth logging for frequent jobs. */
function didSomething(result: unknown): boolean {
  if (typeof result === "number") return result > 0;
  if (result && typeof result === "object")
    return Object.values(result as Record<string, unknown>).some((v) =>
      typeof v === "number" ? v > 0 : didSomething(v),
    );
  return false;
}

async function logRun(
  db: Db,
  key: string,
  dedupeKey: string,
  status: "success" | "skipped" | "failed",
  actionsTaken: unknown,
  entity?: { type: string; id: string },
  error?: string,
) {
  const rule = await db.automationRule.findUnique({ where: { key }, select: { id: true } });
  if (!rule) return;
  await db.automationRun.upsert({
    where: { ruleId_dedupeKey: { ruleId: rule.id, dedupeKey } },
    create: {
      ruleId: rule.id,
      dedupeKey,
      status,
      actionsTaken: (actionsTaken ?? []) as Prisma.InputJsonValue,
      entityType: entity?.type,
      entityId: entity?.id,
      error: error?.slice(0, 1000),
    },
    update: { status, actionsTaken: (actionsTaken ?? []) as Prisma.InputJsonValue, error: error?.slice(0, 1000) },
  });
  await db.automationRule.update({ where: { id: rule.id }, data: { lastRunAt: new Date() } });
}

/** The worker runs every scheduled job through this: a job that belongs to a disabled rule does nothing. */
export async function runJob(
  job: { name: string; run: (now: Date) => Promise<unknown> },
  now: Date = new Date(),
): Promise<unknown> {
  const rule = RULE_FOR_JOB.get(job.name);
  if (rule && !(await isRuleEnabled(prisma, rule))) return { skipped: `rule ${rule} is off` };
  const dedupeKey = `${job.name}:${now.toISOString().slice(0, 16)}`;
  try {
    const result = await job.run(now);
    if (rule && didSomething(result)) await logRun(prisma, rule, dedupeKey, "success", result);
    else if (rule) await prisma.automationRule.updateMany({ where: { key: rule }, data: { lastRunAt: now } });
    return result;
  } catch (e) {
    if (rule) await logRun(prisma, rule, dedupeKey, "failed", null, undefined, (e as Error).message);
    throw e;
  }
}

/** Wrap an event handler that acts for a rule: skipped while the rule is off, handled once per event, logged per record. */
export function forRule(key: string, handler: EventHandler): EventHandler {
  return async (tx: Tx, e: DomainEvent) => {
    const rule = await tx.automationRule.findUnique({ where: { key }, select: { id: true } });
    if (!(await isRuleEnabled(tx, key))) {
      if (rule)
        await tx.automationRun.upsert({
          where: { ruleId_dedupeKey: { ruleId: rule.id, dedupeKey: e.id } },
          create: {
            ruleId: rule.id,
            dedupeKey: e.id,
            status: "skipped",
            entityType: e.entityType,
            entityId: e.entityId,
            actionsTaken: [],
          },
          update: {},
        });
      return;
    }
    if (
      rule &&
      (await tx.automationRun.findUnique({ where: { ruleId_dedupeKey: { ruleId: rule.id, dedupeKey: e.id } } }))
        ?.status === "success"
    )
      return;
    await handler(tx, e);
    await logRun(tx, key, e.id, "success", RULE_BY_KEY.get(key)?.actions.map((a) => ACTION_LABELS[a]) ?? [], {
      type: e.entityType,
      id: e.entityId,
    });
  };
}

// ─── Admin screen ────────────────────────────────────────────────────────────

const CTX = { entityType: "AutomationRule" };

async function thresholdValue(t: Threshold, config: Record<string, unknown>): Promise<number> {
  if (t.source === "rule") {
    const v = Number(config[t.key]);
    return Number.isFinite(v) && v > 0 ? v : t.fallback;
  }
  const s = (await readSetting(prisma, t.setting)).value as Record<string, unknown>;
  return Number(s[t.field]);
}

export async function listRules(actor: Actor) {
  await requireHuman(actor, { ...CTX, action: "automation.list" });
  await requireArea(actor, "admin", "limited", { ...CTX, action: "automation.list" });
  const [rows, global, counts, failed] = await Promise.all([
    prisma.automationRule.findMany({ orderBy: { createdAt: "asc" } }),
    getSetting(prisma, "automation.global"),
    prisma.automationRun.groupBy({
      by: ["ruleId", "status"],
      where: { createdAt: { gte: new Date(Date.now() - 30 * 86400_000) } },
      _count: { _all: true },
    }),
    prisma.automationRun.findMany({
      where: { status: "failed" },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: { rule: { select: { key: true } } },
    }),
  ]);
  const rules = await Promise.all(
    rows
      .sort((a, b) => Number(a.key.split("-")[1]) - Number(b.key.split("-")[1]))
      .map(async (r) => {
        const def = RULE_BY_KEY.get(r.key);
        const cfg = (r.config ?? {}) as Record<string, unknown>;
        return {
          ...r,
          actions: def?.actions.map((a) => ACTION_LABELS[a]) ?? [],
          jobs: def?.jobs ?? [],
          events: def?.events ?? [],
          thresholds: def
            ? await Promise.all(def.thresholds.map(async (t) => ({ ...t, value: await thresholdValue(t, cfg) })))
            : [],
          runs30: Object.fromEntries(
            counts.filter((c) => c.ruleId === r.id).map((c) => [c.status, c._count._all]),
          ) as Record<string, number>,
        };
      }),
  );
  return { global: global.enabled, rules, failed };
}

export async function setRuleEnabled(actor: Actor, key: string, enabled: boolean) {
  await requireOwner(actor, { ...CTX, action: "automation.toggle", entityId: key });
  const rule = await prisma.automationRule.findUnique({ where: { key } });
  if (!rule) throw new NotFoundError("Rule not found.");
  return prisma.$transaction(async (tx) => {
    const r = await tx.automationRule.update({ where: { key }, data: { enabled, version: { increment: 1 } } });
    await writeAudit(tx, {
      actor,
      action: enabled ? "automation.enable" : "automation.disable",
      entityType: "AutomationRule",
      entityId: key,
      before: { enabled: rule.enabled },
      after: { enabled },
    });
    return r;
  });
}

/** AUT-E5 — the global kill switch. */
export async function setAutomationOn(actor: Actor, enabled: boolean) {
  await requireOwner(actor, { ...CTX, action: "automation.global" });
  const current = await readSetting(prisma, "automation.global");
  return updateSetting(actor, "automation.global", { enabled }, current.version);
}

export async function updateThreshold(actor: Actor, key: string, thresholdKey: string, raw: string) {
  await requireOwner(actor, { ...CTX, action: "automation.threshold", entityId: key });
  const def = RULE_BY_KEY.get(key);
  const t = def?.thresholds.find((x) => x.key === thresholdKey);
  if (!def || !t) throw new NotFoundError("Threshold not found.");
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 365)
    throw new ValidationError("Enter a positive number (up to 365).", { value: "Invalid" });
  if (t.source === "rule") {
    const rule = await prisma.automationRule.findUniqueOrThrow({ where: { key } });
    const config = { ...((rule.config ?? {}) as Record<string, unknown>), [t.key]: value };
    return prisma.$transaction(async (tx) => {
      await tx.automationRule.update({
        where: { key },
        data: { config: config as Prisma.InputJsonValue, version: { increment: 1 } },
      });
      await writeAudit(tx, {
        actor,
        action: "automation.threshold",
        entityType: "AutomationRule",
        entityId: key,
        before: rule.config,
        after: config,
      });
    });
  }
  const current = await readSetting(prisma, t.setting as SettingKey);
  await updateSetting(
    actor,
    t.setting as SettingKey,
    { ...(current.value as Record<string, unknown>), [t.field]: value } as never,
    current.version,
  );
}

/** AUT-E2 — what the rule would do right now, read-only. */
export async function previewRule(actor: Actor, key: string, now: Date = new Date()) {
  await requireHuman(actor, { ...CTX, action: "automation.preview", entityId: key });
  await requireArea(actor, "admin", "limited", { ...CTX, action: "automation.preview", entityId: key });
  const def = RULE_BY_KEY.get(key);
  if (!def) throw new NotFoundError("Rule not found.");
  const enabled = await isRuleEnabled(prisma, key);
  const preview = await def.preview(now);
  return { ...preview, enabled, actions: def.actions.map((a) => ACTION_LABELS[a]) };
}

export async function listRuns(actor: Actor, key?: string) {
  await requireArea(actor, "admin", "limited", { ...CTX, action: "automation.runs" });
  return prisma.automationRun.findMany({
    where: key ? { rule: { key } } : {},
    include: { rule: { select: { key: true, name: true } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
}

/** AUT-E3 — the automation history of one record. */
export async function automationHistory(actor: Actor, entityType: string, entityId: string) {
  await requireHuman(actor, { ...CTX, action: "automation.history", entityId });
  return prisma.automationRun.findMany({
    where: { entityType, entityId },
    include: { rule: { select: { key: true, name: true } } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

export async function deadLetters(actor: Actor) {
  await requireArea(actor, "admin", "limited", { ...CTX, action: "automation.dead_letters" });
  return prisma.domainEvent.findMany({
    where: { deadAt: { not: null } },
    orderBy: { deadAt: "desc" },
    take: 50,
    select: { id: true, type: true, entityType: true, entityId: true, attempts: true, lastError: true, deadAt: true },
  });
}

export async function replayDeadLetter(actor: Actor, eventId: string) {
  await requireArea(actor, "admin", "full", { ...CTX, action: "automation.replay", entityId: eventId });
  const e = await prisma.domainEvent.findUnique({ where: { id: eventId } });
  if (!e?.deadAt) throw new ValidationError("This event is not parked.");
  await replayEvent(eventId);
  await writeAudit(prisma, {
    actor,
    action: "automation.replay",
    entityType: "DomainEvent",
    entityId: eventId,
    meta: { type: e.type },
  });
}

export { RULES };
