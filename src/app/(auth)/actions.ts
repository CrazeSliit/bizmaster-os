"use server";

/**
 * Sign-in flow actions (11.4): first factor via Auth.js, then the mandatory
 * TOTP gate (SEC-S1), then — for temporary passwords — a password change.
 */
import { AuthError, CredentialsSignin } from "next-auth";
import { redirect } from "next/navigation";
import { auth, signIn, signOut } from "@/auth";
import { DomainError } from "@/server/errors";
import { logger } from "@/server/logger";
import { requirePartialActor } from "@/server/auth/next";
import { safeNext, VERIFY_PATH } from "@/server/auth/gate";
import { str } from "@/server/actions/run";
import { changeOwnPassword, confirmTotpEnrollment, revokeSession, verifySecondFactor } from "@/server/services/auth";
import type { ActionState } from "@/lib/action-state";

const fail = (error: string, fieldErrors?: Record<string, string>): ActionState => ({
  ok: false,
  error,
  fieldErrors,
  at: Date.now(),
});

function domainFailure(e: unknown): ActionState {
  if (e instanceof DomainError) {
    const fieldErrors = "fieldErrors" in e ? (e.fieldErrors as Record<string, string>) : undefined;
    return { ok: false, code: e.code, error: e.message, fieldErrors, at: Date.now() };
  }
  logger.error({ err: e }, "auth action failed");
  return fail("Something went wrong. Please try again.");
}

export async function loginAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  const email = str(formData, "email");
  const password = typeof formData.get("password") === "string" ? (formData.get("password") as string) : "";
  if (!email || !password) return fail("Enter your email and password.");
  const next = safeNext(str(formData, "next"));
  try {
    await signIn("credentials", { email, password, redirectTo: `${VERIFY_PATH}?next=${encodeURIComponent(next)}` });
  } catch (e) {
    if (e instanceof CredentialsSignin) {
      return fail(
        e.code === "locked"
          ? "Too many attempts. The account is locked for 15 minutes."
          : "Email or password is not right.",
      );
    }
    if (e instanceof AuthError) return fail("Sign-in failed. Please try again.");
    throw e; // Next.js redirect
  }
  return fail("Sign-in failed. Please try again.");
}

export async function googleLoginAction(formData: FormData): Promise<void> {
  const next = safeNext(str(formData, "next"));
  await signIn("google", { redirectTo: `${VERIFY_PATH}?next=${encodeURIComponent(next)}` });
}

export async function confirmEnrollmentAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  try {
    const actor = await requirePartialActor();
    const codes = await confirmTotpEnrollment(actor, str(formData, "code"));
    return { ok: true, data: codes, at: Date.now() };
  } catch (e) {
    return domainFailure(e);
  }
}

export async function verifyTwoFactorAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  let left = -1;
  try {
    const actor = await requirePartialActor();
    const res = await verifySecondFactor(actor, str(formData, "code"), "login");
    if (res.usedBackupCode) left = res.backupCodesLeft;
  } catch (e) {
    return domainFailure(e);
  }
  const next = safeNext(str(formData, "next"));
  // After using a backup code, show how many are left on the account page.
  redirect(left >= 0 ? `/account?backupCodesLeft=${left}` : next);
}

export async function changeTemporaryPasswordAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  const next = String(formData.get("next") ?? "");
  if (next !== String(formData.get("confirm") ?? ""))
    return fail("The two new passwords do not match.", { confirm: "Does not match" });
  try {
    const actor = await requirePartialActor();
    await changeOwnPassword(actor, String(formData.get("current") ?? ""), next);
  } catch (e) {
    return domainFailure(e);
  }
  redirect("/");
}

export async function signOutAction(): Promise<void> {
  const session = await auth();
  if (session?.sid) await revokeSession(session.sid, "signed out");
  await signOut({ redirectTo: "/login" });
}
