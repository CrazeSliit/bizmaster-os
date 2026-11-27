"use server";

import { revalidatePath } from "next/cache";
import { runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { changeOwnPassword, regenerateBackupCodes, signOutOtherSessions } from "@/server/services/auth";
import { setMyPreference, setMyQuietHours } from "@/server/services/notifications";
import { NOTIFICATION_TYPES, type NotificationType } from "@/server/services/notification-types";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "account.home" };

export async function changePasswordAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return runAction(
    fd,
    async (actor) => {
      const next = String(fd.get("next") ?? "");
      if (next !== String(fd.get("confirm") ?? ""))
        throw new ValidationError("The two new passwords do not match.", { confirm: "Does not match" });
      await changeOwnPassword(actor, String(fd.get("current") ?? ""), next);
      return "Password changed. Your other sessions were signed out.";
    },
    ROUTE,
  );
}

export async function regenerateCodesAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return runAction(
    fd,
    async (actor) => ({
      message: "New backup codes — the old ones no longer work.",
      data: await regenerateBackupCodes(actor),
    }),
    ROUTE,
  );
}

export async function signOutOthersAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => `Signed out of ${await signOutOtherSessions(actor)} other session(s).`,
    ROUTE,
  );
  if (res.ok) revalidatePath("/account");
  return res;
}

export async function savePreferencesAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      for (const type of Object.keys(NOTIFICATION_TYPES) as NotificationType[]) {
        await setMyPreference(actor, type, {
          inApp: fd.get(`${type}.inApp`) === "on",
          email: fd.get(`${type}.email`) === "on",
        });
      }
      await setMyQuietHours(actor, str(fd, "quietStart") || null, str(fd, "quietEnd") || null);
      return "Notification preferences saved.";
    },
    ROUTE,
  );
  if (res.ok) revalidatePath("/account");
  return res;
}
