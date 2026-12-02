/**
 * Policy checks (P-5, 11). Every service function starts with one of these
 * (rule 17.2). A denial writes an audit "denied" entry (SEC-S4) and throws.
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, TwoFactorRequiredError } from "@/server/errors";
import type { Actor, UserActor } from "@/server/policies/actor";
import { atLeast, type AccessLevel, type Area } from "@/server/policies/matrix";

/** Step-up freshness for money / salary / contract / role / sensitive-export actions (5.6, 11.4). */
export const STEP_UP_WINDOW_MS = 15 * 60 * 1000;

export interface DenyContext {
  action: string;
  entityType: string;
  entityId?: string | null;
  /** HR / payroll denials are Owner-only in the audit log too (5.8). */
  sensitivity?: "normal" | "hr";
}

async function deny(actor: Actor, ctx: DenyContext, reason: string): Promise<never> {
  await writeAudit(prisma, {
    actor,
    action: ctx.action,
    entityType: ctx.entityType,
    entityId: ctx.entityId,
    outcome: "denied",
    sensitivity: ctx.sensitivity,
    meta: { reason },
  });
  throw new ForbiddenError();
}

/** Only signed-in humans pass; the automation/system actor never does (P-4). */
export async function requireHuman(actor: Actor, ctx: DenyContext): Promise<UserActor> {
  if (actor.kind !== "user") return deny(actor, ctx, "system actor cannot perform human-only actions (P-4)");
  return actor;
}

export function hasArea(actor: Actor, area: Area, min: AccessLevel = "limited"): boolean {
  if (actor.kind === "system") return true;
  return atLeast(actor.access[area], min);
}

/** Area-level check against the access matrix (11.1). */
export async function requireArea(actor: Actor, area: Area, min: AccessLevel, ctx: DenyContext): Promise<Actor> {
  if (!hasArea(actor, area, min)) return deny(actor, ctx, `requires ${area}:${min}`);
  return actor;
}

export async function requireOwner(actor: Actor, ctx: DenyContext): Promise<UserActor> {
  const user = await requireHuman(actor, ctx);
  if (!user.isOwner) return deny(actor, ctx, "owner only");
  return user;
}

/** 2FA must be verified for this session before anything else (SEC-S1). */
export function requireTwoFactor(actor: UserActor): void {
  if (!actor.twoFactorVerifiedAt) throw new TwoFactorRequiredError();
}

export function isStepUpFresh(actor: UserActor, now: Date = new Date()): boolean {
  const latest = Math.max(actor.twoFactorVerifiedAt?.getTime() ?? 0, actor.stepUpAt?.getTime() ?? 0);
  return now.getTime() - latest <= STEP_UP_WINDOW_MS;
}

/**
 * Sensitive actions (money, HR fields, exports, roles) need a session that passed 2FA at sign-in.
 * E-87 (owner's choice, 2026-12-02): the code is no longer asked for again when the last entry is older than
 * 15 minutes — the "Confirm it's you" step is gone. `isStepUpFresh` still says when it was last entered.
 */
export function requireStepUp(actor: UserActor, _now: Date = new Date()): void {
  requireTwoFactor(actor);
}
