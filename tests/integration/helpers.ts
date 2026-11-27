/**
 * Integration test helpers: reset the database to seeded reference data,
 * create users in roles, and build signed-in actors with a verified session.
 */
import { prisma } from "@/server/db";
import { loadActor, type UserActor } from "@/server/policies/actor";
import type { RoleKey } from "@/server/policies/matrix";
import { encryptField } from "@/server/security/crypto";
import { generateTotpSecret } from "@/server/security/totp";
import { seedReference } from "../../prisma/seed";

const TABLES = [
  "NotificationDelivery",
  "Notification",
  "NotificationPreference",
  "DomainEvent",
  "ApprovalRequest",
  "ApprovalRule",
  "Delegation",
  "BackupCode",
  "TwoFactorSecret",
  "Session",
  "LoginAttempt",
  "RoleAssignment",
  "Permission",
  "Role",
  "User",
  "Setting",
  "Holiday",
  "NumberSequence",
  "BusinessUnit",
  "AuditLog",
];

/** Truncate everything (the audit trigger is bypassed for tests only) and re-seed reference data. */
export async function resetDb(): Promise<void> {
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
    prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`),
  ]);
  await seedReference(prisma);
}

let counter = 0;

export async function createUser(
  roleKeys: RoleKey[],
  opts: { name?: string; email?: string; passwordHash?: string | null } = {},
) {
  counter++;
  const roles = await prisma.role.findMany({ where: { key: { in: roleKeys } } });
  return prisma.user.create({
    data: {
      email: opts.email ?? `user${counter}-${roleKeys.join("-")}@bizmastersolutions.lk`,
      name: opts.name ?? `Test ${roleKeys.join("/")} ${counter}`,
      passwordHash: opts.passwordHash ?? null,
      roles: { create: roles.map((r) => ({ roleId: r.id })) },
    },
  });
}

/** A signed-in actor with a live session; 2FA verified `verifiedAgoMs` ago (default: just now). */
export async function actorFor(
  userId: string,
  opts: { verifiedAgoMs?: number | null; now?: Date } = {},
): Promise<UserActor> {
  const now = opts.now ?? new Date();
  const verifiedAt = opts.verifiedAgoMs === null ? null : new Date(now.getTime() - (opts.verifiedAgoMs ?? 0));
  const session = await prisma.session.create({
    data: {
      userId,
      expiresAt: new Date(now.getTime() + 8 * 3600_000),
      createdAt: now,
      lastSeenAt: now,
      twoFactorVerifiedAt: verifiedAt,
      stepUpAt: verifiedAt,
      ip: "203.0.113.10",
      userAgent: "vitest",
    },
  });
  const actor = await loadActor(prisma, userId, {
    sessionId: session.id,
    twoFactorVerifiedAt: verifiedAt,
    stepUpAt: verifiedAt,
    ip: session.ip,
    userAgent: session.userAgent,
  });
  if (!actor) throw new Error("user is not active");
  return actor;
}

export async function userWithActor(roleKeys: RoleKey[], opts: Parameters<typeof actorFor>[1] = {}) {
  const user = await createUser(roleKeys);
  return { user, actor: await actorFor(user.id, opts) };
}

/** Give a user a confirmed TOTP secret; returns the plain secret. */
export async function enrolTotp(userId: string): Promise<string> {
  const secret = generateTotpSecret();
  await prisma.twoFactorSecret.create({
    data: { userId, secretEncrypted: encryptField(secret), confirmedAt: new Date() },
  });
  return secret;
}

export async function auditEntries(where: { action?: string; entityId?: string; outcome?: "success" | "denied" } = {}) {
  return prisma.auditLog.findMany({ where, orderBy: { seq: "asc" } });
}
