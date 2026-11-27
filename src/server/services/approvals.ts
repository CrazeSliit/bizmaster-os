/**
 * Approvals engine (BUILD_PROMPT 5.6), used by every module.
 *
 *  • routing: approval rules table → approver role/user; delegation when the
 *    approver is away; no self-approval; Owner fallback.
 *  • P-2: a pending request always has owner (current approver), next action, due date.
 *  • P-4: deciding is human-only — the system actor can request, never decide.
 *  • step-up: money / salary / contract types need a TOTP within 15 minutes.
 *  • timing: pending > 2 working days → reminder; > 5 → escalate to Owner.
 */
import { Prisma, type ApprovalRequest, type ApprovalStatus, type ApprovalType } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireOwner, requireStepUp } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import {
  APPROVAL_TYPES,
  OWNER_ONLY_TYPES,
  STEP_UP_TYPES,
  matchRule,
  ruleConditionsSchema,
  type RoutingFacts,
} from "@/server/services/approval-routing";
import { loadCalendar } from "@/server/services/calendar";
import { getSetting } from "@/server/services/settings";
import { BASE_CURRENCY } from "@/config/brand";
import { dec, isCurrencyCode, toBase } from "@/lib/money";
import { addWorkingDays, workingDaysBetween } from "@/lib/workdays";

// ─── Input schemas ───────────────────────────────────────────────────────────

export const requestApprovalInput = z
  .object({
    type: z.enum(APPROVAL_TYPES),
    subjectType: z.string().min(1).max(60),
    subjectId: z.string().min(1).max(60),
    title: z.string().trim().min(3, "Give the request a title").max(160),
    reason: z.string().trim().min(3, "Say why this is needed").max(2000),
    amount: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/, "Use a plain amount, e.g. 125000.00")
      .optional(),
    currency: z.string().optional(),
    fxRate: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .optional(),
    newVendor: z.boolean().optional(),
    withinBudget: z.boolean().optional(),
    categoryKey: z.string().optional(),
    businessUnitId: z.string().optional(),
    priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
    /** Only for the system actor: the human the request is raised on behalf of. */
    onBehalfOfUserId: z.string().optional(),
  })
  .refine((v) => !v.currency || isCurrencyCode(v.currency), {
    message: "Use a 3-letter currency code, e.g. LKR or USD",
    path: ["currency"],
  });

export type RequestApprovalInput = z.input<typeof requestApprovalInput>;

const decideInput = z.object({
  decision: z.enum(["approve", "reject"]),
  comment: z.string().trim().max(2000).optional(),
  version: z.number().int().min(1),
});

// ─── Approver resolution ─────────────────────────────────────────────────────

interface Resolved {
  ownerId: string;
  delegatedFromId: string | null;
  approverRoleKey: string | null;
  ruleId: string | null;
}

async function activeUsersWithRole(tx: Tx, roleKey: string): Promise<{ id: string; createdAt: Date }[]> {
  return tx.user.findMany({
    where: { status: "active", roles: { some: { role: { key: roleKey } } } },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
}

async function isActiveOwner(tx: Tx, userId: string): Promise<boolean> {
  const n = await tx.user.count({
    where: { id: userId, status: "active", roles: { some: { role: { key: "owner" } } } },
  });
  return n > 0;
}

/** Active delegation for `userId` at `now`, to an active user (5.6 "approver on leave → delegate"). */
async function activeDelegate(tx: Tx, userId: string, now: Date): Promise<string | null> {
  const d = await tx.delegation.findFirst({
    where: { fromUserId: userId, startsAt: { lte: now }, endsAt: { gt: now }, to: { status: "active" } },
    orderBy: { createdAt: "desc" },
    select: { toUserId: true },
  });
  return d?.toUserId ?? null;
}

/** Fewest pending approvals first — spreads role-based work across the role. */
async function leastLoaded(tx: Tx, candidates: string[]): Promise<string> {
  const counts = await tx.approvalRequest.groupBy({
    by: ["ownerId"],
    where: { status: "pending", ownerId: { in: candidates } },
    _count: { _all: true },
  });
  const load = new Map(counts.map((c) => [c.ownerId, c._count._all]));
  return [...candidates].sort((a, b) => (load.get(a) ?? 0) - (load.get(b) ?? 0))[0];
}

/**
 * Apply delegation to a chosen approver. For Owner-only types the delegate
 * must also be an Owner, otherwise the request stays with the original Owner.
 */
async function withDelegation(
  tx: Tx,
  approverId: string,
  type: ApprovalType,
  requesterId: string,
  now: Date,
): Promise<{ ownerId: string; delegatedFromId: string | null }> {
  const delegate = await activeDelegate(tx, approverId, now);
  if (!delegate || delegate === requesterId) return { ownerId: approverId, delegatedFromId: null };
  if (OWNER_ONLY_TYPES.has(type) && !(await isActiveOwner(tx, delegate))) {
    return { ownerId: approverId, delegatedFromId: null };
  }
  return { ownerId: delegate, delegatedFromId: approverId };
}

async function ownerFallback(tx: Tx, requesterId: string, exclude: string[] = []): Promise<string | null> {
  const owners = (await activeUsersWithRole(tx, "owner")).map((o) => o.id).filter((id) => id !== requesterId);
  const preferred = owners.filter((id) => !exclude.includes(id));
  if (preferred.length) return leastLoaded(tx, preferred);
  return owners.length ? leastLoaded(tx, owners) : null;
}

export async function resolveApprover(tx: Tx, facts: RoutingFacts, requesterId: string, now: Date): Promise<Resolved> {
  const rules = await tx.approvalRule.findMany({ where: { type: facts.type, active: true } });
  const rule = matchRule(rules, facts);
  // Owner-only types always go to an Owner, whatever a rule says (5.6).
  const roleKey = OWNER_ONLY_TYPES.has(facts.type) ? "owner" : (rule?.approverRoleKey ?? "owner");

  let approverId: string | null = null;
  if (rule?.approverUserId && !OWNER_ONLY_TYPES.has(facts.type)) {
    const u = await tx.user.findFirst({ where: { id: rule.approverUserId, status: "active" }, select: { id: true } });
    if (u && u.id !== requesterId) approverId = u.id;
  }
  if (!approverId) {
    const candidates = (await activeUsersWithRole(tx, roleKey)).map((u) => u.id).filter((id) => id !== requesterId);
    if (candidates.length) approverId = await leastLoaded(tx, candidates);
  }
  // Nobody in the role besides the requester → escalate to an Owner.
  if (!approverId) approverId = await ownerFallback(tx, requesterId);
  if (!approverId) {
    throw new ValidationError(
      "No one else can approve this request. Add a second Owner or an approver for this type (no self-approval).",
    );
  }
  const { ownerId, delegatedFromId } = await withDelegation(tx, approverId, facts.type, requesterId, now);
  return { ownerId, delegatedFromId, approverRoleKey: roleKey, ruleId: rule?.id ?? null };
}

function nextActionFor(title: string): string {
  return `Approve or reject: ${title}`.slice(0, 200);
}

// ─── Commands ────────────────────────────────────────────────────────────────

export async function requestApproval(actor: Actor, raw: RequestApprovalInput, now: Date = new Date()) {
  const parsed = requestApprovalInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid approval request");
  const input = parsed.data;

  let requesterId: string;
  if (actor.kind === "user") {
    requesterId = actor.userId;
  } else {
    // Automation may raise a request on a human's behalf (draft record, P-4) — never decide one.
    if (!input.onBehalfOfUserId) throw new ValidationError("System requests need onBehalfOfUserId.");
    requesterId = input.onBehalfOfUserId;
  }

  const currency = input.currency ?? BASE_CURRENCY;
  const fxRate = input.fxRate ?? (currency === BASE_CURRENCY ? "1" : undefined);
  if (input.amount && !fxRate) throw new ValidationError("A foreign-currency amount needs an exchange rate.");
  let baseAmount: Prisma.Decimal | null = null;
  try {
    baseAmount = input.amount ? toBase(input.amount, currency, fxRate!) : null;
  } catch (e) {
    throw new ValidationError((e as Error).message);
  }

  const [cal, timing] = await Promise.all([loadCalendar(), getSetting(prisma, "approvals.timing")]);

  return prisma.$transaction(async (tx) => {
    const duplicate = await tx.approvalRequest.findFirst({
      where: { type: input.type, subjectType: input.subjectType, subjectId: input.subjectId, status: "pending" },
      select: { id: true },
    });
    if (duplicate) throw new ValidationError("This item already has a pending approval request.");

    const resolved = await resolveApprover(
      tx,
      {
        type: input.type,
        baseAmount,
        newVendor: input.newVendor,
        withinBudget: input.withinBudget,
        categoryKey: input.categoryKey,
      },
      requesterId,
      now,
    );

    const request = await tx.approvalRequest.create({
      data: {
        type: input.type,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        title: input.title,
        reason: input.reason,
        amount: input.amount ? dec(input.amount) : null,
        currency: input.amount ? currency : null,
        fxRate: input.amount ? dec(fxRate!) : null,
        context: {
          newVendor: input.newVendor ?? null,
          withinBudget: input.withinBudget ?? null,
          categoryKey: input.categoryKey ?? null,
          baseAmount: baseAmount?.toString() ?? null,
        },
        priority: input.priority,
        businessUnitId: input.businessUnitId ?? null,
        requestedById: requesterId,
        ownerId: resolved.ownerId,
        delegatedFromId: resolved.delegatedFromId,
        approverRoleKey: resolved.approverRoleKey,
        ruleId: resolved.ruleId,
        nextAction: nextActionFor(input.title),
        nextActionDueAt: addWorkingDays(now, timing.reminderAfterWorkingDays, cal),
        // Escalation timing counts from here — use the same clock as the due date.
        createdAt: now,
      },
    });

    await writeAudit(tx, {
      actor,
      action: "approval.request",
      entityType: "ApprovalRequest",
      entityId: request.id,
      after: request,
    });
    await emitEvent(tx, {
      type: "approval.requested",
      entityType: "ApprovalRequest",
      entityId: request.id,
      actor,
      payload: { ownerId: resolved.ownerId, delegatedFromId: resolved.delegatedFromId, title: input.title },
    });
    return request;
  });
}

export async function decideApproval(
  actor: Actor,
  id: string,
  raw: z.input<typeof decideInput>,
  now: Date = new Date(),
): Promise<ApprovalRequest> {
  const ctx = { action: "approval.decide", entityType: "ApprovalRequest", entityId: id };
  // P-4: only an authenticated human decides — never the automation engine.
  const user = await requireHuman(actor, ctx);
  const parsed = decideInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid decision");
  const { decision, comment, version } = parsed.data;
  if (decision === "reject" && !comment) throw new ValidationError("Say why you are rejecting this request.");

  const request = await prisma.approvalRequest.findUnique({ where: { id } });
  if (!request) throw new NotFoundError("Approval request not found.");
  if (request.status !== "pending") throw new ValidationError(`This request is already ${request.status}.`);
  if (request.requestedById === user.userId) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "self-approval" } });
    throw new ForbiddenError("You cannot decide your own request.");
  }
  if (request.ownerId !== user.userId) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "not the current approver" } });
    throw new ForbiddenError("This request is assigned to someone else.");
  }
  if (OWNER_ONLY_TYPES.has(request.type) && !user.isOwner) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "owner-only type" } });
    throw new ForbiddenError("Only an Owner can decide this type of request.");
  }
  if (STEP_UP_TYPES.has(request.type)) requireStepUp(user, now);

  return prisma.$transaction(async (tx) => {
    const status: ApprovalStatus = decision === "approve" ? "approved" : "rejected";
    const res = await tx.approvalRequest.updateMany({
      where: { id, version, status: "pending" },
      data: {
        status,
        decidedById: user.userId,
        decidedAt: now,
        comment: comment ?? null,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.approvalRequest.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, {
      actor,
      action: `approval.${status}`,
      entityType: "ApprovalRequest",
      entityId: id,
      before: { status: request.status },
      after: { status, comment, decidedById: user.userId },
      meta: { stepUp: STEP_UP_TYPES.has(request.type) },
    });
    await emitEvent(tx, {
      type: decision === "approve" ? "approval.approved" : "approval.rejected",
      entityType: "ApprovalRequest",
      entityId: id,
      actor,
      payload: {
        requestedById: request.requestedById,
        title: request.title,
        subjectType: request.subjectType,
        subjectId: request.subjectId,
      },
    });
    return after;
  });
}

export async function withdrawApproval(actor: Actor, id: string, version: number, now: Date = new Date()) {
  const ctx = { action: "approval.withdraw", entityType: "ApprovalRequest", entityId: id };
  const user = await requireHuman(actor, ctx);
  const request = await prisma.approvalRequest.findUnique({ where: { id } });
  if (!request) throw new NotFoundError("Approval request not found.");
  if (request.requestedById !== user.userId) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "not the requester" } });
    throw new ForbiddenError("Only the requester can withdraw this request.");
  }
  if (request.status !== "pending") throw new ValidationError(`This request is already ${request.status}.`);
  return prisma.$transaction(async (tx) => {
    const res = await tx.approvalRequest.updateMany({
      where: { id, version, status: "pending" },
      data: { status: "withdrawn", decidedAt: now, nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, { actor, action: "approval.withdraw", entityType: "ApprovalRequest", entityId: id });
    await emitEvent(tx, {
      type: "approval.withdrawn",
      entityType: "ApprovalRequest",
      entityId: id,
      actor,
      payload: { ownerId: request.ownerId, title: request.title },
    });
  });
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export type ApprovalView = "waiting" | "requested" | "all";

const listInclude = {
  requestedBy: { select: { id: true, name: true } },
  owner: { select: { id: true, name: true } },
  decidedBy: { select: { id: true, name: true } },
} satisfies Prisma.ApprovalRequestInclude;

export async function listApprovals(actor: Actor, view: ApprovalView, status?: ApprovalStatus) {
  const ctx = { action: "approval.list", entityType: "ApprovalRequest" };
  const user = await requireHuman(actor, ctx);
  let where: Prisma.ApprovalRequestWhereInput;
  if (view === "all") {
    await requireOwner(actor, ctx);
    where = status ? { status } : {};
  } else if (view === "waiting") {
    where = { ownerId: user.userId, status: status ?? "pending" };
  } else {
    where = { requestedById: user.userId, ...(status ? { status } : {}) };
  }
  return prisma.approvalRequest.findMany({
    where,
    include: listInclude,
    orderBy: [{ status: "asc" }, { nextActionDueAt: "asc" }, { createdAt: "desc" }],
    take: 200,
  });
}

/** Pending approvals count for the CEO dashboard tile (5.6) and the sidebar badge. */
export async function pendingCount(actor: UserActor): Promise<number> {
  return prisma.approvalRequest.count({ where: { ownerId: actor.userId, status: "pending" } });
}

// ─── Rules (Settings → Approval rules, Owner only) ───────────────────────────

const ruleInput = z.object({
  name: z.string().trim().min(3).max(120),
  type: z.enum(APPROVAL_TYPES),
  priority: z.number().int().min(1).max(10_000),
  approverRoleKey: z.enum(["owner", "admin_ops", "sales", "finance", "hr", "project_team"]),
  conditions: ruleConditionsSchema,
  active: z.boolean(),
});
export type ApprovalRuleInput = z.input<typeof ruleInput>;

export async function listApprovalRules(actor: Actor) {
  await requireArea(actor, "admin", "limited", { action: "approval_rule.list", entityType: "ApprovalRule" });
  return prisma.approvalRule.findMany({ orderBy: [{ type: "asc" }, { priority: "asc" }] });
}

function parseRule(raw: unknown) {
  const parsed = ruleInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid rule");
  if (OWNER_ONLY_TYPES.has(parsed.data.type) && parsed.data.approverRoleKey !== "owner") {
    throw new ValidationError("Salary, contract and discount-exception approvals always go to the Owner.");
  }
  return parsed.data;
}

export async function saveApprovalRule(actor: Actor, id: string | null, raw: unknown, version?: number) {
  const ctx = { action: "approval_rule.save", entityType: "ApprovalRule", entityId: id };
  await requireOwner(actor, ctx);
  const data = parseRule(raw);
  return prisma.$transaction(async (tx) => {
    if (!id) {
      const rule = await tx.approvalRule.create({ data: { ...data, conditions: data.conditions } });
      await writeAudit(tx, {
        actor,
        action: "approval_rule.create",
        entityType: "ApprovalRule",
        entityId: rule.id,
        after: rule,
      });
      return rule;
    }
    const before = await tx.approvalRule.findUnique({ where: { id } });
    if (!before) throw new NotFoundError("Rule not found.");
    const res = await tx.approvalRule.updateMany({
      where: { id, version },
      data: { ...data, conditions: data.conditions, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.approvalRule.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, {
      actor,
      action: "approval_rule.update",
      entityType: "ApprovalRule",
      entityId: id,
      before,
      after,
    });
    return after;
  });
}

// ─── Escalation job ──────────────────────────────────────────────────────────

export interface EscalationReport {
  reminded: number;
  escalated: number;
  rerouted: number;
}

/**
 * Job (hourly): reminders after 2 working days, escalation to an Owner after 5,
 * and re-routing when the current approver is deactivated or has delegated.
 */
export async function runApprovalEscalations(now: Date = new Date()): Promise<EscalationReport> {
  const [cal, timing] = await Promise.all([loadCalendar(), getSetting(prisma, "approvals.timing")]);
  const pending = await prisma.approvalRequest.findMany({
    where: { status: "pending" },
    include: { owner: { select: { status: true } } },
  });
  const report: EscalationReport = { reminded: 0, escalated: 0, rerouted: 0 };
  const system = { kind: "system", job: "approvals.escalate" } as const;

  for (const r of pending) {
    await prisma.$transaction(async (tx) => {
      // 1. Approver gone or away → re-route (delegate, else Owner).
      const ownerInactive = !r.owner || r.owner.status !== "active";
      const delegate = !ownerInactive && r.ownerId ? await activeDelegate(tx, r.ownerId, now) : null;
      const delegateUsable =
        delegate &&
        delegate !== r.requestedById &&
        (!OWNER_ONLY_TYPES.has(r.type) || (await isActiveOwner(tx, delegate)));
      if (ownerInactive || delegateUsable) {
        const target = delegateUsable
          ? delegate!
          : await ownerFallback(tx, r.requestedById, r.ownerId ? [r.ownerId] : []);
        if (target && target !== r.ownerId) {
          await tx.approvalRequest.update({
            where: { id: r.id },
            data: { ownerId: target, delegatedFromId: r.ownerId, version: { increment: 1 } },
          });
          await writeAudit(tx, {
            actor: system,
            action: "approval.reroute",
            entityType: "ApprovalRequest",
            entityId: r.id,
            before: { ownerId: r.ownerId },
            after: { ownerId: target },
            meta: { reason: ownerInactive ? "approver deactivated" : "approver delegated" },
          });
          await emitEvent(tx, {
            type: "approval.rerouted",
            entityType: "ApprovalRequest",
            entityId: r.id,
            actor: system,
            payload: { ownerId: target, title: r.title },
          });
          report.rerouted++;
          return;
        }
      }

      const waited = workingDaysBetween(r.createdAt, now, cal);

      // 2. > escalateAfter working days → escalate to an Owner (once).
      if (waited > timing.escalateAfterWorkingDays && !r.escalatedAt) {
        const ownerIsOwner = r.ownerId ? await isActiveOwner(tx, r.ownerId) : false;
        const target = ownerIsOwner ? r.ownerId! : await ownerFallback(tx, r.requestedById);
        await tx.approvalRequest.update({
          where: { id: r.id },
          data: {
            escalatedAt: now,
            ownerId: target ?? r.ownerId,
            priority: "high",
            nextActionDueAt: addWorkingDays(now, 1, cal),
            version: { increment: 1 },
          },
        });
        await writeAudit(tx, {
          actor: system,
          action: "approval.escalate",
          entityType: "ApprovalRequest",
          entityId: r.id,
          before: { ownerId: r.ownerId },
          after: { ownerId: target ?? r.ownerId },
          meta: { workingDaysWaited: Math.round(waited * 10) / 10 },
        });
        await emitEvent(tx, {
          type: "approval.escalated",
          entityType: "ApprovalRequest",
          entityId: r.id,
          actor: system,
          payload: {
            ownerId: target ?? r.ownerId,
            previousOwnerId: r.ownerId,
            title: r.title,
            requestedById: r.requestedById,
          },
        });
        report.escalated++;
        return;
      }

      // 3. > reminderAfter working days → remind the approver (once).
      if (waited > timing.reminderAfterWorkingDays && !r.remindedAt) {
        await tx.approvalRequest.update({ where: { id: r.id }, data: { remindedAt: now } });
        await emitEvent(tx, {
          type: "approval.reminder_due",
          entityType: "ApprovalRequest",
          entityId: r.id,
          actor: system,
          payload: { ownerId: r.ownerId, title: r.title },
        });
        report.reminded++;
      }
    });
  }
  return report;
}
