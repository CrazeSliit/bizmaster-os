/**
 * M1 foundations: immutable audit log (5.8), gap-free numbering (5.5), outbox
 * dispatch (3.3), notifications (5.7), settings (1.4), holidays (5.4),
 * access-matrix editor (11.2), user admin (11.4), idempotent seed (17.10).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ConflictError, ForbiddenError, StepUpRequiredError, ValidationError } from "@/server/errors";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { dispatchPendingEvents, MAX_ATTEMPTS, replayEvent } from "@/server/events/dispatcher";
import { allocateNumber, listSequences } from "@/server/services/numbering";
import {
  deliverPendingEmails,
  getMyPreferences,
  listMyNotifications,
  markAllRead,
  markRead,
  notify,
  sendDailyDigests,
  setMyPreference,
  setMyQuietHours,
  unreadCount,
} from "@/server/services/notifications";
import { SETTING_SCHEMAS, listSettings, readSetting, updateSetting, canEditSetting } from "@/server/services/settings";
import {
  addHoliday,
  deleteHoliday,
  importHolidaysCsv,
  listHolidays,
  loadCalendar,
  splitCsvLine,
} from "@/server/services/calendar";
import { getMatrix, readMatrix, updateMatrix } from "@/server/services/access-matrix";
import {
  activeUserOptions,
  adminHealth,
  createUser as adminCreateUser,
  endDelegation,
  listDelegations,
  createDelegation,
  listUsers,
  reactivateUser,
  resetTwoFactor,
  revokeUserSessions,
  setTemporaryPassword,
  unlockUser,
  deactivateUser,
} from "@/server/services/users";
import { listAudit } from "@/server/services/audit-query";
import { requestApproval } from "@/server/services/approvals";
import type { Mailer } from "@/server/integrations/email/mailer";
import { isWorkingDay } from "@/lib/workdays";
import { seedDemoUsers, seedReference } from "../../prisma/seed";
import { actorFor, auditEntries, createUser, enrolTotp, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

describe("5.8 audit log is immutable", () => {
  it("rejects UPDATE, DELETE and TRUNCATE at the database level", async () => {
    await writeAudit(prisma, { actor: null, action: "test.write", entityType: "Test" });
    const [row] = await auditEntries({ action: "test.write" });
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { action: "tampered" } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`TRUNCATE "AuditLog"`)).rejects.toThrow(/append-only/);
    expect((await auditEntries({ action: "test.write" }))[0].action).toBe("test.write");
  });

  it("masks secrets in diffs and records the actor's IP", async () => {
    const { actor } = await userWithActor(["owner"]);
    await writeAudit(prisma, {
      actor,
      action: "test.mask",
      entityType: "User",
      after: { passwordHash: "x", name: "N" },
    });
    const [row] = await auditEntries({ action: "test.mask" });
    expect(row.diff).toEqual({ after: { passwordHash: "•••", name: "N" } });
    expect(row.ip).toBe("203.0.113.10");
  });

  it("HR/payroll entries are visible to the Owner only", async () => {
    const owner = await userWithActor(["owner"]);
    const admin = await userWithActor(["admin_ops"]);
    await writeAudit(prisma, { actor: null, action: "payroll.view", entityType: "PayrollRun", sensitivity: "hr" });
    const ownerView = await listAudit(owner.actor, { q: "payroll" });
    const adminView = await listAudit(admin.actor, { q: "payroll" });
    expect(ownerView.rows.map((r) => r.action)).toContain("payroll.view");
    expect(adminView.rows.map((r) => r.action)).not.toContain("payroll.view");
    const sales = await userWithActor(["sales"]);
    await expect(listAudit(sales.actor, {})).rejects.toThrow(ForbiddenError);
  });

  it("filters by entity, outcome and date", async () => {
    const owner = await userWithActor(["owner"]);
    await writeAudit(prisma, { actor: null, action: "a.one", entityType: "Thing", entityId: "t1", outcome: "denied" });
    const res = await listAudit(owner.actor, {
      entityType: "Thing",
      outcome: "denied",
      from: "2020-01-01",
      to: "2999-12-31",
    });
    expect(res.rows).toHaveLength(1);
    expect(res.entityTypes).toContain("Thing");
    expect(res.rows[0].actorName).toBe("System");
  });
});

describe("5.5 numbering — gap-free, unique, yearly reset", () => {
  it("allocates INV-2026-0001, 0002 … and resets on 1 January (Colombo)", async () => {
    const dec31 = new Date("2026-12-31T12:00:00Z");
    const jan1 = new Date("2026-12-31T19:00:00Z"); // 00:30 on 1 Jan in Colombo
    const nums = await prisma.$transaction(async (tx) => [
      await allocateNumber(tx, "INV", dec31),
      await allocateNumber(tx, "INV", dec31),
      await allocateNumber(tx, "INV", jan1),
    ]);
    expect(nums).toEqual(["INV-2026-0001", "INV-2026-0002", "INV-2027-0001"]);
  });

  it("a rolled-back transaction does not consume a number (gap-free)", async () => {
    const at = new Date("2026-06-01T06:00:00Z");
    await prisma.$transaction((tx) => allocateNumber(tx, "CN", at));
    await expect(
      prisma.$transaction(async (tx) => {
        await allocateNumber(tx, "CN", at);
        throw new Error("invoice save failed");
      }),
    ).rejects.toThrow("invoice save failed");
    expect(await prisma.$transaction((tx) => allocateNumber(tx, "CN", at))).toBe("CN-2026-0002");
  });

  it("stays unique and contiguous under 20 concurrent allocations", async () => {
    const at = new Date("2026-06-01T06:00:00Z");
    const nums = await Promise.all(
      Array.from({ length: 20 }, () => prisma.$transaction((tx) => allocateNumber(tx, "INV", at))),
    );
    const values = nums.map((n) => Number(n.split("-")[2])).sort((a, b) => a - b);
    expect(values).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("uses configured prefixes (Owner only) and lists sequences", async () => {
    const owner = await userWithActor(["owner"]);
    const prefixes = (await readSetting(prisma, "numbering.prefixes")).value;
    await updateSetting(owner.actor, "numbering.prefixes", { ...prefixes, INV: "BMI" }, 0);
    const at = new Date("2026-06-01T06:00:00Z");
    expect(await prisma.$transaction((tx) => allocateNumber(tx, "INV", at))).toBe("BMI-2026-0001");
    const list = await listSequences(owner.actor, at);
    expect(list.find((s) => s.key === "INV")).toMatchObject({ issued: 1, nextNumber: "BMI-2026-0002", gapFree: true });
    const admin = await userWithActor(["admin_ops"]);
    await expect(updateSetting(admin.actor, "numbering.prefixes", prefixes, 1)).rejects.toThrow(ForbiddenError);
    await expect(updateSetting(owner.actor, "numbering.prefixes", { ...prefixes, INV: "CN" }, 1)).rejects.toThrow(
      /unique/,
    );
  });
});

describe("3.3 domain events — outbox dispatch", () => {
  it("delivers each event once and records it processed", async () => {
    const { user } = await userWithActor(["sales"]);
    await prisma.$transaction((tx) =>
      emitEvent(tx, { type: "user.role_changed", entityType: "User", entityId: user.id, actor: null }),
    );
    expect(await dispatchPendingEvents()).toEqual({ processed: 1, failed: 0, dead: 0 });
    expect(await dispatchPendingEvents()).toEqual({ processed: 0, failed: 0, dead: 0 });
    expect(await prisma.notification.count({ where: { userId: user.id, type: "account.role_changed" } })).toBe(1);
  });

  it("an event written in a rolled-back transaction never exists", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await emitEvent(tx, { type: "settings.changed", entityType: "Setting", entityId: "x", actor: null });
        throw new Error("boom");
      }),
    ).rejects.toThrow();
    expect(await prisma.domainEvent.count()).toBe(0);
  });

  it("retries with back-off, rolls back partial handler writes, parks after max attempts, replays", async () => {
    const { user } = await userWithActor(["sales"]);
    await emitEvent(prisma, { type: "settings.changed", entityType: "Setting", entityId: "k", actor: null });
    const failing = {
      "settings.changed": [
        async (tx: Parameters<typeof notify>[0]) => {
          await notify(tx, { userId: user.id, type: "security.alert", title: "partial", body: "should roll back" });
          throw new Error("handler failed");
        },
      ],
    };
    // Injected clock a second ahead of the DB clock that stamped availableAt.
    let now = new Date(Date.now() + 1000);
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      expect((await dispatchPendingEvents({ handlers: failing, now })).failed).toBe(1);
      // Not yet available again until the back-off passes.
      expect((await dispatchPendingEvents({ handlers: failing, now })).failed).toBe(0);
      now = new Date(now.getTime() + 16 * 60_000);
    }
    expect((await dispatchPendingEvents({ handlers: failing, now })).dead).toBe(1);
    expect(await prisma.notification.count({ where: { title: "partial" } })).toBe(0);
    const ev = await prisma.domainEvent.findFirstOrThrow();
    expect(ev.lastError).toBe("handler failed");
    await replayEvent(ev.id, now);
    expect((await dispatchPendingEvents({ now })).processed).toBe(1);
  });
});

describe("5.7 notifications", () => {
  it("in-app centre: list, unread count, mark read (own only)", async () => {
    const a = await userWithActor(["sales"]);
    const b = await userWithActor(["sales"]);
    const n = await notify(prisma, { userId: a.user.id, type: "approval.decided", title: "T", body: "B" });
    expect(await unreadCount(a.actor)).toBe(1);
    await expect(markRead(b.actor, n!.id)).rejects.toThrow(/not found/);
    await markRead(a.actor, n!.id);
    expect(await unreadCount(a.actor)).toBe(0);
    await notify(prisma, { userId: a.user.id, type: "approval.decided", title: "T2", body: "B" });
    await markAllRead(a.actor);
    expect(await listMyNotifications(a.actor, { unreadOnly: true })).toHaveLength(0);
    expect(await listMyNotifications(a.actor)).toHaveLength(2);
  });

  it("holds email during quiet hours except urgent", async () => {
    const { user, actor } = await userWithActor(["sales"]);
    await setMyQuietHours(actor, "21:00", "07:00");
    const night = new Date("2026-11-27T17:00:00Z"); // 22:30 Colombo
    const held = await notify(prisma, { userId: user.id, type: "approval.requested", title: "Q", body: "B" }, night);
    const urgent = await notify(
      prisma,
      { userId: user.id, type: "approval.escalated", title: "U", body: "B", priority: "urgent" },
      night,
    );
    const d1 = await prisma.notificationDelivery.findFirstOrThrow({ where: { notificationId: held!.id } });
    const d2 = await prisma.notificationDelivery.findFirstOrThrow({ where: { notificationId: urgent!.id } });
    expect(d1.scheduledFor.toISOString()).toBe("2026-11-28T01:30:00.000Z"); // 07:00 Colombo
    expect(d2.scheduledFor.toISOString()).toBe(night.toISOString());
    await expect(setMyQuietHours(actor, "21:00", null)).rejects.toThrow(/both/);
    await expect(setMyQuietHours(actor, "9pm", "7am")).rejects.toThrow(/HH:mm/);
  });

  it("respects per-type preferences; mandatory types stay in-app", async () => {
    const { user, actor } = await userWithActor(["sales"]);
    await setMyPreference(actor, "approval.decided", { inApp: false, email: false });
    expect(await notify(prisma, { userId: user.id, type: "approval.decided", title: "x", body: "y" })).toBeNull();
    await setMyPreference(actor, "security.alert", { inApp: false, email: false });
    expect(await notify(prisma, { userId: user.id, type: "security.alert", title: "x", body: "y" })).not.toBeNull();
    const prefs = await getMyPreferences(actor);
    expect(prefs.types.find((t) => t.type === "security.alert")?.inApp).toBe(true);
    await expect(setMyPreference(actor, "nope", { inApp: true, email: true })).rejects.toThrow(ValidationError);
    // Email-only: stored as read, delivery queued.
    await setMyPreference(actor, "approval.decided", { inApp: false, email: true });
    const emailOnly = await notify(prisma, { userId: user.id, type: "approval.decided", title: "e", body: "y" });
    expect(emailOnly?.readAt).not.toBeNull();
  });

  it("delivers due emails; marks them skipped without a transport; retries failures", async () => {
    const { user } = await userWithActor(["sales"]);
    await notify(prisma, {
      userId: user.id,
      type: "approval.requested",
      title: "Mail me",
      body: "B",
      link: "/approvals",
    });
    expect(await deliverPendingEmails(new Date(), null)).toEqual({ sent: 0, failed: 0, skipped: 1 });

    await notify(prisma, { userId: user.id, type: "approval.requested", title: "Mail me 2", body: "B" });
    const sent: string[] = [];
    const ok: Mailer = { name: "fake", send: async (m) => void sent.push(m.subject) };
    const bad: Mailer = { name: "bad", send: async () => Promise.reject(new Error("smtp down")) };
    expect(await deliverPendingEmails(new Date(), bad)).toEqual({ sent: 0, failed: 1, skipped: 0 });
    expect(await deliverPendingEmails(new Date(Date.now() + 5 * 60_000), ok)).toEqual({
      sent: 1,
      failed: 0,
      skipped: 0,
    });
    expect(sent).toEqual(["Mail me 2"]);
  });

  it("sends the 07:30 digest on working days only, once, and only when there is something to say", async () => {
    const { owner, finance, requester } = {
      owner: await userWithActor(["owner"]),
      finance: await userWithActor(["finance"]),
      requester: await userWithActor(["admin_ops"]),
    };
    await requestApproval(requester.actor, {
      type: "expense_one_off",
      subjectType: "Expense",
      subjectId: "e1",
      title: "Chairs",
      reason: "Broken",
      amount: "1000",
    });
    const fri0700 = new Date("2026-11-27T01:30:00Z");
    const fri0745 = new Date("2026-11-27T02:15:00Z");
    const sat0745 = new Date("2026-11-28T02:15:00Z");
    expect(await sendDailyDigests(fri0700)).toBe(0); // before 07:30
    expect(await sendDailyDigests(sat0745)).toBe(0); // weekend
    expect(await sendDailyDigests(fri0745)).toBe(1); // finance has an approval waiting
    expect(await sendDailyDigests(fri0745)).toBe(0); // once per day
    const digest = await prisma.notification.findFirstOrThrow({ where: { type: "digest.daily" } });
    expect(digest).toMatchObject({ userId: finance.user.id, link: "/approvals" });
    expect(owner).toBeTruthy();
  });

  it("does not notify deactivated users", async () => {
    const u = await createUser(["sales"]);
    await prisma.user.update({ where: { id: u.id }, data: { status: "deactivated" } });
    expect(await notify(prisma, { userId: u.id, type: "security.alert", title: "x", body: "y" })).toBeNull();
  });
});

describe("1.4 / 5.4 settings and calendar", () => {
  it("uses defaults, validates, and locks optimistically", async () => {
    const admin = await userWithActor(["admin_ops"]);
    const week = await readSetting(prisma, "calendar.workingWeek");
    expect(week).toMatchObject({ isDefault: true, version: 0, value: { dayStart: "08:30", dayEnd: "17:30" } });
    await expect(
      updateSetting(admin.actor, "calendar.workingWeek", { ...week.value, dayEnd: "08:00" }, 0),
    ).rejects.toThrow(/end after/);
    await updateSetting(admin.actor, "calendar.workingWeek", { ...week.value, saturdayHalfDay: true }, 0);
    await expect(updateSetting(admin.actor, "calendar.workingWeek", week.value, 0)).rejects.toThrow(ConflictError);
    const cal = await loadCalendar();
    expect(isWorkingDay("2026-11-28", cal)).toBe(true);
    expect((await auditEntries({ action: "settings.update" })).length).toBe(1);
  });

  it("falls back to the default when a stored value is corrupt", async () => {
    await prisma.setting.create({ data: { key: "approvals.timing", value: { reminderAfterWorkingDays: "soon" } } });
    const s = await readSetting(prisma, "approvals.timing");
    expect(s).toMatchObject({ invalid: true, value: { reminderAfterWorkingDays: 2, escalateAfterWorkingDays: 5 } });
  });

  it("restricts who may edit which key", async () => {
    const admin = await userWithActor(["admin_ops"]);
    const sales = await userWithActor(["sales"]);
    expect(canEditSetting(admin.actor, "calendar.workingWeek")).toBe(true);
    expect(canEditSetting(admin.actor, "approvals.timing")).toBe(false);
    await expect(listSettings(sales.actor)).rejects.toThrow(ForbiddenError);
    expect((await listSettings(admin.actor)).length).toBe(Object.keys(SETTING_SCHEMAS).length);
  });

  it("CRM-10 routes a lead source only to an active Sales user or an Owner", async () => {
    const admin = await userWithActor(["admin_ops"]);
    const sales = await userWithActor(["sales"]);
    await expect(
      updateSetting(admin.actor, "crm.assignment", { mode: "by_source", bySource: { website: admin.user.id } }, 0),
    ).rejects.toThrow(/active Sales users/);
    await updateSetting(admin.actor, "crm.assignment", { mode: "by_source", bySource: { website: sales.user.id } }, 0);
    expect((await readSetting(prisma, "crm.assignment")).value.bySource).toEqual({ website: sales.user.id });
  });

  it("maintains holidays and imports the yearly CSV all-or-nothing", async () => {
    const admin = await userWithActor(["admin_ops"]);
    const h = await addHoliday(admin.actor, { date: "2027-01-14", name: "Tamil Thai Pongal Day", kind: "public" });
    await expect(
      addHoliday(admin.actor, { date: "2027-01-14", name: "Tamil Thai Pongal Day", kind: "public" }),
    ).rejects.toThrow(/already/);
    await expect(addHoliday(admin.actor, { date: "2027-02-30", name: "Bad", kind: "public" })).rejects.toThrow(
      ValidationError,
    );
    expect((await listHolidays(admin.actor, 2027)).map((x) => x.name)).toEqual(["Tamil Thai Pongal Day"]);
    await deleteHoliday(admin.actor, h.id);

    const bad = await importHolidaysCsv(
      admin.actor,
      "date,name,kind\n2027-01-22,Duruthu Full Moon Poya Day,poya\n2027-13-01,Nope,public\n",
    );
    expect(bad.errors).toHaveLength(1);
    expect(await listHolidays(admin.actor, 2027)).toHaveLength(0);

    const good = await importHolidaysCsv(
      admin.actor,
      '﻿date,name,kind,verified\n2027-01-22,Duruthu Full Moon Poya Day,poya,yes\n2027-02-04,"National Day",public,\n',
    );
    expect(good).toEqual({ created: 2, updated: 0, errors: [] });
    expect((await importHolidaysCsv(admin.actor, "date,name,kind\n2027-02-04,National Day,bank\n")).updated).toBe(1);
    await expect(importHolidaysCsv(admin.actor, "when,what\n")).rejects.toThrow(/header/);
    await expect(importHolidaysCsv(admin.actor, "date,name,kind\n\n")).rejects.toThrow(/no holiday rows/);
    const sales = await userWithActor(["sales"]);
    await expect(importHolidaysCsv(sales.actor, "date,name,kind\n")).rejects.toThrow(ForbiddenError);
  });

  it("splits quoted CSV fields", () => {
    expect(splitCsvLine('2027-01-01,"Name, with comma","say ""hi"""')).toEqual([
      "2027-01-01",
      "Name, with comma",
      'say "hi"',
    ]);
  });
});

describe("11.2 access matrix editor — Owner only, step-up, audited", () => {
  it("updates cells, audits them, and protects the Owner row", async () => {
    const owner = await userWithActor(["owner"]);
    const admin = await userWithActor(["admin_ops"]);
    expect((await getMatrix(admin.actor)).sales.crm).toBe("full");
    await expect(updateMatrix(admin.actor, [{ roleKey: "sales", area: "docs", level: "none" }])).rejects.toThrow(
      ForbiddenError,
    );
    await expect(updateMatrix(owner.actor, [{ roleKey: "owner", area: "hr", level: "limited" }])).rejects.toThrow(
      /Owner row/,
    );
    expect(await updateMatrix(owner.actor, [{ roleKey: "sales", area: "docs", level: "none" }])).toEqual({
      changed: 1,
    });
    expect(await updateMatrix(owner.actor, [{ roleKey: "sales", area: "docs", level: "none" }])).toEqual({
      changed: 0,
    });
    expect((await readMatrix()).sales.docs).toBe("none");
    // The change applies to the next request of an existing Sales user.
    const sales = await userWithActor(["sales"]);
    expect(sales.actor.access.docs).toBe("none");
    const [entry] = await auditEntries({ action: "access_matrix.update", outcome: "success" });
    expect(entry.diff).toMatchObject({ before: [{ level: "limited" }], after: [{ level: "none" }] });
    const stale = await actorFor(owner.user.id, { verifiedAgoMs: 60 * 60_000 });
    await expect(updateMatrix(stale, [])).rejects.toThrow(StepUpRequiredError);
    await expect(updateMatrix(owner.actor, [{ roleKey: "sales", area: "nope", level: "none" }])).rejects.toThrow(
      ValidationError,
    );
  });
});

describe("11.4 user administration", () => {
  it("invites users; only an Owner grants admin roles; one email = one user", async () => {
    const owner = await userWithActor(["owner"]);
    const admin = await userWithActor(["admin_ops"]);
    const u = await adminCreateUser(admin.actor, {
      email: "New.Person@bizmastersolutions.lk",
      name: "New Person",
      roleKeys: ["sales"],
    });
    expect(u.email).toBe("new.person@bizmastersolutions.lk");
    await expect(
      adminCreateUser(admin.actor, { email: "x@bizmastersolutions.lk", name: "X Y", roleKeys: ["admin_ops"] }),
    ).rejects.toThrow(/Only an Owner/);
    await expect(
      adminCreateUser(owner.actor, { email: "new.person@bizmastersolutions.lk", name: "Dup", roleKeys: ["sales"] }),
    ).rejects.toThrow(/one email, one user/);
    const withPw = await adminCreateUser(owner.actor, {
      email: "pw@bizmastersolutions.lk",
      name: "Pw User",
      roleKeys: ["hr"],
      temporaryPassword: "temporary passphrase 1",
    });
    expect(withPw.mustChangePassword).toBe(true);
    await expect(
      adminCreateUser(owner.actor, {
        email: "pw2@bizmastersolutions.lk",
        name: "Pw Two",
        roleKeys: ["hr"],
        temporaryPassword: "short",
      }),
    ).rejects.toThrow(/12/);
    const list = await listUsers(admin.actor);
    expect(list.find((x) => x.email === "pw@bizmastersolutions.lk")).toMatchObject({
      hasPassword: true,
      twoFactorEnrolled: false,
      roleKeys: ["hr"],
    });
    expect(JSON.stringify(list)).not.toContain("$argon2");
  });

  it("deactivates (ending sessions) and reactivates; Admin/Ops cannot touch Owners", async () => {
    const owner = await userWithActor(["owner"]);
    const admin = await userWithActor(["admin_ops"]);
    await createUser(["admin_ops"]);
    const sales = await createUser(["sales"]);
    await actorFor(sales.id);
    await deactivateUser(admin.actor, sales.id, sales.version);
    expect(await prisma.session.count({ where: { userId: sales.id, revokedAt: null } })).toBe(0);
    await expect(deactivateUser(admin.actor, sales.id, sales.version + 1)).rejects.toThrow(/already deactivated/);
    await reactivateUser(admin.actor, sales.id, sales.version + 1);
    await expect(reactivateUser(admin.actor, sales.id, sales.version + 2)).rejects.toThrow(/already active/);
    await expect(deactivateUser(admin.actor, owner.user.id, 1)).rejects.toThrow(/Only an Owner/);
    await expect(deactivateUser(admin.actor, sales.id, 99)).rejects.toThrow(ConflictError);
  });

  it("resets 2FA, unlocks, resets passwords and revokes sessions", async () => {
    const owner = await userWithActor(["owner"]);
    const target = await createUser(["sales"]);
    await enrolTotp(target.id);
    await actorFor(target.id);
    await resetTwoFactor(owner.actor, target.id);
    expect(await prisma.twoFactorSecret.count({ where: { userId: target.id } })).toBe(0);
    await expect(resetTwoFactor(owner.actor, owner.user.id)).rejects.toThrow(/another admin/);

    await prisma.user.update({ where: { id: target.id }, data: { lockedUntil: new Date(Date.now() + 60_000) } });
    await unlockUser(owner.actor, target.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).lockedUntil).toBeNull();

    await setTemporaryPassword(owner.actor, target.id, "a fresh temporary passphrase");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).mustChangePassword).toBe(true);
    await expect(setTemporaryPassword(owner.actor, target.id, "short")).rejects.toThrow(/12/);

    await actorFor(target.id);
    expect(await revokeUserSessions(owner.actor, target.id)).toBe(1);
  });

  it("reports admin health: fewer than two admins shows the banner", async () => {
    const owner = await userWithActor(["owner"]);
    const health = await adminHealth(owner.actor);
    expect(health).toMatchObject({ activeAdmins: 1, minAdmins: 2, withoutTwoFactor: 1 });
  });

  it("manages delegations: own, or anyone's as an admin", async () => {
    const owner = await userWithActor(["owner"]);
    const sales = await userWithActor(["sales"]);
    const other = await createUser(["sales"]);
    const window = { startsAt: new Date(), endsAt: new Date(Date.now() + 86400_000), reason: "Leave" };
    await expect(
      createDelegation(sales.actor, { fromUserId: other.id, toUserId: sales.user.id, ...window }),
    ).rejects.toThrow(ForbiddenError);
    const d = await createDelegation(sales.actor, { fromUserId: sales.user.id, toUserId: other.id, ...window });
    await expect(
      createDelegation(sales.actor, { fromUserId: sales.user.id, toUserId: sales.user.id, ...window }),
    ).rejects.toThrow(/different person/);
    expect(await listDelegations(sales.actor)).toHaveLength(1);
    expect(await listDelegations(owner.actor)).toHaveLength(1);
    await endDelegation(sales.actor, d.id);
    expect(await listDelegations(owner.actor)).toHaveLength(0);
    expect((await activeUserOptions(sales.actor)).length).toBe(3);
  });
});

describe("17.10 the seed is idempotent and keeps configuration", () => {
  it("re-running creates nothing new and does not overwrite Owner edits", async () => {
    const counts = async () => ({
      roles: await prisma.role.count(),
      permissions: await prisma.permission.count(),
      rules: await prisma.approvalRule.count(),
      units: await prisma.businessUnit.count(),
      holidays: await prisma.holiday.count(),
    });
    const before = await counts();
    expect(before).toEqual({ roles: 6, permissions: 72, rules: 14, units: 7, holidays: 25 });
    await prisma.approvalRule.update({
      where: { id: "seed-rule-one-off-small" },
      data: { conditions: { maxAmount: "75000" } },
    });
    const sales = await prisma.role.findUniqueOrThrow({ where: { key: "sales" } });
    await prisma.permission.update({
      where: { roleId_area: { roleId: sales.id, area: "docs" } },
      data: { level: "none" },
    });

    await seedReference(prisma);
    expect(await counts()).toEqual(before);
    expect(
      (await prisma.approvalRule.findUniqueOrThrow({ where: { id: "seed-rule-one-off-small" } })).conditions,
    ).toEqual({ maxAmount: "75000" });
    expect((await readMatrix()).sales.docs).toBe("none");
    expect((await prisma.holiday.findMany({ where: { verified: true } })).length).toBe(0);
  });

  it("seeds the demo team idempotently", async () => {
    await seedDemoUsers(prisma);
    await seedDemoUsers(prisma);
    expect(await prisma.user.count()).toBe(9);
    expect(await prisma.user.count({ where: { passwordHash: { not: null } } })).toBe(0);
  });
});
