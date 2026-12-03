"use server";

import { revalidatePath } from "next/cache";
import { int, opt, runAction, str } from "@/server/actions/run";
import { createGoal, updateGoal } from "@/server/services/goals";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "command.goals" };

function done(res: ActionState): ActionState {
  if (res.ok) {
    revalidatePath("/goals");
    revalidatePath("/command");
  }
  return res;
}

export async function createGoalAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const g = await createGoal(actor, {
          title: str(fd, "title"),
          period: str(fd, "period") as "month",
          periodKey: str(fd, "periodKey"),
          metricKey: opt(fd, "metricKey"),
          target: str(fd, "target").replace(/,/g, ""),
          unit: (opt(fd, "unit") ?? "lkr") as "lkr",
          ownerId: str(fd, "ownerId"),
          parentGoalId: opt(fd, "parentGoalId"),
          notes: opt(fd, "notes"),
        });
        return g.metricKey
          ? `Goal set — it follows its KPI (now ${g.actual?.toString() ?? "0"}).`
          : "Goal set — update its actual as you go.";
      },
      ROUTE,
    ),
  );
}

export async function updateGoalAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const actual = opt(fd, "actual");
        await updateGoal(actor, str(fd, "id"), {
          title: opt(fd, "title"),
          target: opt(fd, "target")?.replace(/,/g, ""),
          ownerId: opt(fd, "ownerId"),
          notes: opt(fd, "notes"),
          actual: actual?.replace(/,/g, ""),
          status: opt(fd, "status") as "archived" | undefined,
          version: int(fd, "version"),
        });
        return opt(fd, "status") === "archived" ? "Goal archived." : "Goal saved.";
      },
      ROUTE,
    ),
  );
}
