/** SOR-2 task core: MGT-S1, S3, S4, S9 + MGT-01/02/08/10. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import {
  P2_MESSAGE,
  activateDraft,
  createReminder,
  createTask,
  deliverDueReminders,
  dueDateWarning,
  escalateOverdueTasks,
  listTasks,
  nextOccurrence,
  parseRecurrence,
  setTaskStatus,
  toggleChecklistItem,
  updateTask,
} from "@/server/services/tasks";
import { loadCalendar } from "@/server/services/calendar";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);

describe("MGT-S1 an open task needs owner, next action and due date", () => {
  it("refuses to save without a due date, with the P-2 message", async () => {
    const { actor } = await userWithActor(["sales"]);
    await expect(createTask(actor, { title: "Call the client back" })).rejects.toThrow(P2_MESSAGE);
    const t = await createTask(actor, { title: "Call the client back", dueAt: at("2026-12-01T10:00:00") });
    expect(t.ownerId).toBe(actor.userId);
  });

  it("the database refuses it too (check constraint)", async () => {
    const { actor } = await userWithActor(["sales"]);
    const t = await createTask(actor, { title: "Send the quote", dueAt: at("2026-12-01T10:00:00") });
    await expect(prisma.task.update({ where: { id: t.id }, data: { dueAt: null } })).rejects.toThrow(
      /open_requires_owner/,
    );
  });

  it("drafts (imports) may wait without owner/due, then need both to activate (MGT-09)", async () => {
    const { actor } = await userWithActor(["owner"]);
    const draft = await createTask(actor, { title: "Imported from Keep", status: "draft" });
    expect(draft.status).toBe("draft");
    await expect(setTaskStatus(actor, draft.id, "done", draft.version)).rejects.toThrow(/Activate the draft/);
    const live = await activateDraft(actor, draft.id, actor.userId, at("2026-12-02T09:00:00"), draft.version);
    expect(live.status).toBe("open");
  });
});

describe("MGT-S4 completing a recurring task creates the next one for the same owner", () => {
  it("weekly task due Friday → next Friday; checklist resets", async () => {
    const owner = await userWithActor(["owner"]);
    const assignee = await userWithActor(["admin_ops"]);
    const t = await createTask(owner.actor, {
      title: "Weekly review prep",
      ownerId: assignee.user.id,
      dueAt: at("2026-11-27T16:00:00"),
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=1",
      checklist: [{ text: "Pipeline", done: false }],
    });
    await expect(setTaskStatus(assignee.actor, t.id, "done", t.version)).rejects.toThrow(/checklist/);
    await toggleChecklistItem(assignee.actor, t.id, 0, t.version);
    const { next } = await setTaskStatus(assignee.actor, t.id, "done", t.version + 1);
    expect(next).toMatchObject({ ownerId: assignee.user.id, title: "Weekly review prep", status: "open" });
    expect(next!.dueAt!.toISOString()).toBe(at("2026-12-04T16:00:00").toISOString());
    expect((next!.checklist as { done: boolean }[])[0].done).toBe(false);
    // The delegator hears it is done (MGT-08).
    expect(await prisma.notification.count({ where: { userId: owner.user.id, title: "Delegated task done" } })).toBe(1);
  });

  it("moves an occurrence that lands on a holiday to the next working day", async () => {
    const cal = await loadCalendar();
    // 2026-12-25 is Christmas (seeded): weekly from 2026-12-18 → 2026-12-28 (Mon).
    expect(nextOccurrence(at("2026-12-18T09:00:00"), "FREQ=WEEKLY", cal).toISOString()).toBe(
      at("2026-12-28T09:00:00").toISOString(),
    );
    expect(parseRecurrence("FREQ=MONTHLY;INTERVAL=2")).toEqual({ freq: "MONTHLY", interval: 2 });
    expect(parseRecurrence("every tuesday")).toBeNull();
  });
});

describe("MGT-S3 overdue more than 7 days → escalate (Owner when no manager)", () => {
  it("escalates once and notifies the Owners", async () => {
    const owner = await userWithActor(["owner"]);
    const sales = await userWithActor(["sales"]);
    await createTask(sales.actor, { title: "Old follow-up", dueAt: at("2026-11-10T10:00:00") });
    await createTask(sales.actor, { title: "Recent follow-up", dueAt: at("2026-11-25T10:00:00") });
    expect(await escalateOverdueTasks(at("2026-11-27T02:00:00"))).toBe(1);
    expect(await escalateOverdueTasks(at("2026-11-28T02:00:00"))).toBe(0);
    const n = await prisma.notification.findFirstOrThrow({ where: { userId: owner.user.id, type: "task.escalated" } });
    expect(n.body).toContain("Old follow-up");
  });
});

describe("MGT-S9 a due date on a Poya day is flagged with the next working day", () => {
  it("suggests the next working day at the same time", async () => {
    const cal = await loadCalendar();
    // 2026-12-23 is Unduvap Full Moon Poya Day (seeded).
    const w = dueDateWarning(at("2026-12-23T10:00:00"), cal);
    expect(w?.message).toBe("2026-12-23 is a holiday. Suggested: 2026-12-24.");
    expect(w?.suggestion.toISOString()).toBe(at("2026-12-24T10:00:00").toISOString());
    expect(dueDateWarning(at("2026-12-22T10:00:00"), cal)).toBeNull();
  });
});

describe("MGT-08 / MGT-10 delegation, views and privacy", () => {
  it("notifies the assignee and shows the task under Delegated by me", async () => {
    const owner = await userWithActor(["owner"]);
    const pm = await userWithActor(["project_team"]);
    const t = await createTask(owner.actor, {
      title: "Prepare the demo",
      ownerId: pm.user.id,
      dueAt: at("2026-12-03T10:00:00"),
    });
    expect(t.type).toBe("delegated");
    expect(await prisma.notification.count({ where: { userId: pm.user.id, type: "task.assigned" } })).toBe(1);
    expect((await listTasks(owner.actor, "delegated")).map((x) => x.id)).toEqual([t.id]);
    expect((await listTasks(pm.actor, "mine")).map((x) => x.id)).toEqual([t.id]);
  });

  it("private tasks: Owners only; Admin/Ops sees team tasks but not private ones; others see their own", async () => {
    const owner = await userWithActor(["owner"]);
    const admin = await userWithActor(["admin_ops"]);
    const sales = await userWithActor(["sales"]);
    await createTask(owner.actor, { title: "Acquisition talks", isPrivate: true, dueAt: at("2026-12-10T10:00:00") });
    await createTask(sales.actor, { title: "Visit the client", dueAt: at("2026-12-10T10:00:00") });
    await expect(
      createTask(sales.actor, { title: "Secret", isPrivate: true, dueAt: at("2026-12-10T10:00:00") }),
    ).rejects.toThrow(ForbiddenError);
    expect((await listTasks(admin.actor, "team")).map((t) => t.title)).toEqual(["Visit the client"]);
    await expect(listTasks(sales.actor, "team")).rejects.toThrow(ForbiddenError);
    expect((await listTasks(owner.actor, "team")).map((t) => t.title).sort()).toEqual([
      "Acquisition talks",
      "Visit the client",
    ]);
  });

  it("only the people involved (or an Owner) can edit; owners must be active", async () => {
    const a = await userWithActor(["sales"]);
    const b = await userWithActor(["sales"]);
    const t = await createTask(a.actor, { title: "Mine", dueAt: at("2026-12-10T10:00:00") });
    await expect(updateTask(b.actor, t.id, { title: "Hijack", version: 1 })).rejects.toThrow(/not found/);
    await prisma.user.update({ where: { id: b.user.id }, data: { status: "deactivated" } });
    await expect(updateTask(a.actor, t.id, { ownerId: b.user.id, version: 1 })).rejects.toThrow(ValidationError);
  });
});

describe("MGT-02 reminders", () => {
  it("delivers due reminders once as notifications", async () => {
    const { actor, user } = await userWithActor(["sales"]);
    const now = at("2026-11-27T09:00:00");
    await expect(createReminder(actor, { title: "Past", remindAt: at("2026-11-27T08:00:00") }, now)).rejects.toThrow(
      /future/,
    );
    await createReminder(actor, { title: "Call Nimal at 10", remindAt: at("2026-11-27T10:00:00") }, now);
    expect(await deliverDueReminders(at("2026-11-27T09:30:00"))).toBe(0);
    expect(await deliverDueReminders(at("2026-11-27T10:00:00"))).toBe(1);
    expect(await deliverDueReminders(at("2026-11-27T10:05:00"))).toBe(0);
    expect(await prisma.notification.count({ where: { userId: user.id, type: "reminder" } })).toBe(1);
  });
});
