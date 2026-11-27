"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAction } from "@/server/actions/run";
import { requireActor } from "@/server/auth/next";
import { setOwnTheme } from "@/server/services/auth";
import { markAllRead, markRead } from "@/server/services/notifications";
import { safeNext } from "@/server/auth/gate";
import type { ActionState } from "@/lib/action-state";

/** 4.2: theme persisted per user. */
export async function setThemeAction(theme: "light" | "dark"): Promise<void> {
  await runAction(null, (actor) => setOwnTheme(actor, theme));
}

export async function openNotificationAction(formData: FormData): Promise<void> {
  const actor = await requireActor();
  const id = String(formData.get("id") ?? "");
  const link = safeNext(String(formData.get("link") ?? ""), "/notifications");
  if (id) await markRead(actor, id).catch(() => undefined);
  revalidatePath("/notifications");
  redirect(link);
}

export async function markAllReadAction(_: ActionState | null): Promise<ActionState> {
  const res = await runAction(null, async (actor) => {
    await markAllRead(actor);
    return "All notifications marked as read.";
  });
  revalidatePath("/", "layout");
  return res;
}
