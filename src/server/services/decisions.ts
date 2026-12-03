/**
 * Decision register (MGT-04, MGT-S7): important management decisions with
 * context, options, the decision, its rationale and a review date (ADDED).
 * Pending approvals are shown alongside on the page; they live in the
 * approvals engine. A pending decision — or a made one — whose review date has
 * passed gets a review task for its owner.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { createSystemTask } from "@/server/services/tasks";
import { loadCalendar } from "@/server/services/calendar";
import { TIME_ZONE } from "@/config/brand";
import { atLocalTime, seekWorkingDay, toDateKey } from "@/lib/workdays";
import { dateOnly } from "@/lib/periods";

const ENTITY = "Decision";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function fail(error: z.ZodError): never {
  const fieldErrors: Record<string, string> = {};
  for (const i of error.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
  throw new ValidationError(error.issues[0]?.message ?? "Invalid decision", fieldErrors);
}

export const decisionInput = z.object({
  title: z.string().trim().min(3, "Name the decision").max(200),
  context: z.string().trim().min(10, "Describe the context (at least 10 characters)").max(5000),
  options: z.string().trim().min(3, "List the options considered").max(5000),
  ownerId: z.string().min(1, "Choose who owns the decision"),
  reviewDate: z.string().regex(DATE, "Pick a review date"),
  isConfidential: z.boolean().default(false),
});

export async function recordDecision(actor: Actor, raw: z.input<typeof decisionInput>, now: Date = new Date()) {
  const ctx = { action: "decision.record", entityType: ENTITY };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "mgmt", "full", ctx);
  const p = decisionInput.safeParse(raw);
  if (!p.success) fail(p.error);
  const input = p.data;
  if (input.reviewDate < toDateKey(now, TIME_ZONE))
    throw new ValidationError("The review date is in the past.", { reviewDate: "Today or later" });
  return prisma.$transaction(async (tx) => {
    const d = await tx.decision.create({
      data: { ...input, reviewDate: dateOnly(input.reviewDate), status: "pending", createdById: user.userId },
    });
    await writeAudit(tx, { actor, action: "decision.record", entityType: ENTITY, entityId: d.id, after: d });
    await emitEvent(tx, {
      type: "decision.recorded",
      entityType: ENTITY,
      entityId: d.id,
      actor,
      payload: { ownerId: d.ownerId, confidential: d.isConfidential },
    });
    return d;
  });
}

export const decideInput = z.object({
  outcome: z.enum(["decided", "deferred"]),
  decision: z.string().trim().max(5000).optional(),
  rationale: z.string().trim().min(10, "Give the rationale (at least 10 characters)").max(5000),
  reviewDate: z.string().regex(DATE, "Pick a review date"),
  version: z.number().int().min(1),
});

/** Decide (decision + rationale + review date) or defer (rationale + new review date). */
export async function decide(actor: Actor, id: string, raw: z.input<typeof decideInput>, now: Date = new Date()) {
  const ctx = { action: "decision.decide", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "mgmt", "full", ctx);
  const p = decideInput.safeParse(raw);
  if (!p.success) fail(p.error);
  const input = p.data;
  if (input.outcome === "decided" && (!input.decision || input.decision.length < 3))
    throw new ValidationError("Write down what was decided.", { decision: "Required" });
  if (input.reviewDate < toDateKey(now, TIME_ZONE))
    throw new ValidationError("The review date is in the past.", { reviewDate: "Today or later" });
  const before = await prisma.decision.findUnique({ where: { id } });
  if (!before) throw new NotFoundError("Decision not found.");
  if (before.status === "decided" && input.outcome === "deferred")
    throw new ValidationError("This decision was already made — record a new one to revisit it.");
  return prisma.$transaction(async (tx) => {
    const res = await tx.decision.updateMany({
      where: { id, version: input.version },
      data: {
        status: input.outcome,
        rationale: input.rationale,
        reviewDate: dateOnly(input.reviewDate),
        ...(input.outcome === "decided" ? { decision: input.decision, decidedById: user.userId, decidedAt: now } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    // The old review reminder is answered.
    await tx.task.updateMany({
      where: { relatedEntityType: ENTITY, relatedEntityId: id, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: now },
    });
    const after = await tx.decision.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, {
      actor,
      action: `decision.${input.outcome}`,
      entityType: ENTITY,
      entityId: id,
      before,
      after,
    });
    await emitEvent(tx, {
      type: "decision.decided",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { outcome: input.outcome, ownerId: after.ownerId },
    });
    return after;
  });
}

/** Full Mgmt (Owner) sees every decision; limited Mgmt sees the non-confidential register read-only. */
export async function listDecisions(
  actor: Actor,
  filter: { status?: "pending" | "decided" | "deferred"; q?: string } = {},
) {
  const user = await requireHuman(actor, { action: "decision.list", entityType: ENTITY });
  await requireArea(actor, "mgmt", "limited", { action: "decision.list", entityType: ENTITY });
  const q = filter.q?.trim();
  const where: Prisma.DecisionWhereInput = {
    ...(filter.status ? { status: filter.status } : {}),
    ...(user.access.mgmt === "full" ? {} : { isConfidential: false }),
    ...(q
      ? { OR: [{ title: { contains: q, mode: "insensitive" } }, { context: { contains: q, mode: "insensitive" } }] }
      : {}),
  };
  return prisma.decision.findMany({
    where,
    include: { owner: { select: { id: true, name: true } } },
    orderBy: [{ status: "desc" }, { reviewDate: "asc" }, { createdAt: "desc" }],
    take: 300,
  });
}

/** MGT-S7: review date passed → review task for the decision's owner (once per review date). */
export async function runDecisionReviews(now: Date = new Date()): Promise<{ tasks: number }> {
  const today = toDateKey(now, TIME_ZONE);
  const due = await prisma.decision.findMany({
    where: { status: { in: ["pending", "deferred", "decided"] }, reviewDate: { lte: dateOnly(today) } },
  });
  if (!due.length) return { tasks: 0 };
  const cal = await loadCalendar();
  const dueAt = atLocalTime(seekWorkingDay(today, cal, 1), cal.dayEnd, cal.timeZone);
  let tasks = 0;
  for (const d of due) {
    const reviewKey = d.reviewDate!.toISOString().slice(0, 10);
    const created = await prisma.$transaction(async (tx) => {
      const task = await createSystemTask(tx, {
        sourceKey: `decision:${d.id}:review:${reviewKey}`,
        source: "decisions",
        title:
          d.status === "decided"
            ? `Review decision: ${d.title}`
            : `Decide: ${d.title} (review date ${reviewKey} passed)`,
        ownerId: d.ownerId,
        dueAt,
        priority: d.status === "decided" ? "normal" : "high",
        type: "strategic",
        relatedEntityType: ENTITY,
        relatedEntityId: d.id,
        link: `/decisions?focus=${d.id}`,
      });
      if (task)
        await writeAudit(tx, {
          actor: null,
          action: "decision.review_task",
          entityType: ENTITY,
          entityId: d.id,
          meta: { taskId: task.id, reviewDate: reviewKey },
        });
      return task;
    });
    if (created) tasks++;
  }
  return { tasks };
}
