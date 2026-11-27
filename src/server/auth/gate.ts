/**
 * Session gate (SEC-S1): a user without 2FA is forced to set it up and can
 * reach nothing else; a user with 2FA must verify it every session; a user
 * with a temporary password must change it. Pure — used by the page guard,
 * server actions and API routes alike.
 */
import type { SessionResult } from "@/server/services/auth";

export type GatePurpose = "app" | "two_factor_setup" | "two_factor_verify" | "change_password";

export type Gate = { kind: "allow" } | { kind: "redirect"; to: string };

export const LOGIN_PATH = "/login";
export const SETUP_PATH = "/two-factor/setup";
export const VERIFY_PATH = "/two-factor/verify";
export const CHANGE_PASSWORD_PATH = "/change-password";

const allow: Gate = { kind: "allow" };
const to = (path: string): Gate => ({ kind: "redirect", to: path });

export function sessionGate(result: SessionResult, purpose: GatePurpose): Gate {
  if (!result.ok) return to(LOGIN_PATH);
  const verified = !!result.actor.twoFactorVerifiedAt;

  if (!result.twoFactorEnrolled) return purpose === "two_factor_setup" ? allow : to(SETUP_PATH);
  if (!verified) return purpose === "two_factor_verify" ? allow : to(VERIFY_PATH);
  if (result.mustChangePassword) return purpose === "change_password" ? allow : to(CHANGE_PASSWORD_PATH);

  // Fully signed in: the set-up/verify pages have nothing left to do.
  if (purpose === "app") return allow;
  return to("/");
}

/** Only same-origin relative paths may be used as a post-login destination (open-redirect guard). */
export function safeNext(next: string | null | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
