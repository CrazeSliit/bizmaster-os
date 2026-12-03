"use server";

import { revalidatePath } from "next/cache";
import { runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { reassignLead } from "@/server/services/command-centre/pipeline";
import { exportTab, isBusinessView } from "@/server/services/command-centre/report";
import type { ActionState } from "@/lib/action-state";
import { isCommandTab } from "@/lib/command";

/** 16I: reassign a lead from the Pipeline tab. The chosen option carries the version it was shown with. */
export async function reassignLeadAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const [opportunityId, version] = str(fd, "lead").split(":");
      if (!opportunityId || !/^\d+$/.test(version ?? ""))
        throw new ValidationError("Choose the lead.", { lead: "Required" });
      return `Reassigned to ${await reassignLead(actor, { opportunityId, ownerId: str(fd, "ownerId"), version: Number(version) })}.`;
    },
    { routeKey: "command.home" },
  );
  if (res.ok) revalidatePath("/command");
  return res;
}

/** 16A: every tab exports to CSV / PDF. The step-up and the audit entry are in the service. */
export async function exportCommandAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return runAction(
    fd,
    async (actor) => {
      const tab = str(fd, "tab");
      const view = str(fd, "view");
      if (!isCommandTab(tab)) throw new ValidationError("Unknown tab.");
      const opt = (k: string) => str(fd, k) || undefined;
      const format = str(fd, "format");
      const file = await exportTab(
        actor,
        tab,
        isBusinessView(view) ? view : "performance",
        {
          period: opt("period"),
          from: opt("from"),
          to: opt("to"),
          teamId: opt("team"),
          memberId: opt("member"),
          productId: opt("product"),
          partnerId: opt("partner"),
          state: opt("state"),
        },
        format,
      );
      return {
        message: `${format === "pdf" ? "The PDF is ready." : "The download has started."} This export is recorded in the audit log.`,
        data: file,
      };
    },
    { routeKey: "command.home" },
  );
}
