/**
 * Goals (MGT-03, MGT-S6): monthly, quarterly and annual goals. A goal linked to
 * a KPI keeps its `actual` up to date from the KPI (nightly, and whenever a
 * payment or won deal moves the number); manual goals are updated by hand.
 * Progress is judged against the share of the period already elapsed.
 */
import { z } from "zod";
import type { Goal, Prisma } from "@prisma/client";
import { prisma, type Db } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { GOAL_METRICS, KPI_BY_KEY, getKpi, type KpiUnit } from "@/server/kpi/definitions";
import { dec } from "@/lib/money";
import { addDaysToKey, toDateKey } from "@/lib/workdays";
import { TIME_ZONE } from "@/config/brand";
import { dateOnly, elapsedShare, periodFromKey, type Period, type PeriodKind } from "@/lib/periods";

const ENTITY = "Goal";
const PERIOD_KINDS = ["month", "quarter", "year"] as const;

export const goalInput = z
  .object({
    title: z.string().trim().min(3, "Name the goal").max(200),
    period: z.enum(PERIOD_KINDS),
    /** 2026-11 · 2026-Q4 · 2026 */
    periodKey: z.string().trim(),
    metricKey: z.string().trim().optional(),
    target: z.string().regex(/^\d+(\.\d{1,2})?$/, "Enter the target as a number"),
    unit: z.enum(["lkr", "count", "pct"]).default("lkr"),
    ownerId: z.string().min(1, "Choose an owner"),
    parentGoalId: z.string().optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .superRefine((v, ctx) => {
    let p: Period | null = null;
    try {
      p = periodFromKey(v.periodKey);
    } catch {
      /* reported below */
    }
    if (!p || p.kind !== v.period)
      ctx.addIssue({
        code: "custom",
        path: ["periodKey"],
        message: `Use ${v.period === "month" ? "YYYY-MM" : v.period === "quarter" ? "YYYY-Qn" : "YYYY"}`,
      });
    if (v.metricKey && !GOAL_METRICS.some((k) => k.key === v.metricKey))
      ctx.addIssue({ code: "custom", path: ["metricKey"], message: "Not a goal metric" });
    if (dec(v.target).lte(0))
      ctx.addIssue({ code: "custom", path: ["target"], message: "The target must be above zero" });
  });
export type GoalInput = z.input<typeof goalInput>;

function parse(raw: GoalInput) {
  const p = goalInput.safeParse(raw);
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
    throw new ValidationError(p.error.issues[0]?.message ?? "Invalid goal", fieldErrors);
  }
  return p.data;
}

/** The stored goal's period. periodEnd is the last day (inclusive). */
export function goalPeriod(g: Pick<Goal, "periodStart" | "period">): Period {
  const start = g.periodStart.toISOString().slice(0, 10);
  const key =
    g.period === "month"
      ? start.slice(0, 7)
      : g.period === "quarter"
        ? `${start.slice(0, 4)}-Q${Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1}`
        : start.slice(0, 4);
  return periodFromKey(key);
}

function unitFor(metricKey: string | undefined, unit: KpiUnit | "lkr" | "count" | "pct"): string {
  if (!metricKey) return unit;
  const k = getKpi(metricKey);
  return k.unit === "days" ? "count" : k.unit;
}

async function assertParent(db: Db, parentGoalId: string | undefined, period: PeriodKind) {
  if (!parentGoalId) return;
  const parent = await db.goal.findUnique({ where: { id: parentGoalId } });
  if (!parent) throw new ValidationError("Parent goal not found.", { parentGoalId: "Not found" });
  const rank = { month: 0, quarter: 1, year: 2 } as const;
  if (rank[parent.period as keyof typeof rank] <= rank[period as keyof typeof rank]) {
    throw new ValidationError("A parent goal must cover a longer period (e.g. a quarterly goal under an annual one).", {
      parentGoalId: "Longer period needed",
    });
  }
}

export async function createGoal(actor: Actor, raw: GoalInput, now: Date = new Date()) {
  const ctx = { action: "goal.create", entityType: ENTITY };
  await requireHuman(actor, ctx);
  await requireArea(actor, "mgmt", "full", ctx);
  const input = parse(raw);
  const p = periodFromKey(input.periodKey);
  await assertParent(prisma, input.parentGoalId, input.period);
  const goal = await prisma.$transaction(async (tx) => {
    const g = await tx.goal.create({
      data: {
        title: input.title,
        period: input.period,
        periodStart: dateOnly(p.fromKey),
        periodEnd: dateOnly(addDaysToKey(p.toKey, -1)),
        metricKey: input.metricKey || null,
        target: dec(input.target),
        unit: unitFor(input.metricKey, input.unit),
        ownerId: input.ownerId,
        parentGoalId: input.parentGoalId || null,
        notes: input.notes || null,
      },
    });
    await writeAudit(tx, { actor, action: "goal.create", entityType: ENTITY, entityId: g.id, after: g });
    await emitEvent(tx, {
      type: "goal.created",
      entityType: ENTITY,
      entityId: g.id,
      actor,
      payload: { ownerId: g.ownerId, metricKey: g.metricKey },
    });
    return g;
  });
  if (goal.metricKey) await refreshGoals(now, { ids: [goal.id] });
  return prisma.goal.findUniqueOrThrow({ where: { id: goal.id } });
}

export const goalUpdate = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  target: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/)
    .optional(),
  ownerId: z.string().min(1).optional(),
  notes: z.string().trim().max(2000).optional(),
  /** Manual goals only. */
  actual: z
    .string()
    .regex(/^-?\d+(\.\d{1,2})?$/)
    .optional(),
  status: z.enum(["active", "archived"]).optional(),
  version: z.number().int().min(1),
});

export async function updateGoal(actor: Actor, id: string, raw: z.input<typeof goalUpdate>) {
  const ctx = { action: "goal.update", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "mgmt", "full", ctx);
  const p = goalUpdate.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid goal");
  const input = p.data;
  const before = await prisma.goal.findUnique({ where: { id } });
  if (!before) throw new NotFoundError("Goal not found.");
  if (input.actual !== undefined && before.metricKey)
    throw new ValidationError("This goal follows its KPI — the actual updates by itself.");
  if (input.target !== undefined && dec(input.target).lte(0))
    throw new ValidationError("The target must be above zero.", { target: "Above zero" });
  return prisma.$transaction(async (tx) => {
    const res = await tx.goal.updateMany({
      where: { id, version: input.version },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.target !== undefined ? { target: dec(input.target) } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.notes !== undefined ? { notes: input.notes || null } : {}),
        ...(input.actual !== undefined ? { actual: dec(input.actual) } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.goal.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, { actor, action: "goal.update", entityType: ENTITY, entityId: id, before, after });
    await emitEvent(tx, {
      type: "goal.updated",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { ownerId: after.ownerId },
    });
    return after;
  });
}

export interface GoalProgress {
  /** actual ÷ target, 0..∞ (null until there is an actual). */
  progress: number | null;
  elapsed: number;
  /** On track when progress keeps pace with time elapsed (MGT-S6). */
  onTrack: boolean | null;
  label: "Not started" | "On track" | "Behind" | "Achieved" | "Missed" | "Archived";
}

export function goalProgress(
  g: Pick<Goal, "actual" | "target" | "status" | "periodStart" | "period">,
  now: Date = new Date(),
): GoalProgress {
  const elapsed = elapsedShare(goalPeriod(g), now);
  const progress = g.actual === null ? null : Number(g.actual.dividedBy(g.target).toFixed(4));
  if (g.status === "archived") return { progress, elapsed, onTrack: null, label: "Archived" };
  if (g.status === "achieved") return { progress, elapsed, onTrack: true, label: "Achieved" };
  if (g.status === "missed") return { progress, elapsed, onTrack: false, label: "Missed" };
  if (progress === null) return { progress, elapsed, onTrack: null, label: "Not started" };
  const onTrack = progress >= 1 || progress >= elapsed;
  return { progress, elapsed, onTrack, label: onTrack ? "On track" : "Behind" };
}

/** Owner sees every goal; limited Mgmt (Admin/Ops, Finance) sees goals assigned to them (11.1 "L = assigned only"). */
export async function listGoals(
  actor: Actor,
  filter: { periodKey?: string; includeArchived?: boolean } = {},
  now: Date = new Date(),
) {
  const user = await requireHuman(actor, { action: "goal.list", entityType: ENTITY });
  await requireArea(actor, "mgmt", "limited", { action: "goal.list", entityType: ENTITY });
  let where: Prisma.GoalWhereInput = filter.includeArchived ? {} : { status: { not: "archived" } };
  if (filter.periodKey) {
    const p = periodFromKey(filter.periodKey);
    // Goals whose period overlaps the chosen one (an annual goal shows in every month of its year).
    where = { ...where, periodStart: { lt: dateOnly(p.toKey) }, periodEnd: { gte: dateOnly(p.fromKey) } };
  }
  if (user.access.mgmt !== "full") where = { ...where, ownerId: user.userId };
  const goals = await prisma.goal.findMany({
    where,
    include: { owner: { select: { id: true, name: true } } },
    orderBy: [{ periodStart: "asc" }, { period: "desc" }, { title: "asc" }],
  });
  return goals.map((g) => ({
    ...g,
    metric: g.metricKey ? (KPI_BY_KEY.get(g.metricKey) ?? null) : null,
    ...goalProgress(g, now),
  }));
}

/**
 * Recompute `actual` for KPI-linked goals; close goals whose period ended
 * (achieved / missed). Runs nightly and after events that move a metric.
 */
export async function refreshGoals(
  now: Date = new Date(),
  filter: { ids?: string[]; metricKeys?: string[] } = {},
  db: Db = prisma,
): Promise<{ updated: number; closed: number }> {
  const goals = await db.goal.findMany({
    where: {
      status: "active",
      metricKey: filter.metricKeys ? { in: filter.metricKeys } : { not: null },
      periodStart: { lte: now },
      ...(filter.ids ? { id: { in: filter.ids } } : {}),
    },
  });
  let updated = 0;
  let closed = 0;
  for (const g of goals) {
    const kpi = KPI_BY_KEY.get(g.metricKey!);
    if (!kpi) continue;
    const p = goalPeriod(g);
    const value = await kpi.compute(db, p, now);
    const ended = p.to <= now;
    const status = ended ? (value !== null && value.gte(g.target) ? "achieved" : "missed") : "active";
    if ((value === null ? g.actual === null : g.actual?.eq(value)) && status === g.status) continue;
    await db.goal.update({ where: { id: g.id }, data: { actual: value, status, version: { increment: 1 } } });
    updated++;
    if (ended) {
      closed++;
      // Actuals are derived values (like KPI snapshots); closing a goal is a fact worth auditing.
      await writeAudit(db, {
        actor: null,
        action: `goal.${status}`,
        entityType: ENTITY,
        entityId: g.id,
        meta: { actual: value?.toString() ?? null, target: g.target.toString() },
      });
    }
  }
  // Manual goals close too, judged on their last recorded actual.
  // periodEnd is a Colombo calendar date: compare with today's Colombo date, not the UTC one.
  const manual = await db.goal.findMany({
    where: { status: "active", metricKey: null, periodEnd: { lt: dateOnly(toDateKey(now, TIME_ZONE)) } },
  });
  for (const g of manual) {
    if (goalPeriod(g).to > now) continue;
    const status = g.actual !== null && g.actual.gte(g.target) ? "achieved" : "missed";
    await db.goal.update({ where: { id: g.id }, data: { status, version: { increment: 1 } } });
    await writeAudit(db, {
      actor: null,
      action: `goal.${status}`,
      entityType: ENTITY,
      entityId: g.id,
      meta: { actual: g.actual?.toString() ?? null, target: g.target.toString() },
    });
    closed++;
  }
  return { updated, closed };
}

export { GOAL_METRICS };
