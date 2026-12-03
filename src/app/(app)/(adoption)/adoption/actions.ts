"use server";

import { revalidatePath } from "next/cache";
import { checked, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import {
  addTool,
  recordRestoreTest,
  retireTool,
  setChecklistItem,
  setDeliverable,
  submitFeedback,
  updateHealthTargets,
  updateRisk,
} from "@/server/services/adoption";
import { readSetting, updateSetting } from "@/server/services/settings";
import { prisma } from "@/server/db";
import type { ActionState } from "@/lib/action-state";

export async function adoptionAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "checklist":
          await setChecklistItem(actor, str(fd, "id"), {
            done: opt(fd, "done") === undefined ? undefined : str(fd, "done") === "true",
            ownerId: opt(fd, "ownerId") ?? undefined,
          });
          return "Saved.";
        case "tool": {
          const t = await addTool(
            actor,
            {
              name: str(fd, "name"),
              reason: str(fd, "reason"),
              dataStored: str(fd, "dataStored"),
              sorCategory: str(fd, "sorCategory"),
              ownerId: str(fd, "ownerId"),
            },
            checked(fd, "existing"),
          );
          return t.status === "requested" ? "Sent to the Owner for approval (ADP-06)." : "Tool recorded.";
        }
        case "retire_tool":
          await retireTool(actor, str(fd, "id"));
          return "Retired.";
        case "feedback":
          await submitFeedback(actor, {
            message: str(fd, "message"),
            rating: opt(fd, "rating") ? Number(str(fd, "rating")) : undefined,
            anonymous: checked(fd, "anonymous"),
          });
          return "Thank you — it goes straight to the system owner.";
        case "deliverable":
          await setDeliverable(actor, str(fd, "id"), { done: str(fd, "done") === "true" });
          return "Saved.";
        case "rollout_start": {
          const date = str(fd, "startDate");
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
            throw new ValidationError("Pick the date week 1 started.", { startDate: "Invalid" });
          const current = await readSetting(prisma, "adoption.rollout");
          await updateSetting(actor, "adoption.rollout", { startDate: date }, current.version);
          return "Rollout start saved.";
        }
        case "risk":
          await updateRisk(actor, str(fd, "id"), {
            status: str(fd, "status") as "open",
            ownerId: opt(fd, "ownerId"),
            mitigation: str(fd, "mitigation"),
            reviewDate: opt(fd, "reviewDate") ?? "",
          });
          return "Risk updated.";
        case "restore":
          await recordRestoreTest(actor, {
            testedOn: str(fd, "testedOn"),
            result: str(fd, "result") as "pass",
            notes: str(fd, "notes"),
          });
          return "Restore test recorded.";
        case "targets": {
          const values: Record<string, number> = {};
          for (const k of [
            "openOppsComplete",
            "leadsContacted",
            "renewalsOnTime",
            "expensesComplete",
            "overdueTasks7d",
          ]) {
            const v = Number(str(fd, k));
            if (!Number.isFinite(v) || v < 0) throw new ValidationError("Targets are numbers.", { [k]: "Invalid" });
            values[k] = v;
          }
          await updateHealthTargets(actor, values);
          return "Targets saved.";
        }
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "adoption.home" },
  );
  if (res.ok)
    for (const p of ["/adoption", "/adoption/roadmap", "/adoption/risks", "/adoption/health"]) revalidatePath(p);
  return res;
}
