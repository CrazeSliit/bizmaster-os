"use server";

import { revalidatePath } from "next/cache";
import { checked, int, localDateTime, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { loadCalendar } from "@/server/services/calendar";
import { MAX_IMPORT_BYTES, importTakeout } from "@/server/services/task-import";
import {
  activateDraft,
  createReminder,
  createTask,
  dueDateWarning,
  setTaskStatus,
  toggleChecklistItem,
} from "@/server/services/tasks";
import type { TaskType } from "@prisma/client";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "command.tasks" };

function done(res: ActionState): ActionState {
  if (res.ok) {
    revalidatePath("/tasks");
    revalidatePath("/command");
  }
  return res;
}

export async function createTaskAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const dueAt = localDateTime(fd, "dueAt");
        const checklist = String(fd.get("checklist") ?? "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .map((text) => ({ text, done: false }));
        const task = await createTask(actor, {
          title: str(fd, "title"),
          notes: opt(fd, "notes"),
          type: (str(fd, "type") || "daily") as TaskType,
          priority: (str(fd, "priority") || "normal") as "low",
          ownerId: opt(fd, "ownerId"),
          dueAt,
          recurrenceRule: opt(fd, "recurrenceRule"),
          isPrivate: checked(fd, "isPrivate"),
          checklist,
        });
        // MGT-S9: flag a due date on a holiday / weekend and suggest the next working day.
        const warning = task.dueAt ? dueDateWarning(task.dueAt, await loadCalendar()) : null;
        return warning ? `Task added. Note: ${warning.message}` : "Task added.";
      },
      ROUTE,
    ),
  );
}

export async function setStatusAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const status = str(fd, "status");
  if (!["open", "in_progress", "done", "cancelled"].includes(status))
    return { ok: false, error: "Unknown status.", at: Date.now() };
  return done(
    await runAction(
      fd,
      async (actor) => {
        const { next } = await setTaskStatus(actor, str(fd, "id"), status as "done", int(fd, "version"));
        return next ? "Done — the next occurrence is scheduled." : status === "done" ? "Done." : "Updated.";
      },
      ROUTE,
    ),
  );
}

export async function toggleChecklistAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await toggleChecklistItem(actor, str(fd, "id"), int(fd, "index"), int(fd, "version"));
      },
      ROUTE,
    ),
  );
}

export async function activateDraftAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const dueAt = localDateTime(fd, "dueAt");
        if (!dueAt) throw new ValidationError("Set a due date.", { dueAt: "Required" });
        await activateDraft(actor, str(fd, "id"), str(fd, "ownerId"), dueAt, int(fd, "version"));
        return "Activated.";
      },
      ROUTE,
    ),
  );
}

export async function importAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const files: { name: string; text: string }[] = [];
        let total = 0;
        for (const v of fd.getAll("files")) {
          if (typeof v === "string" || v.size === 0) continue;
          total += v.size;
          if (total > MAX_IMPORT_BYTES) throw new ValidationError("Files are larger than 5 MB in total.");
          if (!/\.json$/i.test(v.name)) throw new ValidationError(`${v.name}: choose .json files from Google Takeout.`);
          files.push({ name: v.name, text: await v.text() });
        }
        const n = await importTakeout(actor, files);
        return `${n} item${n === 1 ? "" : "s"} imported as drafts. Give each an owner and a due date to activate it.`;
      },
      ROUTE,
    ),
  );
}

export async function createReminderAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const remindAt = localDateTime(fd, "remindAt");
        if (!remindAt) throw new ValidationError("Pick the time.", { remindAt: "Required" });
        await createReminder(actor, { title: str(fd, "title"), remindAt });
        return "Reminder set.";
      },
      ROUTE,
    ),
  );
}
