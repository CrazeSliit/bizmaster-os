"use server";

import { revalidatePath } from "next/cache";
import { runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import {
  previewRule,
  replayDeadLetter,
  setAutomationOn,
  setRuleEnabled,
  updateThreshold,
} from "@/server/automation/engine";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "settings.automations" };

export async function automationAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "toggle": {
          const on = str(fd, "enabled") === "true";
          await setRuleEnabled(actor, str(fd, "key"), on);
          return on
            ? "Rule switched on."
            : "Rule switched off — its jobs and handlers do nothing until it is on again.";
        }
        case "global": {
          const on = str(fd, "enabled") === "true";
          await setAutomationOn(actor, on);
          return on ? "Automations are running." : "Every automation is stopped (global kill switch).";
        }
        case "threshold":
          await updateThreshold(actor, str(fd, "key"), str(fd, "threshold"), str(fd, "value"));
          return "Threshold saved — the next run uses it.";
        case "preview": {
          const p = await previewRule(actor, str(fd, "key"));
          return { message: p.summary, data: p };
        }
        case "replay":
          await replayDeadLetter(actor, str(fd, "eventId"));
          return "Event re-queued — the worker will retry it.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    ROUTE,
  );
  if (res.ok && step !== "preview") revalidatePath("/settings/automations");
  return res;
}
