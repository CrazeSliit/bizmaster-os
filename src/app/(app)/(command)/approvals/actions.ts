"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { int, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { decideApproval, withdrawApproval } from "@/server/services/approvals";
import { createDelegation, endDelegation } from "@/server/services/users";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "command.approvals" };

export async function decideAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  const res = await runAction(
    formData,
    async (actor) => {
      // Never default to "approve": an explicit choice is required (P-4 — approvals stay deliberate).
      const raw = str(formData, "decision");
      if (raw !== "approve" && raw !== "reject") throw new ValidationError("Choose Approve or Reject.");
      const decision = raw;
      await decideApproval(actor, str(formData, "id"), {
        decision,
        comment: str(formData, "comment") || undefined,
        version: int(formData, "version"),
      });
      return decision;
    },
    ROUTE,
  );
  if (!res.ok) return res;
  // The decided item leaves the list (and its form), so confirm on the page itself.
  revalidatePath("/approvals");
  redirect(`/approvals?done=${res.message === "reject" ? "rejected" : "approved"}`);
}

export async function withdrawAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  const res = await runAction(
    formData,
    async (actor) => {
      await withdrawApproval(actor, str(formData, "id"), int(formData, "version"));
    },
    ROUTE,
  );
  if (!res.ok) return res;
  revalidatePath("/approvals");
  redirect("/approvals?view=requested&done=withdrawn");
}

export async function delegateAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  const res = await runAction(
    formData,
    async (actor) => {
      // Inputs are local Colombo dates; the delegation runs from 00:00 on the first day to 24:00 on the last.
      const start = str(formData, "startsOn");
      const end = str(formData, "endsOn");
      await createDelegation(actor, {
        fromUserId: actor.userId,
        toUserId: str(formData, "toUserId"),
        startsAt: start ? new Date(`${start}T00:00:00+05:30`) : new Date(NaN),
        endsAt: end ? new Date(new Date(`${end}T00:00:00+05:30`).getTime() + 86400_000) : new Date(NaN),
        reason: str(formData, "reason"),
      });
      return "Delegation saved. Approvals that arrive for you in that window go to your delegate.";
    },
    ROUTE,
  );
  if (res.ok) revalidatePath("/approvals");
  return res;
}

export async function endDelegationAction(_: ActionState | null, formData: FormData): Promise<ActionState> {
  const res = await runAction(
    formData,
    async (actor) => {
      await endDelegation(actor, str(formData, "id"));
      return "Delegation ended.";
    },
    ROUTE,
  );
  if (res.ok) revalidatePath("/approvals");
  return res;
}
