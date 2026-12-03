/**
 * User administration (11.3, 11.4).
 *
 *  • invite-only, individual accounts; Admin/Ops may invite non-admin roles
 *  • role changes are Owner-only, need step-up, apply on the next request (SEC-S3)
 *  • "two admins so no single point of failure": demoting or deactivating an
 *    admin is blocked when it would leave fewer than two (SEC-S2), and there
 *    is always at least one active Owner
 */
import { z } from "zod";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireOwner, requireStepUp } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { crmPeople } from "@/server/policies/crm-scope";
import { ROLES, ROLE_KEYS, type RoleKey } from "@/server/policies/matrix";
import { hashSecret, passwordProblem } from "@/server/security/password";
import { normalizeEmail } from "@/server/services/auth";

export const MIN_ACTIVE_ADMINS = 2;
const ADMIN_ROLE_KEYS: ReadonlySet<RoleKey> = new Set(ROLES.filter((r) => r.isAdmin).map((r) => r.key));

const VIEW = { action: "user.list", entityType: "User" };

export async function listUsers(actor: Actor) {
  await requireArea(actor, "admin", "limited", VIEW);
  return prisma.user
    .findMany({
      orderBy: [{ status: "asc" }, { name: "asc" }],
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        lastLoginAt: true,
        lockedUntil: true,
        googleSub: true,
        passwordHash: true,
        version: true,
        createdAt: true,
        roles: { select: { role: { select: { key: true, name: true } } } },
        twoFactor: { select: { confirmedAt: true } },
        _count: { select: { sessions: { where: { revokedAt: null } } } },
      },
    })
    .then((users) =>
      users.map(({ passwordHash, googleSub, ...u }) => ({
        ...u,
        hasPassword: !!passwordHash,
        hasGoogle: !!googleSub,
        roleKeys: u.roles.map((r) => r.role.key as RoleKey),
        twoFactorEnrolled: !!u.twoFactor?.confirmedAt,
      })),
    );
}

export async function countActiveAdmins(db: Tx | typeof prisma = prisma): Promise<number> {
  return db.user.count({ where: { status: "active", roles: { some: { role: { isAdmin: true } } } } });
}

async function countActiveOwners(db: Tx): Promise<number> {
  return db.user.count({ where: { status: "active", roles: { some: { role: { key: "owner" } } } } });
}

/** Admin health for /admin: fewer than two admins shows a banner (11.4). */
export async function adminHealth(actor: Actor, now: Date = new Date()) {
  await requireArea(actor, "admin", "limited", { action: "admin.health", entityType: "User" });
  const [activeAdmins, activeUsers, withoutTwoFactor, locked, emailsSkipped, deadEvents] = await Promise.all([
    countActiveAdmins(),
    prisma.user.count({ where: { status: "active" } }),
    prisma.user.count({ where: { status: "active", OR: [{ twoFactor: null }, { twoFactor: { confirmedAt: null } }] } }),
    prisma.user.count({ where: { lockedUntil: { gt: now } } }),
    prisma.notificationDelivery.count({
      where: { status: "skipped", createdAt: { gte: new Date(now.getTime() - 7 * 86400_000) } },
    }),
    prisma.domainEvent.count({ where: { deadAt: { not: null } } }),
  ]);
  return {
    activeAdmins,
    activeUsers,
    withoutTwoFactor,
    locked,
    emailsSkipped,
    deadEvents,
    minAdmins: MIN_ACTIVE_ADMINS,
  };
}

/** SEC-S2 guard: would this change leave fewer than two active admins or no Owner? */
async function assertAdminCoverage(tx: Tx, userId: string, nextRoleKeys: RoleKey[] | null) {
  const target = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { status: true, roles: { select: { role: { select: { key: true, isAdmin: true } } } } },
  });
  if (target.status !== "active") return;
  const isAdminNow = target.roles.some((r) => r.role.isAdmin);
  const isOwnerNow = target.roles.some((r) => r.role.key === "owner");
  const adminAfter = nextRoleKeys ? nextRoleKeys.some((k) => ADMIN_ROLE_KEYS.has(k)) : false;
  const ownerAfter = nextRoleKeys ? nextRoleKeys.includes("owner") : false;

  if (isAdminNow && !adminAfter && (await countActiveAdmins(tx)) <= MIN_ACTIVE_ADMINS) {
    throw new ValidationError(
      `Blocked: BIZmaster OS needs at least ${MIN_ACTIVE_ADMINS} active admins so there is no single point of failure. Add another admin first.`,
    );
  }
  if (isOwnerNow && !ownerAfter && (await countActiveOwners(tx)) <= 1) {
    throw new ValidationError("Blocked: this is the last active Owner. Make someone else an Owner first.");
  }
}

const roleKeysSchema = z.array(z.enum(ROLE_KEYS)).min(1, "Pick at least one role").max(ROLE_KEYS.length);

export const createUserInput = z.object({
  email: z.string().trim().email("Enter a valid email"),
  name: z.string().trim().min(2, "Enter the person's name").max(120),
  roleKeys: roleKeysSchema,
  temporaryPassword: z.string().optional(),
});

/** Invite a user. Google SSO is the primary sign-in; a temporary password is the fallback. */
export async function createUser(actor: Actor, raw: z.input<typeof createUserInput>, now: Date = new Date()) {
  const ctx = { action: "user.create", entityType: "User" };
  const admin = await requireHuman(actor, ctx);
  await requireArea(actor, "admin", "limited", ctx);
  requireStepUp(admin, now);
  const parsed = createUserInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid user");
  const input = parsed.data;
  const email = normalizeEmail(input.email);
  if (!admin.isOwner && input.roleKeys.some((k) => ADMIN_ROLE_KEYS.has(k))) {
    await writeAudit(prisma, {
      ...ctx,
      actor,
      outcome: "denied",
      meta: { reason: "only an Owner grants admin roles" },
    });
    throw new ForbiddenError("Only an Owner can give someone an Owner or Admin role.");
  }
  let passwordHash: string | null = null;
  if (input.temporaryPassword) {
    const problem = passwordProblem(input.temporaryPassword, email);
    if (problem) throw new ValidationError(problem, { temporaryPassword: problem });
    passwordHash = await hashSecret(input.temporaryPassword);
  }

  return prisma.$transaction(async (tx) => {
    if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new ValidationError("A user with this email already exists — one email, one user.");
    }
    const roles = await tx.role.findMany({ where: { key: { in: input.roleKeys } } });
    const user = await tx.user.create({
      data: {
        email,
        name: input.name,
        passwordHash,
        mustChangePassword: !!passwordHash,
        roles: { create: roles.map((r) => ({ roleId: r.id, grantedById: admin.userId })) },
      },
    });
    await writeAudit(tx, {
      actor,
      action: "user.create",
      entityType: "User",
      entityId: user.id,
      after: { email, name: input.name, roleKeys: input.roleKeys, temporaryPassword: !!passwordHash },
    });
    await emitEvent(tx, { type: "user.created", entityType: "User", entityId: user.id, actor, payload: { email } });
    return user;
  });
}

/** SEC-S3: Owner changes roles; the next request uses the new permissions (actors are loaded per request). */
export async function changeUserRoles(
  actor: Actor,
  userId: string,
  roleKeysRaw: RoleKey[],
  expectedVersion: number,
  now: Date = new Date(),
) {
  const ctx = { action: "user.roles_change", entityType: "User", entityId: userId };
  const owner = await requireOwner(actor, ctx);
  requireStepUp(owner, now);
  if (userId === owner.userId) throw new ValidationError("Ask another Owner to change your own roles.");
  const parsed = roleKeysSchema.safeParse(roleKeysRaw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid roles");
  const roleKeys = [...new Set(parsed.data)];

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } } },
    });
    if (!user) throw new NotFoundError("User not found.");
    if (user.version !== expectedVersion) throw new ConflictError();
    await assertAdminCoverage(tx, userId, roleKeys);

    const before = user.roles.map((r) => r.role.key);
    const roles = await tx.role.findMany({ where: { key: { in: roleKeys } } });
    await tx.roleAssignment.deleteMany({ where: { userId, role: { key: { notIn: roleKeys } } } });
    for (const role of roles) {
      await tx.roleAssignment.upsert({
        where: { userId_roleId: { userId, roleId: role.id } },
        create: { userId, roleId: role.id, grantedById: owner.userId },
        update: {},
      });
    }
    const res = await tx.user.updateMany({
      where: { id: userId, version: expectedVersion },
      data: { version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: "user.roles_change",
      entityType: "User",
      entityId: userId,
      before: { roleKeys: before },
      after: { roleKeys },
    });
    await emitEvent(tx, {
      type: "user.role_changed",
      entityType: "User",
      entityId: userId,
      actor,
      payload: { before, after: roleKeys },
    });
  });
}

export async function deactivateUser(actor: Actor, userId: string, expectedVersion: number, now: Date = new Date()) {
  const ctx = { action: "user.deactivate", entityType: "User", entityId: userId };
  const admin = await requireHuman(actor, ctx);
  await requireArea(actor, "admin", "limited", ctx);
  requireStepUp(admin, now);
  if (userId === admin.userId) throw new ValidationError("You cannot deactivate your own account.");

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, include: { roles: { include: { role: true } } } });
    if (!user) throw new NotFoundError("User not found.");
    if (user.version !== expectedVersion) throw new ConflictError();
    if (user.status === "deactivated") throw new ValidationError("This user is already deactivated.");
    if (!admin.isOwner && user.roles.some((r) => r.role.isAdmin)) {
      throw new ForbiddenError("Only an Owner can deactivate an Owner or Admin.");
    }
    // SEC-S2: deactivating an admin must leave at least two.
    await assertAdminCoverage(tx, userId, null);

    await tx.user.update({
      where: { id: userId },
      data: { status: "deactivated", deactivatedAt: now, version: { increment: 1 } },
    });
    await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, revokedReason: "user deactivated" },
    });
    await writeAudit(tx, {
      actor,
      action: "user.deactivate",
      entityType: "User",
      entityId: userId,
      before: { status: user.status },
      after: { status: "deactivated" },
    });
    await emitEvent(tx, { type: "user.deactivated", entityType: "User", entityId: userId, actor });
  });
}

export async function reactivateUser(actor: Actor, userId: string, expectedVersion: number, now: Date = new Date()) {
  const ctx = { action: "user.reactivate", entityType: "User", entityId: userId };
  const admin = await requireHuman(actor, ctx);
  await requireArea(actor, "admin", "limited", ctx);
  requireStepUp(admin, now);
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, include: { roles: { include: { role: true } } } });
    if (!user) throw new NotFoundError("User not found.");
    if (user.version !== expectedVersion) throw new ConflictError();
    if (user.status === "active") throw new ValidationError("This user is already active.");
    if (!admin.isOwner && user.roles.some((r) => r.role.isAdmin)) {
      throw new ForbiddenError("Only an Owner can reactivate an Owner or Admin.");
    }
    await tx.user.update({
      where: { id: userId },
      data: {
        status: "active",
        deactivatedAt: null,
        failedLoginCount: 0,
        lockedUntil: null,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, { actor, action: "user.reactivate", entityType: "User", entityId: userId });
    await emitEvent(tx, { type: "user.reactivated", entityType: "User", entityId: userId, actor });
  });
}

/** Lost phone: remove the TOTP secret and backup codes; the user enrols again at next sign-in. */
export async function resetTwoFactor(actor: Actor, userId: string, now: Date = new Date()) {
  const ctx = { action: "user.2fa_reset", entityType: "User", entityId: userId };
  const admin = await requireHuman(actor, ctx);
  await requireArea(actor, "admin", "limited", ctx);
  requireStepUp(admin, now);
  if (userId === admin.userId) throw new ValidationError("Ask another admin to reset your own 2FA.");
  return prisma.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id: userId }, include: { roles: { include: { role: true } } } });
    if (!target) throw new NotFoundError("User not found.");
    if (!admin.isOwner && target.roles.some((r) => r.role.isAdmin)) {
      throw new ForbiddenError("Only an Owner can reset an Owner's or Admin's 2FA.");
    }
    await tx.twoFactorSecret.deleteMany({ where: { userId } });
    await tx.backupCode.deleteMany({ where: { userId } });
    await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, revokedReason: "2fa reset" },
    });
    await writeAudit(tx, { actor, action: "user.2fa_reset", entityType: "User", entityId: userId });
    await emitEvent(tx, { type: "user.two_factor_reset", entityType: "User", entityId: userId, actor });
  });
}

export async function unlockUser(actor: Actor, userId: string) {
  const ctx = { action: "user.unlock", entityType: "User", entityId: userId };
  await requireArea(actor, "admin", "limited", ctx);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { lockedUntil: null, failedLoginCount: 0 } });
    await writeAudit(tx, { actor, action: "user.unlock", entityType: "User", entityId: userId });
  });
}

export async function setTemporaryPassword(actor: Actor, userId: string, password: string, now: Date = new Date()) {
  const ctx = { action: "user.password_reset", entityType: "User", entityId: userId };
  const admin = await requireHuman(actor, ctx);
  await requireArea(actor, "admin", "limited", ctx);
  requireStepUp(admin, now);
  const target = await prisma.user.findUnique({
    where: { id: userId },
    include: { roles: { include: { role: true } } },
  });
  if (!target) throw new NotFoundError("User not found.");
  if (!admin.isOwner && target.roles.some((r) => r.role.isAdmin)) {
    throw new ForbiddenError("Only an Owner can reset an Owner's or Admin's password.");
  }
  const problem = passwordProblem(password, target.email);
  if (problem) throw new ValidationError(problem, { password: problem });
  const passwordHash = await hashSecret(password);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash, mustChangePassword: true, version: { increment: 1 } },
    });
    await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, revokedReason: "password reset" },
    });
    await writeAudit(tx, { actor, action: "user.password_reset", entityType: "User", entityId: userId });
  });
}

export async function revokeUserSessions(actor: Actor, userId: string, now: Date = new Date()) {
  const ctx = { action: "user.sessions_revoke", entityType: "User", entityId: userId };
  await requireArea(actor, "admin", "limited", ctx);
  const res = await prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now, revokedReason: "revoked by admin" },
  });
  await writeAudit(prisma, {
    actor,
    action: "user.sessions_revoke",
    entityType: "User",
    entityId: userId,
    meta: { count: res.count },
  });
  return res.count;
}

/** Delegations (5.6): who approves for whom while someone is away. */
export const delegationInput = z
  .object({
    fromUserId: z.string().min(1),
    toUserId: z.string().min(1),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    reason: z.string().trim().min(3).max(200),
  })
  .refine((d) => d.endsAt > d.startsAt, { message: "The end must be after the start", path: ["endsAt"] })
  .refine((d) => d.fromUserId !== d.toUserId, { message: "Pick a different person", path: ["toUserId"] });

export async function createDelegation(actor: Actor, raw: z.input<typeof delegationInput>) {
  const ctx = { action: "delegation.create", entityType: "Delegation" };
  const user = await requireHuman(actor, ctx);
  const parsed = delegationInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid delegation");
  const d = parsed.data;
  // You may delegate your own approvals; admins may set delegations for others.
  if (d.fromUserId !== user.userId) await requireArea(actor, "admin", "limited", ctx);
  const to = await prisma.user.findUnique({ where: { id: d.toUserId }, select: { status: true } });
  if (to?.status !== "active") throw new ValidationError("The delegate must be an active user.");
  return prisma.$transaction(async (tx) => {
    const row = await tx.delegation.create({ data: { ...d, createdById: user.userId } });
    await writeAudit(tx, {
      actor,
      action: "delegation.create",
      entityType: "Delegation",
      entityId: row.id,
      after: row,
    });
    return row;
  });
}

export async function listDelegations(actor: Actor, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "delegation.list", entityType: "Delegation" });
  const all = user.access.admin !== "none";
  return prisma.delegation.findMany({
    where: { endsAt: { gt: now }, ...(all ? {} : { OR: [{ fromUserId: user.userId }, { toUserId: user.userId }] }) },
    include: { from: { select: { name: true } }, to: { select: { name: true } } },
    orderBy: { startsAt: "asc" },
  });
}

export async function endDelegation(actor: Actor, id: string, now: Date = new Date()) {
  const ctx = { action: "delegation.end", entityType: "Delegation", entityId: id };
  const user = await requireHuman(actor, ctx);
  const d = await prisma.delegation.findUnique({ where: { id } });
  if (!d) throw new NotFoundError("Delegation not found.");
  if (d.fromUserId !== user.userId) await requireArea(actor, "admin", "limited", ctx);
  await prisma.$transaction(async (tx) => {
    await tx.delegation.update({
      where: { id },
      data: { endsAt: now > d.startsAt ? now : new Date(d.startsAt.getTime() + 1) },
    });
    await writeAudit(tx, { actor, action: "delegation.end", entityType: "Delegation", entityId: id });
  });
}

/** For pickers (delegate, approver). Names only — no PII beyond what the team directory shows. */
/** People who may own a lead or opportunity this person works with: a salesperson sees themselves and their team (E-73). */
export async function crmOwnerOptions(actor: Actor) {
  const user = await requireHuman(actor, { action: "user.options", entityType: "User" });
  const people = crmPeople(user);
  return prisma.user.findMany({
    where: { status: "active", ...(people ? { id: { in: people } } : {}) },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}

export async function activeUserOptions(actor: Actor) {
  await requireHuman(actor, { action: "user.options", entityType: "User" });
  return prisma.user.findMany({
    where: { status: "active" },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
}
