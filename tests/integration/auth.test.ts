/**
 * 11.4 access controls: password + Google sign-in, lockout, rate limit,
 * sessions (8 h / 60 min idle), TOTP enrolment, verification, replay,
 * backup codes, concurrent-login alert, password change.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { RateLimitedError, StepUpRequiredError, UnauthenticatedError, ValidationError } from "@/server/errors";
import { hashSecret } from "@/server/security/password";
import { totp } from "@/server/security/totp";
import {
  IP_ATTEMPT_LIMIT,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  authenticateGoogle,
  authenticatePassword,
  beginTotpEnrollment,
  changeOwnPassword,
  confirmTotpEnrollment,
  createSession,
  listOwnSessions,
  networkOf,
  regenerateBackupCodes,
  revokeSession,
  setOwnTheme,
  signOutOtherSessions,
  validateSession,
  verifySecondFactor,
} from "@/server/services/auth";
import { loadActor } from "@/server/policies/actor";
import { actorFor, auditEntries, createUser, enrolTotp, resetDb } from "./helpers";

const meta = { ip: "203.0.113.7", userAgent: "vitest" };
const PASSWORD = "a long enough passphrase";

beforeEach(resetDb);

async function passwordUser(roles: Parameters<typeof createUser>[0] = ["sales"]) {
  return createUser(roles, { passwordHash: await hashSecret(PASSWORD) });
}

/** Actor for a session that has passed the first factor only. */
async function preTwoFactorActor(userId: string) {
  const sessionId = await createSession(userId, "password", meta);
  const res = await validateSession(sessionId, meta);
  if (!res.ok) throw new Error("no session");
  return res.actor;
}

describe("11.4 password sign-in, lockout after 5 failures for 15 min", () => {
  it("signs in with the right password (case-insensitive email)", async () => {
    const u = await passwordUser();
    expect(await authenticatePassword(u.email.toUpperCase(), PASSWORD, meta)).toBe(u.id);
  });

  it("gives the same generic error for unknown email and wrong password", async () => {
    const u = await passwordUser();
    await expect(authenticatePassword("nobody@bizmastersolutions.lk", PASSWORD, meta)).rejects.toThrow(
      "Email or password is not right.",
    );
    await expect(authenticatePassword(u.email, "wrong password!!", meta)).rejects.toThrow(
      "Email or password is not right.",
    );
  });

  it("locks the account on the 5th failure, alerts admins, and refuses even the right password", async () => {
    const u = await passwordUser();
    const now = new Date("2026-11-27T05:00:00Z");
    for (let i = 0; i < 5; i++) {
      await expect(authenticatePassword(u.email, `wrong-${i}-password`, meta, now)).rejects.toThrow(
        UnauthenticatedError,
      );
    }
    await expect(authenticatePassword(u.email, PASSWORD, meta, now)).rejects.toThrow(RateLimitedError);
    expect(await prisma.domainEvent.count({ where: { type: "security.account_locked", entityId: u.id } })).toBe(1);
    // 15 minutes later it works again.
    const later = new Date(now.getTime() + 15 * 60_000 + 1000);
    expect(await authenticatePassword(u.email, PASSWORD, meta, later)).toBe(u.id);
  });

  it("rate-limits one network hammering many accounts", async () => {
    const now = new Date();
    await prisma.loginAttempt.createMany({
      data: Array.from({ length: IP_ATTEMPT_LIMIT }, (_, i) => ({
        email: `x${i}@x.lk`,
        ip: meta.ip,
        kind: "password" as const,
        success: false,
      })),
    });
    const u = await passwordUser();
    await expect(authenticatePassword(u.email, PASSWORD, meta, now)).rejects.toThrow(/Too many attempts/);
  });

  it("refuses deactivated users and users without a password", async () => {
    const u = await passwordUser();
    await prisma.user.update({ where: { id: u.id }, data: { status: "deactivated" } });
    await expect(authenticatePassword(u.email, PASSWORD, meta)).rejects.toThrow(UnauthenticatedError);
    const sso = await createUser(["sales"]);
    await expect(authenticatePassword(sso.email, PASSWORD, meta)).rejects.toThrow(UnauthenticatedError);
  });
});

describe("11.4 Google Workspace SSO — invite-only, company domain", () => {
  const profile = (email: string, over: Partial<Parameters<typeof authenticateGoogle>[0]> = {}) => ({
    email,
    sub: "google-sub-1",
    emailVerified: true,
    hostedDomain: "bizmastersolutions.lk",
    ...over,
  });

  it("signs in an invited user and links the Google subject", async () => {
    const u = await createUser(["sales"]);
    expect(await authenticateGoogle(profile(u.email), meta)).toBe(u.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).googleSub).toBe("google-sub-1");
  });

  it("refuses other domains, unverified emails, uninvited users and a changed subject", async () => {
    const u = await createUser(["sales"]);
    expect(await authenticateGoogle(profile("someone@gmail.com", { hostedDomain: null }), meta)).toBeNull();
    expect(await authenticateGoogle(profile(u.email, { emailVerified: false }), meta)).toBeNull();
    expect(await authenticateGoogle(profile("stranger@bizmastersolutions.lk"), meta)).toBeNull();
    await authenticateGoogle(profile(u.email), meta);
    expect(await authenticateGoogle(profile(u.email, { sub: "another-sub" }), meta)).toBeNull();
  });

  it("refuses a locked or deactivated user", async () => {
    const u = await createUser(["sales"]);
    await prisma.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() + 60_000) } });
    expect(await authenticateGoogle(profile(u.email), meta)).toBeNull();
    await prisma.user.update({ where: { id: u.id }, data: { lockedUntil: null, status: "deactivated" } });
    expect(await authenticateGoogle(profile(u.email), meta)).toBeNull();
  });
});

describe("11.4 sessions — 8 h absolute, 60 min idle, revocable", () => {
  it("creates an audited session and validates it", async () => {
    const u = await createUser(["sales"]);
    const id = await createSession(u.id, "password", meta);
    const res = await validateSession(id, meta);
    expect(res.ok).toBe(true);
    expect(await auditEntries({ action: "auth.login", entityId: u.id })).toHaveLength(1);
  });

  it("expires after 60 idle minutes", async () => {
    const u = await createUser(["sales"]);
    const t0 = new Date("2026-11-27T04:00:00Z");
    const id = await createSession(u.id, "password", meta, t0);
    expect((await validateSession(id, meta, new Date(t0.getTime() + SESSION_IDLE_MS - 1000))).ok).toBe(true);
    const idle = await validateSession(id, meta, new Date(t0.getTime() + 2 * SESSION_IDLE_MS + 5000));
    expect(idle).toEqual({ ok: false, problem: "idle" });
  });

  it("expires after 8 hours even when active", async () => {
    const u = await createUser(["sales"]);
    const t0 = new Date("2026-11-27T02:00:00Z");
    const id = await createSession(u.id, "password", meta, t0);
    // Stay active every 50 minutes.
    for (let m = 50; m < 8 * 60; m += 50) await validateSession(id, meta, new Date(t0.getTime() + m * 60_000));
    expect(await validateSession(id, meta, new Date(t0.getTime() + SESSION_ABSOLUTE_MS + 1000))).toEqual({
      ok: false,
      problem: "expired",
    });
  });

  it("ends on revoke and on deactivation", async () => {
    const u = await createUser(["sales"]);
    const a = await createSession(u.id, "password", meta);
    await revokeSession(a, "signed out");
    expect(await validateSession(a, meta)).toEqual({ ok: false, problem: "revoked" });
    const b = await createSession(u.id, "password", meta);
    await prisma.user.update({ where: { id: u.id }, data: { status: "deactivated" } });
    expect(await validateSession(b, meta)).toEqual({ ok: false, problem: "user_inactive" });
    expect(await validateSession(null, meta)).toEqual({ ok: false, problem: "missing" });
    expect(await validateSession("nope", meta)).toEqual({ ok: false, problem: "missing" });
  });

  it("alerts when the same account is signed in from two networks", async () => {
    const u = await createUser(["sales"]);
    const alerts = () => prisma.domainEvent.count({ where: { type: "security.concurrent_login", entityId: u.id } });
    // Two sessions from the same network (office laptop + phone on office Wi-Fi) → no alert.
    await createSession(u.id, "password", { ip: "203.0.113.7", userAgent: "a" });
    await createSession(u.id, "password", { ip: "203.0.99.1", userAgent: "b" });
    expect(await alerts()).toBe(0);
    // A third from another network while those are active → alert.
    await createSession(u.id, "password", { ip: "198.51.100.9", userAgent: "c" });
    expect(await alerts()).toBe(1);
  });

  it("derives coarse networks", () => {
    expect(networkOf("203.0.113.7")).toBe("203.0");
    expect(networkOf("::ffff:10.1.2.3")).toBe("10.1");
    expect(networkOf("127.0.0.1")).toBeNull();
    expect(networkOf("::1")).toBeNull();
    expect(networkOf("2001:db8:85a3::1")).toBe("2001:db8:85a3");
    expect(networkOf(null)).toBeNull();
    expect(networkOf("garbage")).toBeNull();
  });
});

describe("11.4 mandatory TOTP — enrolment, verification, replay, backup codes", () => {
  it("enrols: QR secret → confirm code → 10 backup codes, session verified", async () => {
    const u = await createUser(["sales"]);
    const actor = await preTwoFactorActor(u.id);
    const { secret, uri } = await beginTotpEnrollment(actor);
    expect(uri).toContain(encodeURIComponent(u.email));
    // Resuming returns the same secret (page refresh does not invalidate the scanned QR).
    expect((await beginTotpEnrollment(actor)).secret).toBe(secret);

    const codes = await confirmTotpEnrollment(actor, totp(secret));
    expect(codes).toHaveLength(10);
    const session = await prisma.session.findUniqueOrThrow({ where: { id: actor.sessionId! } });
    expect(session.twoFactorVerifiedAt).not.toBeNull();
    await expect(beginTotpEnrollment(actor)).rejects.toThrow(/already set up/);
  });

  it("stores the secret encrypted, never in plain text", async () => {
    const u = await createUser(["sales"]);
    const { secret } = await beginTotpEnrollment(await preTwoFactorActor(u.id));
    const row = await prisma.twoFactorSecret.findUniqueOrThrow({ where: { userId: u.id } });
    expect(row.secretEncrypted).not.toContain(secret);
    expect(row.secretEncrypted.startsWith("v1:")).toBe(true);
  });

  it("verifies a login code once — the same code cannot be replayed", async () => {
    const u = await createUser(["sales"]);
    const secret = await enrolTotp(u.id);
    const actor = await preTwoFactorActor(u.id);
    const now = new Date();
    const code = totp(secret, now);
    await verifySecondFactor(actor, code, "login", now);
    const other = await preTwoFactorActor(u.id);
    await expect(verifySecondFactor(other, code, "login", now)).rejects.toThrow(ValidationError);
  });

  it("accepts each backup code once", async () => {
    const u = await createUser(["sales"]);
    const actor = await preTwoFactorActor(u.id);
    const { secret } = await beginTotpEnrollment(actor);
    const codes = await confirmTotpEnrollment(actor, totp(secret));
    const res = await verifySecondFactor(actor, codes[0].toUpperCase(), "step_up");
    expect(res).toEqual({ usedBackupCode: true, backupCodesLeft: 9 });
    await expect(verifySecondFactor(actor, codes[0], "step_up")).rejects.toThrow(ValidationError);
  });

  it("locks the account after 5 wrong codes and ends its sessions", async () => {
    const u = await createUser(["sales"]);
    await enrolTotp(u.id);
    const actor = await preTwoFactorActor(u.id);
    const now = new Date();
    for (let i = 0; i < 4; i++)
      await expect(verifySecondFactor(actor, "000000", "login", now)).rejects.toThrow(ValidationError);
    await expect(verifySecondFactor(actor, "000000", "login", now)).rejects.toThrow(RateLimitedError);
    expect(await validateSession(actor.sessionId, meta)).toEqual({ ok: false, problem: "revoked" });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(user.lockedUntil!.getTime()).toBeGreaterThan(now.getTime());
  });

  it("requires enrolment before verification and a session for everything", async () => {
    const u = await createUser(["sales"]);
    const actor = await preTwoFactorActor(u.id);
    await expect(verifySecondFactor(actor, "123456", "login")).rejects.toThrow(/Set up two-factor/);
    await expect(confirmTotpEnrollment(actor, "123456")).rejects.toThrow(/Start the set-up/);
    const noSession = await loadActor(prisma, u.id);
    await expect(beginTotpEnrollment(noSession!)).rejects.toThrow(UnauthenticatedError);
  });

  it("regenerating backup codes needs step-up and replaces the old set", async () => {
    const u = await createUser(["sales"]);
    await enrolTotp(u.id);
    await expect(regenerateBackupCodes(await actorFor(u.id, { verifiedAgoMs: 30 * 60_000 }))).rejects.toThrow(
      StepUpRequiredError,
    );
    const codes = await regenerateBackupCodes(await actorFor(u.id));
    expect(codes).toHaveLength(10);
    expect(await prisma.backupCode.count({ where: { userId: u.id } })).toBe(10);
  });
});

describe("account self-service", () => {
  it("changes the password, ends other sessions, keeps this one", async () => {
    const u = await passwordUser();
    const other = await createSession(u.id, "password", meta);
    const actor = await actorFor(u.id);
    await expect(changeOwnPassword(actor, "wrong current", "another long passphrase")).rejects.toThrow(
      /current password/,
    );
    await expect(changeOwnPassword(actor, PASSWORD, "short")).rejects.toThrow(/12/);
    await changeOwnPassword(actor, PASSWORD, "another long passphrase");
    expect(await validateSession(other, meta)).toEqual({ ok: false, problem: "revoked" });
    expect((await validateSession(actor.sessionId, meta)).ok).toBe(true);
    expect(await authenticatePassword(u.email, "another long passphrase", meta)).toBe(u.id);
  });

  it("persists the theme per user (4.2) and manages own sessions", async () => {
    const u = await createUser(["sales"]);
    const actor = await actorFor(u.id);
    await setOwnTheme(actor, "dark");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).theme).toBe("dark");
    await createSession(u.id, "password", meta);
    expect((await listOwnSessions(actor)).length).toBe(2);
    expect(await signOutOtherSessions(actor)).toBe(1);
    expect((await listOwnSessions(actor)).length).toBe(1);
  });
});
