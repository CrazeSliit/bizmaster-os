"use server";

import { revalidatePath } from "next/cache";
import { int, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { AREAS, ROLE_KEYS, isRoleKey, type RoleKey } from "@/server/policies/matrix";
import { updateMatrix } from "@/server/services/access-matrix";
import { saveSalesTeam } from "@/server/services/sales-teams";
import { exportAuditCsv } from "@/server/services/audit-query";
import {
  changeUserRoles,
  createUser,
  deactivateUser,
  reactivateUser,
  resetTwoFactor,
  revokeUserSessions,
  setTemporaryPassword,
  unlockUser,
} from "@/server/services/users";
import type { ActionState } from "@/lib/action-state";

const USERS = { routeKey: "admin.users" };

function done(res: ActionState, path = "/admin/users"): ActionState {
  if (res.ok) {
    revalidatePath(path);
    revalidatePath("/admin");
  }
  return res;
}

function roleKeysFrom(fd: FormData): RoleKey[] {
  return fd.getAll("roleKeys").map(String).filter(isRoleKey);
}

export async function inviteUserAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const temporaryPassword =
          typeof fd.get("temporaryPassword") === "string" ? String(fd.get("temporaryPassword")) : "";
        const user = await createUser(actor, {
          email: str(fd, "email"),
          name: str(fd, "name"),
          roleKeys: roleKeysFrom(fd),
          temporaryPassword: temporaryPassword || undefined,
        });
        return `${user.name} can now sign in${temporaryPassword ? " with the temporary password (they must change it)" : " with Google Workspace"}. They set up 2FA on first sign-in.`;
      },
      USERS,
    ),
  );
}

export async function changeRolesAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await changeUserRoles(actor, str(fd, "userId"), roleKeysFrom(fd), int(fd, "version"));
        return "Roles changed. The new access applies on their next click.";
      },
      USERS,
    ),
  );
}

export async function userStatusAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const userId = str(fd, "userId");
        const version = int(fd, "version");
        switch (str(fd, "op")) {
          case "deactivate":
            await deactivateUser(actor, userId, version);
            return "Deactivated and signed out everywhere.";
          case "reactivate":
            await reactivateUser(actor, userId, version);
            return "Reactivated.";
          case "reset2fa":
            await resetTwoFactor(actor, userId);
            return "2FA reset. They set it up again at next sign-in.";
          case "unlock":
            await unlockUser(actor, userId);
            return "Unlocked.";
          case "revoke":
            return `Signed out of ${await revokeUserSessions(actor, userId)} session(s).`;
          default:
            throw new ValidationError("Unknown action.");
        }
      },
      USERS,
    ),
  );
}

export async function temporaryPasswordAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await setTemporaryPassword(actor, str(fd, "userId"), String(fd.get("password") ?? ""));
        return "Temporary password set. Share it in person or by phone — never by chat or email.";
      },
      USERS,
    ),
  );
}

export async function saveMatrixAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const cells = ROLE_KEYS.flatMap((roleKey) =>
          AREAS.map((area) => ({ roleKey, area, level: str(fd, `${roleKey}.${area}`) })).filter((c) => c.level),
        );
        const { changed } = await updateMatrix(actor, cells);
        return changed
          ? `${changed} cell${changed === 1 ? "" : "s"} changed. Applies on everyone's next click.`
          : "No changes.";
      },
      { routeKey: "admin.roles" },
    ),
    "/admin/roles",
  );
}

/** v1.1 16I: sales teams — Owner, with a step-up (the service enforces both). */
export async function saveSalesTeamAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const id = str(fd, "id");
        const name = str(fd, "name");
        await saveSalesTeam(
          actor,
          {
            name,
            leadId: str(fd, "leadId"),
            memberIds: fd.getAll("memberIds").map(String),
            active: id ? fd.get("active") === "on" : true,
          },
          id ? { id, version: int(fd, "version") } : undefined,
        );
        return `${name} saved.`;
      },
      USERS,
    ),
  );
}

export async function exportAuditAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return runAction(
    fd,
    async (actor) => {
      const filter = {
        q: str(fd, "q") || undefined,
        entityType: str(fd, "entityType") || undefined,
        outcome: (str(fd, "outcome") || undefined) as "success" | "denied" | undefined,
        from: str(fd, "from") || undefined,
        to: str(fd, "to") || undefined,
      };
      const csv = await exportAuditCsv(actor, filter);
      return {
        message: "Export ready — the download has started. This export is recorded in the audit log.",
        data: csv,
      };
    },
    { routeKey: "admin.audit" },
  );
}
