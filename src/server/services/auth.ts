/**
 * Authentication & sessions (11.4). Framework-agnostic: Auth.js (src/auth.ts)
 * calls these for credentials, Google SSO and session creation; every request
 * then validates the server-side Session here.
 *
 *  • individual logins only, invite-only (no self sign-up), one email = one user
 *  • lockout after 5 failures for 15 min; per-IP rate limit
 *  • session timeout 8 h absolute, 60 min idle; revocable
 *  • mandatory TOTP 2FA with backup codes; step-up within 15 min for sensitive actions
 *  • concurrent sign-ins from different networks → security alert
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { RateLimitedError, UnauthenticatedError, ValidationError } from "@/server/errors";
import { requireHuman, requireStepUp } from "@/server/policies/access";
import { ACTOR_INCLUDE, actorFromUser, type Actor, type UserActor } from "@/server/policies/actor";
import { logger } from "@/server/logger";
import { decryptField, encryptField } from "@/server/security/crypto";
import {
  generateBackupCodes,
  hashSecret,
  normalizeBackupCode,
  passwordProblem,
  verifySecret,
} from "@/server/security/password";
import { generateTotpSecret, otpauthUri, verifyTotp } from "@/server/security/totp";

export const SESSION_ABSOLUTE_MS = 8 * 3600_000;
export const SESSION_IDLE_MS = 60 * 60_000;
export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_MS = 15 * 60_000;
/** Per-IP ceiling across all accounts in the lockout window (credential stuffing). */
export const IP_ATTEMPT_LIMIT = 30;
const TOUCH_EVERY_MS = 60_000;

/** Same cost as a real verification, so unknown emails can't be told apart by timing. */
const DUMMY_HASH = hashSecret("timing-equaliser-not-a-real-password");

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Coarse network of an IP: IPv4 /16, IPv6 /48. Null for loopback/unknown. */
export function networkOf(ip: string | null): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    if (v4.startsWith("127.")) return null;
    return v4.split(".").slice(0, 2).join(".");
  }
  if (ip === "::1") return null;
  if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":").toLowerCase();
  return null;
}

async function recordAttempt(
  email: string,
  meta: RequestMeta,
  kind: "password" | "google" | "totp",
  success: boolean,
  reason?: string,
) {
  await prisma.loginAttempt.create({ data: { email, ip: meta.ip, kind, success, reason } });
}

async function ipRateLimited(ip: string | null, now: Date): Promise<boolean> {
  if (!ip) return false;
  const n = await prisma.loginAttempt.count({
    where: { ip, success: false, createdAt: { gte: new Date(now.getTime() - LOCKOUT_MS) } },
  });
  return n >= IP_ATTEMPT_LIMIT;
}

async function registerFailure(userId: string, email: string, meta: RequestMeta, now: Date) {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { failedLoginCount: { increment: 1 } },
    select: { failedLoginCount: true },
  });
  if (user.failedLoginCount >= LOCKOUT_THRESHOLD) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { lockedUntil: new Date(now.getTime() + LOCKOUT_MS), failedLoginCount: 0 },
      });
      await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: "account locked" },
      });
      await writeAudit(tx, {
        actor: null,
        action: "auth.locked",
        entityType: "User",
        entityId: userId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        meta: { email, minutes: LOCKOUT_MS / 60_000 },
      });
      await emitEvent(tx, {
        type: "security.account_locked",
        entityType: "User",
        entityId: userId,
        actor: null,
        payload: { email },
      });
    });
  }
}

/** Credentials sign-in. Returns the user id, or throws with a generic message. */
export async function authenticatePassword(
  emailRaw: string,
  password: string,
  meta: RequestMeta,
  now: Date = new Date(),
): Promise<string> {
  const email = normalizeEmail(emailRaw);
  const generic = new UnauthenticatedError("Email or password is not right.");
  if (await ipRateLimited(meta.ip, now)) {
    throw new RateLimitedError("Too many attempts from this network. Try again in 15 minutes.");
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.passwordHash || user.status !== "active") {
    await verifySecret(await DUMMY_HASH, password);
    await recordAttempt(email, meta, "password", false, user ? "inactive or no password" : "unknown email");
    throw generic;
  }
  if (user.lockedUntil && user.lockedUntil > now) {
    await recordAttempt(email, meta, "password", false, "locked");
    throw new RateLimitedError("This account is locked for 15 minutes after too many attempts.");
  }
  if (!(await verifySecret(user.passwordHash, password))) {
    await recordAttempt(email, meta, "password", false, "wrong password");
    await writeAudit(prisma, {
      actor: null,
      action: "auth.login_failed",
      entityType: "User",
      entityId: user.id,
      outcome: "denied",
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    await registerFailure(user.id, email, meta, now);
    throw generic;
  }
  await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } });
  await recordAttempt(email, meta, "password", true);
  return user.id;
}

export interface GoogleProfile {
  email: string;
  sub: string;
  emailVerified: boolean;
  hostedDomain: string | null;
}

/**
 * Google Workspace SSO: only verified accounts of the company domain, and only
 * users an admin has invited (one email = one user). Links the Google subject
 * on first use; a different subject for the same email is refused.
 */
export async function authenticateGoogle(
  profile: GoogleProfile,
  meta: RequestMeta,
  allowedDomain: string | undefined = process.env.GOOGLE_WORKSPACE_DOMAIN,
  now: Date = new Date(),
): Promise<string | null> {
  const email = normalizeEmail(profile.email);
  const domain = allowedDomain?.toLowerCase();
  const fail = async (reason: string) => {
    await recordAttempt(email, meta, "google", false, reason);
    return null;
  };
  if (!profile.emailVerified) return fail("email not verified");
  if (domain && (profile.hostedDomain?.toLowerCase() !== domain || !email.endsWith(`@${domain}`))) {
    return fail("outside workspace domain");
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.status !== "active") return fail(user ? "deactivated" : "not invited");
  if (user.lockedUntil && user.lockedUntil > now) return fail("locked");
  if (user.googleSub && user.googleSub !== profile.sub) return fail("google subject mismatch");
  if (!user.googleSub) await prisma.user.update({ where: { id: user.id }, data: { googleSub: profile.sub } });
  await recordAttempt(email, meta, "google", true);
  return user.id;
}

/** Create the server-side session after a successful first factor. */
export async function createSession(
  userId: string,
  method: "password" | "google",
  meta: RequestMeta,
  now: Date = new Date(),
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const session = await tx.session.create({
      data: {
        userId,
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 500) ?? null,
        expiresAt: new Date(now.getTime() + SESSION_ABSOLUTE_MS),
        createdAt: now,
        lastSeenAt: now,
      },
    });
    const user = await tx.user.update({
      where: { id: userId },
      data: { lastLoginAt: now, lastLoginIp: meta.ip },
      select: { email: true },
    });
    await writeAudit(tx, {
      actor: null,
      action: "auth.login",
      entityType: "User",
      entityId: userId,
      ip: meta.ip,
      userAgent: meta.userAgent,
      meta: { method, sessionId: session.id },
    });

    // 11.4: simultaneous sign-ins from distant networks → alert.
    const net = networkOf(meta.ip);
    if (net) {
      const others = await tx.session.findMany({
        where: {
          userId,
          id: { not: session.id },
          revokedAt: null,
          expiresAt: { gt: now },
          lastSeenAt: { gt: new Date(now.getTime() - SESSION_IDLE_MS) },
        },
        select: { ip: true },
      });
      const otherNets = others.map((o) => networkOf(o.ip)).filter((n): n is string => !!n && n !== net);
      if (otherNets.length) {
        await writeAudit(tx, {
          actor: null,
          action: "security.concurrent_login",
          entityType: "User",
          entityId: userId,
          ip: meta.ip,
          userAgent: meta.userAgent,
          meta: { networks: [net, ...new Set(otherNets)] },
        });
        await emitEvent(tx, {
          type: "security.concurrent_login",
          entityType: "User",
          entityId: userId,
          actor: null,
          payload: { email: user.email },
        });
      }
    }
    return session.id;
  });
}

export type SessionProblem = "missing" | "revoked" | "expired" | "idle" | "user_inactive";

export type SessionResult =
  | { ok: true; actor: UserActor; twoFactorEnrolled: boolean; mustChangePassword: boolean }
  | { ok: false; problem: SessionProblem };

/** Validate a session on every request; revokes idle/expired sessions. */
export async function validateSession(
  sessionId: string | null | undefined,
  meta: RequestMeta = { ip: null, userAgent: null },
  now: Date = new Date(),
): Promise<SessionResult> {
  if (!sessionId) return { ok: false, problem: "missing" };
  // Session, user, roles, permissions and 2FA state in one round trip — this runs on every request.
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { user: { include: { ...ACTOR_INCLUDE, twoFactor: { select: { confirmedAt: true } } } } },
  });
  if (!session) return { ok: false, problem: "missing" };
  if (session.revokedAt) return { ok: false, problem: "revoked" };
  const revoke = async (reason: SessionProblem) => {
    await prisma.session.update({ where: { id: session.id }, data: { revokedAt: now, revokedReason: reason } });
    return { ok: false as const, problem: reason };
  };
  if (session.user.status !== "active") return revoke("user_inactive");
  if (session.expiresAt <= now) return revoke("expired");
  if (now.getTime() - session.lastSeenAt.getTime() > SESSION_IDLE_MS) return revoke("idle");

  if (now.getTime() - session.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    // Idle-timeout bookkeeping only (at most once a minute): the request doesn't wait for it, and a
    // lost touch just means the next request touches again.
    prisma.session
      .update({ where: { id: session.id }, data: { lastSeenAt: now } })
      .catch((err: unknown) => logger.warn({ err }, "session touch failed"));
  }
  const actor = actorFromUser(session.user, {
    sessionId: session.id,
    twoFactorVerifiedAt: session.twoFactorVerifiedAt,
    stepUpAt: session.stepUpAt,
    ip: meta.ip ?? session.ip,
    userAgent: meta.userAgent ?? session.userAgent,
  });
  if (!actor) return revoke("user_inactive");
  return {
    ok: true,
    actor,
    twoFactorEnrolled: !!session.user.twoFactor?.confirmedAt,
    mustChangePassword: session.user.mustChangePassword,
  };
}

export async function revokeSession(sessionId: string, reason: string, now: Date = new Date()): Promise<void> {
  const s = await prisma.session.findUnique({ where: { id: sessionId } });
  if (!s || s.revokedAt) return;
  await prisma.$transaction(async (tx) => {
    await tx.session.update({ where: { id: sessionId }, data: { revokedAt: now, revokedReason: reason } });
    await writeAudit(tx, {
      actor: null,
      action: "auth.logout",
      entityType: "User",
      entityId: s.userId,
      meta: { sessionId, reason },
    });
  });
}

// ─── Two-factor (TOTP) ───────────────────────────────────────────────────────

function needSession(actor: UserActor): string {
  if (!actor.sessionId) throw new UnauthenticatedError();
  return actor.sessionId;
}

/** Start (or resume) enrolment — the secret is stored encrypted, unconfirmed. */
export async function beginTotpEnrollment(actor: Actor): Promise<{ secret: string; uri: string }> {
  const user = await requireHuman(actor, { action: "2fa.begin", entityType: "User" });
  needSession(user);
  const existing = await prisma.twoFactorSecret.findUnique({ where: { userId: user.userId } });
  if (existing?.confirmedAt) throw new ValidationError("Two-factor authentication is already set up.");
  let secret: string;
  if (existing) {
    secret = decryptField(existing.secretEncrypted);
  } else {
    secret = generateTotpSecret();
    await prisma.twoFactorSecret.create({ data: { userId: user.userId, secretEncrypted: encryptField(secret) } });
  }
  return { secret, uri: otpauthUri(secret, user.email) };
}

async function failSecondFactor(user: UserActor, now: Date): Promise<never> {
  await recordAttempt(user.email, user, "totp", false, "wrong code");
  const recent = await prisma.loginAttempt.count({
    where: {
      email: user.email,
      kind: "totp",
      success: false,
      createdAt: { gte: new Date(now.getTime() - LOCKOUT_MS) },
    },
  });
  if (recent >= LOCKOUT_THRESHOLD) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.userId }, data: { lockedUntil: new Date(now.getTime() + LOCKOUT_MS) } });
      await tx.session.updateMany({
        where: { userId: user.userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: "2fa lockout" },
      });
      await writeAudit(tx, {
        actor: user,
        action: "auth.locked",
        entityType: "User",
        entityId: user.userId,
        meta: { factor: "totp" },
      });
      await emitEvent(tx, {
        type: "security.account_locked",
        entityType: "User",
        entityId: user.userId,
        actor: user,
        payload: { email: user.email },
      });
    });
    throw new RateLimitedError("Too many wrong codes. The account is locked for 15 minutes.");
  }
  throw new ValidationError("That code is not right. Check your authenticator app and try again.");
}

async function checkTotp(userId: string, code: string, now: Date): Promise<boolean> {
  const tf = await prisma.twoFactorSecret.findUnique({ where: { userId } });
  if (!tf) return false;
  const step = verifyTotp(decryptField(tf.secretEncrypted), code, now);
  if (step === null || BigInt(step) <= tf.lastUsedStep) return false;
  // Conditional update: two concurrent submissions of one code can't both win.
  const res = await prisma.twoFactorSecret.updateMany({
    where: { userId, lastUsedStep: { lt: BigInt(step) } },
    data: { lastUsedStep: BigInt(step) },
  });
  return res.count === 1;
}

/** Finish enrolment. Returns 10 backup codes — shown once, stored hashed. */
export async function confirmTotpEnrollment(actor: Actor, code: string, now: Date = new Date()): Promise<string[]> {
  const user = await requireHuman(actor, { action: "2fa.confirm", entityType: "User" });
  const sessionId = needSession(user);
  const tf = await prisma.twoFactorSecret.findUnique({ where: { userId: user.userId } });
  if (!tf) throw new ValidationError("Start the set-up again.");
  if (tf.confirmedAt) throw new ValidationError("Two-factor authentication is already set up.");
  if (!(await checkTotp(user.userId, code, now))) return failSecondFactor(user, now);

  const codes = generateBackupCodes();
  const hashes = await Promise.all(codes.map((c) => hashSecret(normalizeBackupCode(c))));
  await prisma.$transaction(async (tx) => {
    await tx.twoFactorSecret.update({ where: { userId: user.userId }, data: { confirmedAt: now } });
    await tx.backupCode.deleteMany({ where: { userId: user.userId } });
    await tx.backupCode.createMany({ data: hashes.map((codeHash) => ({ userId: user.userId, codeHash })) });
    await tx.session.update({ where: { id: sessionId }, data: { twoFactorVerifiedAt: now, stepUpAt: now } });
    await writeAudit(tx, { actor: user, action: "2fa.enrolled", entityType: "User", entityId: user.userId });
  });
  await recordAttempt(user.email, user, "totp", true);
  return codes;
}

/**
 * Verify the second factor — at sign-in (`login`) or to re-confirm a
 * sensitive action (`step_up`). Accepts a TOTP code or an unused backup code.
 */
export async function verifySecondFactor(
  actor: Actor,
  code: string,
  purpose: "login" | "step_up",
  now: Date = new Date(),
): Promise<{ usedBackupCode: boolean; backupCodesLeft: number }> {
  const user = await requireHuman(actor, { action: `2fa.${purpose}`, entityType: "User" });
  const sessionId = needSession(user);
  const tf = await prisma.twoFactorSecret.findUnique({ where: { userId: user.userId } });
  if (!tf?.confirmedAt) throw new ValidationError("Set up two-factor authentication first.");
  const locked = await prisma.user.findUnique({ where: { id: user.userId }, select: { lockedUntil: true } });
  if (locked?.lockedUntil && locked.lockedUntil > now) {
    throw new RateLimitedError("This account is locked for 15 minutes after too many attempts.");
  }

  const trimmed = code.trim();
  let usedBackupCode = false;
  let ok = false;
  if (/^\d{3}\s?\d{3}$/.test(trimmed)) {
    ok = await checkTotp(user.userId, trimmed, now);
  } else {
    const candidates = await prisma.backupCode.findMany({ where: { userId: user.userId, usedAt: null } });
    const normalized = normalizeBackupCode(trimmed);
    for (const c of candidates) {
      if (await verifySecret(c.codeHash, normalized)) {
        const res = await prisma.backupCode.updateMany({ where: { id: c.id, usedAt: null }, data: { usedAt: now } });
        ok = res.count === 1;
        usedBackupCode = ok;
        break;
      }
    }
  }
  if (!ok) return failSecondFactor(user, now);

  await prisma.$transaction(async (tx) => {
    await tx.session.update({
      where: { id: sessionId },
      data: purpose === "login" ? { twoFactorVerifiedAt: now, stepUpAt: now } : { stepUpAt: now },
    });
    await writeAudit(tx, {
      actor: user,
      action: `2fa.verified.${purpose}`,
      entityType: "User",
      entityId: user.userId,
      meta: { backupCode: usedBackupCode },
    });
  });
  await recordAttempt(user.email, user, "totp", true);
  const backupCodesLeft = await prisma.backupCode.count({ where: { userId: user.userId, usedAt: null } });
  return { usedBackupCode, backupCodesLeft };
}

export async function regenerateBackupCodes(actor: Actor, now: Date = new Date()): Promise<string[]> {
  const user = await requireHuman(actor, { action: "2fa.backup_codes", entityType: "User" });
  requireStepUp(user, now);
  const codes = generateBackupCodes();
  const hashes = await Promise.all(codes.map((c) => hashSecret(normalizeBackupCode(c))));
  await prisma.$transaction(async (tx) => {
    await tx.backupCode.deleteMany({ where: { userId: user.userId } });
    await tx.backupCode.createMany({ data: hashes.map((codeHash) => ({ userId: user.userId, codeHash })) });
    await writeAudit(tx, {
      actor: user,
      action: "2fa.backup_codes_regenerated",
      entityType: "User",
      entityId: user.userId,
    });
  });
  return codes;
}

// ─── Account self-service ────────────────────────────────────────────────────

export async function changeOwnPassword(actor: Actor, current: string, next: string, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "password.change", entityType: "User" });
  const row = await prisma.user.findUniqueOrThrow({ where: { id: user.userId } });
  if (row.passwordHash && !(await verifySecret(row.passwordHash, current))) {
    throw new ValidationError("Your current password is not right.", { current: "Not right" });
  }
  const problem = passwordProblem(next, row.email);
  if (problem) throw new ValidationError(problem, { next: problem });
  const passwordHash = await hashSecret(next);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.userId },
      data: { passwordHash, mustChangePassword: false, version: { increment: 1 } },
    });
    // Other sessions end; this one continues.
    await tx.session.updateMany({
      where: { userId: user.userId, revokedAt: null, id: { not: user.sessionId ?? "" } },
      data: { revokedAt: now, revokedReason: "password changed" },
    });
    await writeAudit(tx, { actor: user, action: "password.change", entityType: "User", entityId: user.userId });
  });
}

export async function setOwnTheme(actor: Actor, theme: "light" | "dark") {
  const user = await requireHuman(actor, { action: "theme.update", entityType: "User" });
  await prisma.user.update({ where: { id: user.userId }, data: { theme } });
}

export async function listOwnSessions(actor: Actor, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "session.list", entityType: "Session" });
  return prisma.session.findMany({
    where: { userId: user.userId, revokedAt: null, expiresAt: { gt: now } },
    orderBy: { lastSeenAt: "desc" },
    select: { id: true, createdAt: true, lastSeenAt: true, ip: true, userAgent: true },
  });
}

export async function signOutOtherSessions(actor: Actor, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "session.revoke_others", entityType: "Session" });
  const res = await prisma.session.updateMany({
    where: { userId: user.userId, revokedAt: null, id: { not: user.sessionId ?? "" } },
    data: { revokedAt: now, revokedReason: "signed out by user" },
  });
  await writeAudit(prisma, {
    actor: user,
    action: "session.revoke_others",
    entityType: "User",
    entityId: user.userId,
    meta: { count: res.count },
  });
  return res.count;
}
