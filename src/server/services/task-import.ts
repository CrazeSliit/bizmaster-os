/**
 * MGT-09: move tasks out of Google Keep and Google Tasks. Both are read from
 * Google Takeout JSON (no account access needed). Every item becomes a DRAFT
 * task that needs an owner, next action and due date before it goes live
 * (P-2, P-6 — clean data before migration).
 */
import { z } from "zod";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ValidationError } from "@/server/errors";
import { requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ITEMS = 1000;

const keepNote = z.object({
  title: z.string().optional(),
  textContent: z.string().optional(),
  listContent: z.array(z.object({ text: z.string(), isChecked: z.boolean().optional() })).optional(),
  isTrashed: z.boolean().optional(),
  isArchived: z.boolean().optional(),
});

const googleTask = z.object({
  title: z.string().optional(),
  notes: z.string().optional(),
  due: z.string().optional(),
  status: z.string().optional(),
});
const googleTaskList = z.object({ title: z.string().optional(), items: z.array(googleTask).optional() });
const googleTasksExport = z.object({ kind: z.literal("tasks#taskLists"), items: z.array(googleTaskList) });

export interface DraftTask {
  title: string;
  notes?: string;
  dueAt?: Date;
  checklist: { text: string; done: boolean }[];
  source: "import_keep" | "import_google_tasks";
  tags: string[];
}

function titleFrom(title: string | undefined, text: string | undefined): string | null {
  const t = (
    title?.trim() ||
    text
      ?.split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim() ||
    ""
  ).slice(0, 200);
  return t.length >= 3 ? t : null;
}

/** Parse one Takeout JSON document (a Keep note, an array of notes, or Google Tasks' Tasks.json). */
export function parseTakeout(json: unknown): DraftTask[] {
  const out: DraftTask[] = [];
  const tasks = googleTasksExport.safeParse(json);
  if (tasks.success) {
    for (const list of tasks.data.items) {
      for (const t of list.items ?? []) {
        if (t.status === "completed") continue;
        const title = titleFrom(t.title, t.notes);
        if (!title) continue;
        const due = t.due ? new Date(t.due) : undefined;
        out.push({
          title,
          notes: t.notes?.trim() || undefined,
          dueAt: due && !Number.isNaN(due.getTime()) ? due : undefined,
          checklist: [],
          source: "import_google_tasks",
          tags: list.title ? [list.title.slice(0, 40)] : [],
        });
      }
    }
    return out;
  }
  const notes = Array.isArray(json) ? json : [json];
  for (const n of notes) {
    const note = keepNote.safeParse(n);
    if (!note.success || note.data.isTrashed) continue;
    const title = titleFrom(note.data.title, note.data.textContent ?? note.data.listContent?.[0]?.text);
    if (!title) continue;
    out.push({
      title,
      notes: note.data.textContent?.trim() || undefined,
      checklist: (note.data.listContent ?? [])
        .slice(0, 50)
        .map((i) => ({ text: i.text.slice(0, 200), done: !!i.isChecked })),
      source: "import_keep",
      tags: note.data.isArchived ? ["keep-archived"] : ["keep"],
    });
  }
  return out;
}

export async function importTakeout(actor: Actor, files: { name: string; text: string }[]) {
  const user = await requireHuman(actor, { action: "task.import", entityType: "Task" });
  if (!files.length) throw new ValidationError("Choose the Takeout .json file(s).");
  const drafts: DraftTask[] = [];
  for (const f of files) {
    let json: unknown;
    try {
      json = JSON.parse(f.text);
    } catch {
      throw new ValidationError(`${f.name} is not valid JSON.`);
    }
    drafts.push(...parseTakeout(json));
  }
  if (!drafts.length) throw new ValidationError("No open notes or tasks were found in those files.");
  if (drafts.length > MAX_IMPORT_ITEMS)
    throw new ValidationError(`Import at most ${MAX_IMPORT_ITEMS} items at a time.`);
  const count = await prisma.$transaction(async (tx) => {
    await tx.task.createMany({
      data: drafts.map((d) => ({
        title: d.title,
        notes: d.notes,
        dueAt: d.dueAt,
        checklist: d.checklist,
        status: "draft" as const,
        source: d.source,
        tags: d.tags,
        ownerId: user.userId,
        createdById: user.userId,
      })),
    });
    await writeAudit(tx, {
      actor,
      action: "task.import",
      entityType: "Task",
      meta: { count: drafts.length, files: files.map((f) => f.name) },
    });
    return drafts.length;
  });
  return count;
}
