"use server";

import { revalidatePath } from "next/cache";
import { int, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { fileFromForm } from "@/server/services/files";
import {
  DOC_TYPES,
  acknowledgeSop,
  addDocument,
  createSop,
  provisionFolders,
  reviseSop,
  setFolderOwner,
  setSopStatus,
} from "@/server/services/documents";
import type { ActionState } from "@/lib/action-state";

export async function docsAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "provision": {
          const r = await provisionFolders(actor);
          return `${r.created} folder(s) added to the map.${r.driveConnected ? " They sync to the shared drive." : " Google Drive isn't connected yet — they wait in the sync queue."}`;
        }
        case "owner":
          await setFolderOwner(actor, str(fd, "folderKey"), str(fd, "ownerId"));
          return "Folder owner saved.";
        case "add": {
          const docType = str(fd, "docType");
          if (!(DOC_TYPES as readonly string[]).includes(docType))
            throw new ValidationError("Choose the document type.", { docType: "Required" });
          const d = await addDocument(
            actor,
            {
              title: str(fd, "title"),
              category: Number(str(fd, "category")),
              docType: docType as "Contract",
              url: opt(fd, "url") ?? "",
              revision: opt(fd, "revision"),
              linkedEntityType: opt(fd, "linkedEntityType"),
              linkedEntityId: opt(fd, "linkedEntityId"),
            },
            await fileFromForm(fd.get("file")),
          );
          return d.syncStatus === "queued" ? "Saved — syncing to Drive." : "Linked.";
        }
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "docs.home" },
  );
  if (res.ok) revalidatePath("/docs");
  return res;
}

export async function sopAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "create":
          await createSop(actor, {
            title: str(fd, "title"),
            ownerId: str(fd, "ownerId"),
            content: opt(fd, "content"),
            url: opt(fd, "url") ?? "",
            linkedProcessKey: opt(fd, "linkedProcessKey"),
            reviewDueAt: opt(fd, "reviewDueAt"),
          });
          return "SOP saved as a draft — publish it when it is ready.";
        case "revise":
          await reviseSop(actor, str(fd, "id"), {
            content: opt(fd, "content"),
            url: opt(fd, "url"),
            kind: str(fd, "kind") as "minor",
            version: int(fd, "version"),
          });
          return "New version saved — the team acknowledges it again.";
        case "publish":
        case "retire":
          await setSopStatus(actor, str(fd, "id"), step === "publish" ? "published" : "retired");
          return step === "publish" ? "Published." : "Retired.";
        case "ack": {
          const r = await acknowledgeSop(actor, str(fd, "id"));
          return r.allRead ? "Thanks — you have read every published SOP." : "Acknowledged.";
        }
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "docs.sops" },
  );
  if (res.ok) revalidatePath("/docs/sops");
  return res;
}
