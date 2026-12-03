/**
 * E-51 cache-first architecture against real Postgres: read-your-own-write invalidation for
 * settings, calendar, KPIs and unread counts; transactions bypass the cache; LISTEN/NOTIFY delivers
 * only committed changes, across processes; cached values never skip an access check.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { CHANNEL, ChangeBus, publish, type BusEvent } from "@/server/cache/bus";
import { TAG } from "@/server/cache/keys";
import { cacheStats } from "@/server/cache/memory";
import { applyBusEvent } from "@/server/cache/signals";
import { emitEvent } from "@/server/events/outbox";
import { kpiValue } from "@/server/kpi/cached";
import { readKpi } from "@/server/kpi/snapshots";
import { addHoliday, deleteHoliday, loadCalendar } from "@/server/services/calendar";
import { markAllRead, notify, unreadCount } from "@/server/services/notifications";
import { getSetting, readSetting, updateSetting } from "@/server/services/settings";
import { createTask } from "@/server/services/tasks";
import { periodContaining } from "@/lib/periods";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const buses: ChangeBus[] = [];
afterEach(async () => {
  await Promise.all(buses.splice(0).map((b) => b.close()));
});

/** A listener as another process would hold it. */
async function listener() {
  const bus = new ChangeBus(process.env.DATABASE_URL!);
  buses.push(bus);
  const got: BusEvent[] = [];
  bus.subscribe((e) => got.push(e));
  await waitFor(() => bus.state === "up", "bus connected");
  return { bus, got };
}

async function waitFor(cond: () => boolean, what: string, ms = 5_000) {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const yesterday = () => new Date(Date.now() - 86_400_000);

describe("E-51 settings and calendar: cache-first, invalidated on change", () => {
  it("serves the cached value until the setting is changed through the service, then the new value at once", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    expect((await getSetting(prisma, "finance.invoicing")).defaultDueDays).toBe(14);
    // A write that bypasses the service is not seen — proof the read came from the cache …
    await prisma.setting.create({
      data: { key: "finance.invoicing", value: { defaultDueDays: 30, paymentInstructions: "" } },
    });
    expect((await getSetting(prisma, "finance.invoicing")).defaultDueDays).toBe(14);
    // … while a transaction and the editing view always read the database.
    expect(await prisma.$transaction((tx) => getSetting(tx, "finance.invoicing"))).toMatchObject({
      defaultDueDays: 30,
    });
    const row = await readSetting(prisma, "finance.invoicing");
    expect(row.value.defaultDueDays).toBe(30);
    await updateSetting(
      owner,
      "finance.invoicing",
      { defaultDueDays: 21, paymentInstructions: "BOC 123" },
      row.version,
    );
    expect((await getSetting(prisma, "finance.invoicing")).defaultDueDays).toBe(21);
  });

  it("a holiday added or removed changes the working calendar immediately", async () => {
    const { actor: admin } = await userWithActor(["admin_ops"]);
    expect((await loadCalendar()).holidays.has("2027-01-14")).toBe(false);
    const h = await addHoliday(admin, { date: "2027-01-14", name: "Tamil Thai Pongal Day", kind: "public" });
    expect((await loadCalendar()).holidays.has("2027-01-14")).toBe(true);
    await deleteHoliday(admin, h.id);
    expect((await loadCalendar()).holidays.has("2027-01-14")).toBe(false);
  });

  it("the working week change reaches the calendar too", async () => {
    const { actor: admin } = await userWithActor(["admin_ops"]);
    expect((await loadCalendar()).saturdayHalfDay).toBe(false);
    const week = await readSetting(prisma, "calendar.workingWeek");
    await updateSetting(admin, "calendar.workingWeek", { ...week.value, saturdayHalfDay: true }, week.version);
    expect((await loadCalendar()).saturdayHalfDay).toBe(true);
  });
});

describe("E-51 KPI values: cache-first for 'now', invalidated by every audited change", () => {
  it("a direct write is not seen, a back-dated read computes, and a real change invalidates at once", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const month = periodContaining("month", new Date());
    expect((await kpiValue("ops.overdue_tasks", month))?.toString()).toBe("0");
    await prisma.task.create({
      data: { title: "Written behind the services' back", ownerId: user.id, dueAt: yesterday() },
    });
    expect((await kpiValue("ops.overdue_tasks", month))?.toString()).toBe("0");
    expect((await kpiValue("ops.overdue_tasks", month, new Date(Date.now() - 60_000)))?.toString()).toBe("1");
    const hitsBefore = cacheStats().hits;
    await createTask(owner, { title: "Send the board pack", dueAt: yesterday() });
    expect((await kpiValue("ops.overdue_tasks", month))?.toString()).toBe("2");
    expect(cacheStats().hits).toBe(hitsBefore);
  });

  it("a warmed cache never answers a reader who may not see the KPI", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    const { actor: sales } = await userWithActor(["sales"]);
    const month = periodContaining("month", new Date());
    await readKpi(owner, "finance.revenue", month);
    await expect(readKpi(sales, "finance.revenue", month)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("E-51 unread notification count: per user, invalidated on new and read notifications", () => {
  it("each user sees only their own count; notify and mark-all-read update it at once", async () => {
    const a = await userWithActor(["sales"]);
    const b = await userWithActor(["finance"]);
    expect(await unreadCount(a.actor)).toBe(0);
    expect(await unreadCount(b.actor)).toBe(0);
    await notify(prisma, { userId: a.user.id, type: "task.assigned", title: "New task", body: "Call Nimal" });
    await prisma.$transaction((tx) =>
      notify(tx, { userId: a.user.id, type: "task.assigned", title: "Another", body: "Call Sita" }),
    );
    expect(await unreadCount(a.actor)).toBe(2);
    expect(await unreadCount(b.actor)).toBe(0);
    await markAllRead(a.actor);
    expect(await unreadCount(a.actor)).toBe(0);
  });
});

describe("E-51 change bus: Postgres LISTEN/NOTIFY", () => {
  it("delivers a message only when its transaction commits, to every listener", async () => {
    const one = await listener();
    const two = await listener();
    const msg = { t: "inv" as const, tags: ["bos:test:commit"] };
    await prisma.$transaction(async (tx) => {
      await publish(tx, msg);
      await pause(200);
      expect(one.got).toEqual([]); // not before commit
    });
    await waitFor(() => one.got.length > 0 && two.got.length > 0, "delivery");
    expect(one.got).toContainEqual(msg);
    expect(two.got).toContainEqual(msg);
  });

  it("a rolled-back transaction delivers nothing", async () => {
    const one = await listener();
    await prisma
      .$transaction(async (tx) => {
        await publish(tx, { t: "inv", tags: ["bos:test:rollback"] });
        throw new Error("roll back");
      })
      .catch(() => undefined);
    await pause(300);
    expect(one.got.some((e) => e.t === "inv" && e.tags.includes("bos:test:rollback"))).toBe(false);
  });

  it("an invalidation published by another process reaches this process's cache", async () => {
    const here = await listener();
    here.bus.subscribe(applyBusEvent);
    expect((await getSetting(prisma, "finance.reminders")).autoSendFirstReminder).toBe(false);
    // Another process changed it and published on commit:
    await prisma.setting.create({ data: { key: "finance.reminders", value: { autoSendFirstReminder: true } } });
    await prisma.$executeRawUnsafe(
      `SELECT pg_notify('${CHANNEL}', '${JSON.stringify({ t: "inv", tags: [TAG.settings] })}')`,
    );
    await waitFor(() => here.got.some((e) => e.t === "inv"), "invalidation");
    expect((await getSetting(prisma, "finance.reminders")).autoSendFirstReminder).toBe(true);
  });

  it("new domain events wake the dispatcher and new notifications wake that user's streams", async () => {
    const { user } = await userWithActor(["sales"]);
    const l = await listener();
    await prisma.$transaction((tx) =>
      emitEvent(tx, { type: "settings.changed", entityType: "Setting", entityId: "x", actor: null, payload: {} }),
    );
    await prisma.$transaction((tx) =>
      notify(tx, { userId: user.id, type: "task.assigned", title: "New task", body: "Follow up" }),
    );
    await waitFor(
      () => l.got.some((e) => e.t === "outbox") && l.got.some((e) => e.t === "user"),
      "outbox + user messages",
    );
    expect(l.got).toContainEqual({ t: "user", u: user.id });
  });

  it("an audited change in a transaction publishes one data invalidation however many rows it audits", async () => {
    const l = await listener();
    const { actor } = await userWithActor(["owner"]);
    const { writeAudit } = await import("@/server/audit/logger");
    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < 5; i++)
        await writeAudit(tx, { actor, action: "test.bulk", entityType: "Test", entityId: String(i) });
    });
    await waitFor(() => l.got.some((e) => e.t === "inv" && e.tags.includes(TAG.data)), "data invalidation");
    await pause(200);
    expect(l.got.filter((e) => e.t === "inv" && e.tags.includes(TAG.data))).toHaveLength(1);
  });
});
