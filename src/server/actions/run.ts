/**
 * Server-action runner: one place that turns domain errors into form state,
 * handles the inline 2FA step-up (re-enter TOTP, then retry), and keeps
 * unexpected errors out of the UI (logged server-side instead).
 */
import "server-only";
import { DomainError, StepUpRequiredError, ValidationError } from "@/server/errors";
import { logger } from "@/server/logger";
import type { UserActor } from "@/server/policies/actor";
import { requireActor } from "@/server/auth/next";
import { verifySecondFactor } from "@/server/services/auth";

import type { ActionState } from "@/lib/action-state";

export type { ActionState };

export type ActionResult = void | string | { message?: string; data?: unknown };

export async function runAction(
  formData: FormData | null,
  fn: (actor: UserActor) => Promise<ActionResult>,
  opts: { routeKey?: string } = {},
): Promise<ActionState> {
  try {
    const actor = await requireActor(opts.routeKey);
    const stepUpCode = formData?.get("stepUpCode");
    if (typeof stepUpCode === "string" && stepUpCode.trim()) {
      await verifySecondFactor(actor, stepUpCode, "step_up");
      actor.stepUpAt = new Date();
    }
    const result = await fn(actor);
    if (typeof result === "string") return { ok: true, message: result, at: Date.now() };
    return { ok: true, message: result?.message, data: result?.data, at: Date.now() };
  } catch (e) {
    if (e instanceof StepUpRequiredError) return { ok: false, code: e.code, error: e.message, at: Date.now() };
    if (e instanceof ValidationError) {
      return { ok: false, code: e.code, error: e.message, fieldErrors: e.fieldErrors, at: Date.now() };
    }
    if (e instanceof DomainError) return { ok: false, code: e.code, error: e.message, at: Date.now() };
    logger.error({ err: e }, "server action failed");
    return { ok: false, code: "error", error: "Something went wrong. Please try again.", at: Date.now() };
  }
}

export function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

export function int(formData: FormData, key: string): number {
  const n = Number(str(formData, key));
  return Number.isFinite(n) ? n : 0;
}
