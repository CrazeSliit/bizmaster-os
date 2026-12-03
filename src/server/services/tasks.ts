/**
 * Tasks & reminders — the system of record for follow-ups (SOR-2, MGT-01/02/08/10).
 * Every module creates its reminders as Tasks through `createSystemTask`.
 *
 *  • P-2 / MGT-S1: an open task always has owner · next action (title) · due date (also a DB check constraint)
 *  • MGT-S4: completing a recurring task creates the next occurrence for the same owner
 *  • MGT-S3: tasks overdue > 7 days escalate (job)
 *  • MGT-S9: a due date on a non-working day is flagged with the next working day as suggestion
 *  • MGT-10: private tasks are visible to their owner and Owners only
 */
import { Prisma, type Priority, type Task, type TaskStatus, type TaskType } from "@prisma/client";
import { z } from "zod";
import { ruleNumber } from "@/server/automation/config";
import { prisma, type Db, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { TIME_ZONE } from "@/config/brand";
import {
  atLocalTime,
  isWorkingDay,
  nextWorkingDay,
  seekWorkingDay,
  toDateKey,
  type WorkCalendar,
} from "@/lib/workdays";

export const P2_MESSAGE = "Every open item needs an owner, next action and due date.";

export const TASK_TYPES = [
  "daily",
  "weekly",
  "monthly",
  "strategic",
  "delegated",
  "follow_up",
] as const satisfies readonly TaskType[];
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const satisfies readonly Priority[];
const OPEN: TaskStatus[] = ["open", "in_progress"];

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  strategic: "Strategic",
  delegated: "Delegated",
  follow_up: "Follow-up",
};

// ─── Recurrence (MGT-01) ────────────────────────────────────────────────────

const RRULE_RE = /^FREQ=(DAILY|WEEKLY|MONTHLY)(?:;INTERVAL=(\d{1,3}))?$/;

export function parseRecurrence(
  rule: string | null | undefined,
): { freq: "DAILY" | "WEEKLY" | "MONTHLY"; interval: number } | null {
  if (!rule) return null;
  const m = RRULE_RE.exec(rule.trim().toUpperCase());
  if (!m) return null;
  const interval = m[2] ? Number(m[2]) : 1;
  if (interval < 1) return null;
  return { freq: m[1] as "DAILY" | "WEEKLY" | "MONTHLY", interval };
}

/** Next occurrence after `due`, moved to the next working day (tasks shift forward, 5.4). */
export function nextOccurrence(due: Date, rule: string, cal: WorkCalendar): Date {
  const r = parseRecurrence(rule);
  if (!r) throw new ValidationError("Recurrence must look like FREQ=WEEKLY;INTERVAL=1.");
  const next = new Date(due);
  if (r.freq === "DAILY") next.setUTCDate(next.getUTCDate() + r.interval);
  if (r.freq === "WEEKLY") next.setUTCDate(next.getUTCDate() + 7 * r.interval);
  if (r.freq === "MONTHLY") next.setUTCMonth(next.getUTCMonth() + r.interval);
  const key = toDateKey(next, cal.timeZone);
  if (isWorkingDay(key, cal)) return next;
  const shifted = seekWorkingDay(key, cal, 1);
  return new Date(next.getTime() + (Date.parse(`${shifted}T00:00:00Z`) - Date.parse(`${key}T00:00:00Z`)));
}

/** MGT-S9: flag a due date on a weekend / holiday and suggest the next working day (same time). */
export function dueDateWarning(due: Date, cal: WorkCalendar): { message: string; suggestion: Date } | null {
  const key = toDateKey(due, cal.timeZone);
  if (isWorkingDay(key, cal)) return null;
  const holiday = cal.holidays.has(key);
  const nextKey = nextWorkingDay(key, cal);
  const hhmm = new Intl.DateTimeFormat("en-GB", {
    timeZone: cal.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(due);
  return {
    message: `${key} is ${holiday ? "a holiday" : "not a working day"}. Suggested: ${nextKey}.`,
    suggestion: atLocalTime(nextKey, hhmm === "24:00" ? "00:00" : hhmm, cal.timeZone),
  };
}

/** End of the working day on a local date — the default due time for generated tasks. */
export function endOfDay(key: string, cal: WorkCalendar): Date {
  return atLocalTime(key, cal.dayEnd, cal.timeZone);
}

// ─── Visibility (11.2) ───────────────────────────────────────────────────────

/** Owner: all. Admin/Ops: all non-private ("team tasks"). Everyone: own, created and delegated by them. */
export function taskVisibility(actor: UserActor): Prisma.TaskWhereInput {
  if (actor.isOwner) return { deletedAt: null };
  const own: Prisma.TaskWhereInput[] = [
    { ownerId: actor.userId },
    { createdById: actor.userId },
    { delegatedById: actor.userId },
  ];
  if (actor.roleKeys.includes("admin_ops")) return { deletedAt: null, OR: [{ isPrivate: false }, ...own] };
  return { deletedAt: null, OR: own };
}

function canEdit(actor: UserActor, t: Task): boolean {
  return (
    actor.isOwner || t.ownerId === actor.userId || t.createdById === actor.userId || t.delegatedById === actor.userId
  );
}

// ─── Input ───────────────────────────────────────────────────────────────────

const checklistItem = z.object({ text: z.string().trim().min(1).max(200), done: z.boolean() });

export const taskInput = z.object({
  title: z.string().trim().min(3, "Write the next action (at least 3 characters)").max(200),
  notes: z.string().trim().max(5000).optional(),
  type: z.enum(TASK_TYPES).default("daily"),
  priority: z.enum(PRIORITIES).default("normal"),
  ownerId: z.string().min(1).optional(),
  dueAt: z.coerce.date().optional(),
  status: z.enum(["draft", "open"]).default("open"),
  parentId: z.string().optional(),
  checklist: z.array(checklistItem).max(50).default([]),
  recurrenceRule: z.string().trim().optional(),
  relatedEntityType: z.string().max(60).optional(),
  relatedEntityId: z.string().max(60).optional(),
  isPrivate: z.boolean().default(false),
  businessUnitId: z.string().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
});
export type TaskInput = z.input<typeof taskInput>;

function assertP2(
  status: TaskStatus,
  ownerId: string | null | undefined,
  title: string,
  dueAt: Date | null | undefined,
) {
  if (OPEN.includes(status) && (!ownerId || !title.trim() || !dueAt)) {
    throw new ValidationError(P2_MESSAGE, {
      ...(ownerId ? {} : { ownerId: "Choose an owner" }),
      ...(dueAt ? {} : { dueAt: "Set a due date" }),
    });
  }
}

async function assertActiveUser(db: Db, userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { status: true } });
  if (u?.status !== "active")
    throw new ValidationError("The owner must be an active user.", { ownerId: "Not an active user" });
}

// ─── Commands ────────────────────────────────────────────────────────────────

export async function createTask(actor: Actor, raw: TaskInput) {
  const user = await requireHuman(actor, { action: "task.create", entityType: "Task" });
  const parsed = taskInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid task");
  const input = parsed.data;
  const ownerId = input.ownerId ?? (input.status === "open" ? user.userId : undefined);
  assertP2(input.status, ownerId, input.title, input.dueAt);
  if (input.recurrenceRule && !parseRecurrence(input.recurrenceRule)) {
    throw new ValidationError("Recurrence must look like FREQ=WEEKLY;INTERVAL=1.", { recurrenceRule: "Invalid rule" });
  }
  if (input.isPrivate && !user.isOwner) throw new ForbiddenError("Only an Owner can create private tasks.");
  if (ownerId) await assertActiveUser(prisma, ownerId);
  const delegated = !!ownerId && ownerId !== user.userId;

  return prisma.$transaction(async (tx) => {
    if (input.parentId) {
      const parent = await tx.task.findFirst({ where: { id: input.parentId, ...taskVisibility(user) } });
      if (!parent) throw new NotFoundError("Parent task not found.");
    }
    const task = await tx.task.create({
      data: {
        ...input,
        recurrenceRule: input.recurrenceRule || null,
        type: delegated && input.type === "daily" ? "delegated" : input.type,
        ownerId: ownerId ?? null,
        dueAt: input.dueAt ?? null,
        createdById: user.userId,
        delegatedById: delegated ? user.userId : null,
        checklist: input.checklist,
      },
    });
    await writeAudit(tx, { actor, action: "task.create", entityType: "Task", entityId: task.id, after: task });
    await emitEvent(tx, {
      type: "task.created",
      entityType: "Task",
      entityId: task.id,
      actor,
      payload: { ownerId: task.ownerId, delegated, title: task.title },
    });
    if (delegated && task.ownerId) {
      await notify(tx, {
        userId: task.ownerId,
        type: "task.assigned",
        title: `${user.name} gave you a task`,
        body: task.title,
        link: `/tasks?focus=${task.id}`,
        priority: task.priority,
      });
    }
    return task;
  });
}

/** Module-generated follow-up (renewal stages, audits, imports …). Idempotent on `sourceKey`. */
export async function createSystemTask(
  tx: Tx,
  input: {
    sourceKey: string;
    source: string;
    title: string;
    ownerId: string;
    dueAt: Date;
    priority?: Priority;
    notes?: string;
    type?: TaskType;
    relatedEntityType?: string;
    relatedEntityId?: string;
    link?: string;
    notifyOwner?: boolean;
  },
): Promise<Task | null> {
  const existing = await tx.task.findUnique({ where: { sourceKey: input.sourceKey } });
  if (existing) return null;
  const task = await tx.task.create({
    data: {
      title: input.title.slice(0, 200),
      notes: input.notes,
      type: input.type ?? "follow_up",
      priority: input.priority ?? "normal",
      ownerId: input.ownerId,
      dueAt: input.dueAt,
      sourceKey: input.sourceKey,
      source: input.source,
      relatedEntityType: input.relatedEntityType,
      relatedEntityId: input.relatedEntityId,
    },
  });
  if (input.notifyOwner !== false) {
    await notify(tx, {
      userId: input.ownerId,
      type: "task.assigned",
      title: input.priority === "urgent" ? `Urgent: ${task.title}` : "New task for you",
      body: task.title,
      link: input.link ?? `/tasks?focus=${task.id}`,
      priority: task.priority,
    });
  }
  return task;
}

/** Close open system tasks for a record (e.g. renewal paid → its stage tasks are done). */
export async function closeTasksFor(
  tx: Tx,
  relatedEntityType: string,
  relatedEntityId: string,
  status: "done" | "cancelled",
  now: Date,
) {
  await tx.task.updateMany({
    where: { relatedEntityType, relatedEntityId, status: { in: OPEN }, source: { not: "manual" } },
    data: { status, completedAt: now, version: { increment: 1 } },
  });
}

export const taskUpdate = taskInput
  .omit({ status: true, parentId: true })
  .partial()
  .extend({ version: z.number().int().min(1) });

export async function updateTask(actor: Actor, id: string, raw: z.input<typeof taskUpdate>) {
  const user = await requireHuman(actor, { action: "task.update", entityType: "Task", entityId: id });
  const parsed = taskUpdate.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid task");
  const { version, ...changes } = parsed.data;
  const task = await prisma.task.findFirst({ where: { id, ...taskVisibility(user) } });
  if (!task) throw new NotFoundError("Task not found.");
  if (!canEdit(user, task)) throw new ForbiddenError("You can't edit this task.");
  if (changes.isPrivate && !user.isOwner) throw new ForbiddenError("Only an Owner can make a task private.");
  if (changes.recurrenceRule && !parseRecurrence(changes.recurrenceRule)) {
    throw new ValidationError("Recurrence must look like FREQ=WEEKLY;INTERVAL=1.");
  }
  const ownerId = changes.ownerId ?? task.ownerId;
  const dueAt = changes.dueAt ?? task.dueAt;
  assertP2(task.status, ownerId, changes.title ?? task.title, dueAt);
  if (changes.ownerId && changes.ownerId !== task.ownerId) await assertActiveUser(prisma, changes.ownerId);
  const reassigned = !!changes.ownerId && changes.ownerId !== task.ownerId;

  return prisma.$transaction(async (tx) => {
    const res = await tx.task.updateMany({
      where: { id, version },
      data: {
        ...changes,
        recurrenceRule: changes.recurrenceRule === undefined ? undefined : changes.recurrenceRule || null,
        ...(reassigned && changes.ownerId !== user.userId ? { delegatedById: user.userId } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.task.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, { actor, action: "task.update", entityType: "Task", entityId: id, before: task, after });
    if (reassigned && after.ownerId && after.ownerId !== user.userId) {
      await notify(tx, {
        userId: after.ownerId,
        type: "task.assigned",
        title: `${user.name} gave you a task`,
        body: after.title,
        link: `/tasks?focus=${id}`,
        priority: after.priority,
      });
    }
    return after;
  });
}

/** Activate an imported draft (MGT-09): needs owner + due date first (P-2, P-6). */
export async function activateDraft(actor: Actor, id: string, ownerId: string, dueAt: Date, version: number) {
  const user = await requireHuman(actor, { action: "task.activate", entityType: "Task", entityId: id });
  const task = await prisma.task.findFirst({ where: { id, ...taskVisibility(user) } });
  if (!task) throw new NotFoundError("Task not found.");
  if (task.status !== "draft") throw new ValidationError("Only draft tasks can be activated.");
  if (!canEdit(user, task)) throw new ForbiddenError("You can't edit this task.");
  assertP2("open", ownerId, task.title, dueAt);
  await assertActiveUser(prisma, ownerId);
  return prisma.$transaction(async (tx) => {
    const res = await tx.task.updateMany({
      where: { id, version, status: "draft" },
      data: { status: "open", ownerId, dueAt, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: "task.activate",
      entityType: "Task",
      entityId: id,
      after: { ownerId, dueAt },
    });
    return tx.task.findUniqueOrThrow({ where: { id } });
  });
}

export async function setTaskStatus(
  actor: Actor,
  id: string,
  status: "open" | "in_progress" | "done" | "cancelled",
  version: number,
  now: Date = new Date(),
) {
  const user = await requireHuman(actor, { action: "task.status", entityType: "Task", entityId: id });
  const task = await prisma.task.findFirst({ where: { id, ...taskVisibility(user) } });
  if (!task) throw new NotFoundError("Task not found.");
  if (!canEdit(user, task)) throw new ForbiddenError("You can't change this task.");
  if (task.status === "draft") throw new ValidationError("Activate the draft first: give it an owner and a due date.");
  if (status === "done" && Array.isArray(task.checklist)) {
    const open = (task.checklist as { done?: boolean }[]).filter((i) => !i?.done).length;
    if (open) throw new ValidationError(`Tick off the ${open} remaining checklist item${open === 1 ? "" : "s"} first.`);
  }
  if (status === "done") {
    const openSubtasks = await prisma.task.count({ where: { parentId: id, status: { in: OPEN }, deletedAt: null } });
    if (openSubtasks)
      throw new ValidationError(`Finish the ${openSubtasks} open subtask${openSubtasks === 1 ? "" : "s"} first.`);
  }
  const cal = status === "done" && task.recurrenceRule ? await loadCalendar() : null;

  return prisma.$transaction(async (tx) => {
    const res = await tx.task.updateMany({
      where: { id, version },
      data: {
        status,
        completedAt: status === "done" || status === "cancelled" ? now : null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: `task.${status}`,
      entityType: "Task",
      entityId: id,
      before: { status: task.status },
      after: { status },
    });
    let next: Task | null = null;
    // MGT-S4: the next occurrence keeps the same owner.
    if (status === "done" && task.recurrenceRule && task.dueAt && cal) {
      next = await tx.task.create({
        data: {
          title: task.title,
          notes: task.notes,
          type: task.type,
          priority: task.priority,
          ownerId: task.ownerId,
          dueAt: nextOccurrence(task.dueAt, task.recurrenceRule, cal),
          createdById: task.createdById,
          delegatedById: task.delegatedById,
          checklist: (task.checklist as { text: string }[]).map((i) => ({ text: i.text, done: false })),
          recurrenceRule: task.recurrenceRule,
          relatedEntityType: task.relatedEntityType,
          relatedEntityId: task.relatedEntityId,
          isPrivate: task.isPrivate,
          businessUnitId: task.businessUnitId,
          tags: task.tags,
        },
      });
      await writeAudit(tx, { actor, action: "task.recur", entityType: "Task", entityId: next.id, meta: { from: id } });
    }
    if (status === "done" && task.delegatedById && task.delegatedById !== user.userId) {
      await notify(tx, {
        userId: task.delegatedById,
        type: "task.assigned",
        title: "Delegated task done",
        body: `${user.name} completed: ${task.title}`,
        link: `/tasks?view=delegated`,
      });
    }
    return { task: await tx.task.findUniqueOrThrow({ where: { id } }), next };
  });
}

export async function toggleChecklistItem(actor: Actor, id: string, index: number, version: number) {
  const user = await requireHuman(actor, { action: "task.checklist", entityType: "Task", entityId: id });
  const task = await prisma.task.findFirst({ where: { id, ...taskVisibility(user) } });
  if (!task) throw new NotFoundError("Task not found.");
  if (!canEdit(user, task)) throw new ForbiddenError("You can't change this task.");
  const items = (task.checklist as { text: string; done: boolean }[]).map((i) => ({ ...i }));
  if (!items[index]) throw new ValidationError("No such checklist item.");
  items[index].done = !items[index].done;
  const res = await prisma.task.updateMany({
    where: { id, version },
    data: { checklist: items, version: { increment: 1 } },
  });
  if (res.count === 0) throw new ConflictError();
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export type TaskView = "mine" | "delegated" | "team" | "drafts" | "done";

export async function listTasks(actor: Actor, view: TaskView, opts: { q?: string; now?: Date } = {}) {
  const user = await requireHuman(actor, { action: "task.list", entityType: "Task" });
  const base = taskVisibility(user);
  let where: Prisma.TaskWhereInput;
  switch (view) {
    case "delegated":
      where = { delegatedById: user.userId, status: { in: OPEN } };
      break;
    case "team":
      if (!user.isOwner && !user.roleKeys.includes("admin_ops"))
        throw new ForbiddenError("Team tasks are for Owners and Admin/Ops.");
      where = { status: { in: OPEN } };
      break;
    case "drafts":
      where = { status: "draft", OR: [{ ownerId: user.userId }, { createdById: user.userId }] };
      break;
    case "done":
      where = { ownerId: user.userId, status: { in: ["done", "cancelled"] } };
      break;
    default:
      where = { ownerId: user.userId, status: { in: OPEN } };
  }
  const q = opts.q?.trim();
  return prisma.task.findMany({
    where: { AND: [base, where, q ? { title: { contains: q, mode: "insensitive" } } : {}] },
    include: {
      owner: { select: { id: true, name: true } },
      delegatedBy: { select: { id: true, name: true } },
      _count: { select: { subtasks: { where: { status: { in: OPEN } } } } },
    },
    orderBy: view === "done" ? [{ completedAt: "desc" }] : [{ dueAt: "asc" }, { priority: "desc" }],
    take: 300,
  });
}

export async function getTask(actor: Actor, id: string) {
  const user = await requireHuman(actor, { action: "task.view", entityType: "Task", entityId: id });
  const task = await prisma.task.findFirst({
    where: { id, ...taskVisibility(user) },
    include: {
      owner: { select: { id: true, name: true } },
      subtasks: { where: { deletedAt: null }, orderBy: { dueAt: "asc" } },
    },
  });
  if (!task) throw new NotFoundError("Task not found.");
  return task;
}

/** Tile counts for dashboards (MGT-07): overdue = open with due date in the past. */
export async function taskCounts(user: UserActor, now: Date = new Date()) {
  const mine = { ownerId: user.userId, status: { in: OPEN }, deletedAt: null };
  const [open, overdue, dueToday] = await Promise.all([
    prisma.task.count({ where: mine }),
    prisma.task.count({ where: { ...mine, dueAt: { lt: now } } }),
    prisma.task.count({
      where: {
        ...mine,
        dueAt: {
          gte: now,
          lt: new Date(atLocalTime(toDateKey(now, TIME_ZONE), "23:59", TIME_ZONE).getTime() + 60_000),
        },
      },
    }),
  ]);
  return { open, overdue, dueToday };
}

// ─── Reminders (MGT-02) ──────────────────────────────────────────────────────

export const reminderInput = z.object({
  title: z.string().trim().min(3).max(200),
  remindAt: z.coerce.date(),
  body: z.string().trim().max(1000).optional(),
  link: z.string().startsWith("/").max(300).optional(),
});

export async function createReminder(actor: Actor, raw: z.input<typeof reminderInput>, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "reminder.create", entityType: "Reminder" });
  const parsed = reminderInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid reminder");
  if (parsed.data.remindAt <= now) throw new ValidationError("Pick a time in the future.", { remindAt: "In the past" });
  return prisma.reminder.create({ data: { ...parsed.data, userId: user.userId, createdById: user.userId } });
}

export async function listMyReminders(actor: Actor) {
  const user = await requireHuman(actor, { action: "reminder.list", entityType: "Reminder" });
  return prisma.reminder.findMany({
    where: { userId: user.userId, sentAt: null },
    orderBy: { remindAt: "asc" },
    take: 50,
  });
}

/** Job: deliver reminders that are due as notifications. */
export async function deliverDueReminders(now: Date = new Date()): Promise<number> {
  const due = await prisma.reminder.findMany({ where: { sentAt: null, remindAt: { lte: now } }, take: 200 });
  for (const r of due) {
    await prisma.$transaction(async (tx) => {
      const res = await tx.reminder.updateMany({ where: { id: r.id, sentAt: null }, data: { sentAt: now } });
      if (res.count === 0) return;
      await notify(
        tx,
        { userId: r.userId, type: "reminder", title: r.title, body: r.body ?? "Reminder", link: r.link },
        now,
      );
    });
  }
  return due.length;
}

// ─── Escalation job (MGT-S3) ─────────────────────────────────────────────────

export const ESCALATE_AFTER_DAYS = 7;

/** Nightly: open tasks overdue > 7 days escalate to the owner's manager (M7) or the Owners. */
export async function escalateOverdueTasks(now: Date = new Date()): Promise<number> {
  // AUT-9: the threshold is editable on the automation rule (default 7 days).
  const days = await ruleNumber(prisma, "AUT-9", "overdueDays", ESCALATE_AFTER_DAYS);
  const cutoff = new Date(now.getTime() - days * 86400_000);
  const overdue = await prisma.task.findMany({
    where: { status: { in: OPEN }, dueAt: { lt: cutoff }, escalatedAt: null, deletedAt: null },
    include: { owner: { select: { name: true } } },
    take: 500,
  });
  if (!overdue.length) return 0;
  const owners = await prisma.user.findMany({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    select: { id: true },
  });
  const managers = await managerMap(overdue.map((t) => t.ownerId).filter((x): x is string => !!x));
  for (const t of overdue) {
    await prisma.$transaction(async (tx) => {
      const res = await tx.task.updateMany({ where: { id: t.id, escalatedAt: null }, data: { escalatedAt: now } });
      if (res.count === 0) return;
      const manager = t.ownerId ? managers.get(t.ownerId) : undefined;
      const recipients = manager ? [manager] : owners.map((o) => o.id).filter((id) => id !== t.ownerId);
      for (const userId of recipients) {
        if (t.isPrivate && !owners.some((o) => o.id === userId)) continue;
        await notify(
          tx,
          {
            userId,
            type: "task.escalated",
            title: `Task overdue more than ${days} days`,
            body: `${t.owner?.name ?? "Someone"}: ${t.title}`,
            link: `/tasks?view=team&focus=${t.id}`,
            priority: "high",
          },
          now,
        );
      }
      await writeAudit(tx, {
        actor: { kind: "system", job: "tasks.escalate" },
        action: "task.escalate",
        entityType: "Task",
        entityId: t.id,
        meta: { to: recipients },
      });
    });
  }
  return overdue.length;
}

/** Manager of each user from the employee master (HR, M7); empty until employees exist. */
async function managerMap(userIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!userIds.length) return map;
  const rows = await prisma.$queryRaw<{ userId: string; managerUserId: string }[]>`
    SELECT e."userId" AS "userId", m."userId" AS "managerUserId"
    FROM "Employee" e JOIN "Employee" m ON m.id = e."managerId"
    WHERE e."userId" IN (${Prisma.join(userIds)}) AND m."userId" IS NOT NULL`.catch(() => []);
  for (const r of rows) map.set(r.userId, r.managerUserId);
  return map;
}
