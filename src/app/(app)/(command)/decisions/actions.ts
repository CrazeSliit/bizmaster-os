"use server";

import { revalidatePath } from "next/cache";
import { checked, int, opt, runAction, str } from "@/server/actions/run";
import { decide, recordDecision } from "@/server/services/decisions";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "command.decisions" };

function done(res: ActionState): ActionState {
  if (res.ok) revalidatePath("/decisions");
  return res;
}

export async function recordDecisionAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await recordDecision(actor, {
          title: str(fd, "title"),
          context: str(fd, "context"),
          options: str(fd, "options"),
          ownerId: str(fd, "ownerId"),
          reviewDate: str(fd, "reviewDate"),
          isConfidential: checked(fd, "isConfidential"),
        });
        return "Decision recorded as pending. Its owner gets a task if the review date passes without a decision.";
      },
      ROUTE,
    ),
  );
}

export async function decideAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const outcome = str(fd, "outcome") as "decided" | "deferred";
        await decide(actor, str(fd, "id"), {
          outcome,
          decision: opt(fd, "decision"),
          rationale: str(fd, "rationale"),
          reviewDate: str(fd, "reviewDate"),
          version: int(fd, "version"),
        });
        return outcome === "decided"
          ? "Decision recorded with its rationale and review date."
          : "Deferred — it comes back on the new review date.";
      },
      ROUTE,
    ),
  );
}
