/**
 * The actor every service call runs as. Built fresh from the database on
 * every request — so a role change applies to the very next request with no
 * stale cache (SEC-S3).
 */
import type { Prisma, ThemePreference } from "@prisma/client";
import type { Db } from "@/server/db";
import { AREAS, isRoleKey, mergeLevels, type AccessLevel, type Area, type RoleKey } from "@/server/policies/matrix";

export interface UserActor {
  kind: "user";
  userId: string;
  email: string;
  name: string;
  roleKeys: RoleKey[];
  access: Record<Area, AccessLevel>;
  isOwner: boolean;
  /** Holds a role counted by the "two admins" rule (Owner or Admin/Ops). */
  isAdmin: boolean;
  /** Members of the active sales teams this person leads (E-73); loaded with the user, so scoping costs no query. */
  teamMemberIds?: string[];
  sessionId: string | null;
  twoFactorVerifiedAt: Date | null;
  stepUpAt: Date | null;
  ip: string | null;
  userAgent: string | null;
  /** 4.2 per-user theme — read with the user row, so the layout needs no extra query. */
  theme?: ThemePreference;
}

/** Scheduled jobs and the event dispatcher. Never allowed to approve, pay or change salary (P-4). */
export interface SystemActor {
  kind: "system";
  job: string;
}

export type Actor = UserActor | SystemActor;

export function systemActor(job: string): SystemActor {
  return { kind: "system", job };
}

export interface SessionContext {
  sessionId: string | null;
  twoFactorVerifiedAt: Date | null;
  stepUpAt: Date | null;
  ip: string | null;
  userAgent: string | null;
}

const NO_SESSION: SessionContext = {
  sessionId: null,
  twoFactorVerifiedAt: null,
  stepUpAt: null,
  ip: null,
  userAgent: null,
};

export function emptyAccess(): Record<Area, AccessLevel> {
  return Object.fromEntries(AREAS.map((a) => [a, "none"])) as Record<Area, AccessLevel>;
}

/** What an actor is built from — one joined query (relationJoins). */
export const ACTOR_INCLUDE = {
  roles: { include: { role: { include: { permissions: true } } } },
  salesTeamsLed: { where: { active: true }, select: { members: { select: { id: true } } } },
} as const satisfies Prisma.UserInclude;
export type ActorUser = Prisma.UserGetPayload<{ include: typeof ACTOR_INCLUDE }>;

/** Load an active user's actor; null if missing or deactivated. */
export async function loadActor(
  db: Db,
  userId: string,
  session: SessionContext = NO_SESSION,
): Promise<UserActor | null> {
  const user = await db.user.findUnique({ where: { id: userId }, include: ACTOR_INCLUDE });
  return user ? actorFromUser(user, session) : null;
}

/** Build the actor from an already loaded user row (e.g. together with the session); null if deactivated. */
export function actorFromUser(user: ActorUser, session: SessionContext = NO_SESSION): UserActor | null {
  if (user.status !== "active") return null;

  const roleKeys = user.roles.map((r) => r.role.key).filter(isRoleKey);
  const access = emptyAccess();
  for (const area of AREAS) {
    access[area] = mergeLevels(
      user.roles.flatMap((r) => r.role.permissions.filter((p) => p.area === area).map((p) => p.level)),
    );
  }

  return {
    kind: "user",
    userId: user.id,
    email: user.email,
    name: user.name,
    roleKeys,
    access,
    isOwner: roleKeys.includes("owner"),
    isAdmin: user.roles.some((r) => r.role.isAdmin),
    teamMemberIds: user.salesTeamsLed.flatMap((t) => t.members.map((m) => m.id)),
    theme: user.theme,
    ...session,
  };
}
