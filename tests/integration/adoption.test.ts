/** Ch.10 + Ch.12–15 Setup & adoption: ADP-01, ADP-04..08, system health targets and AUT-16 restore tests. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import {
  addTool,
  adoptionOverview,
  healthPage,
  maturity,
  recordRestoreTest,
  retireTool,
  rollout,
  runRiskReviews,
  setChecklistItem,
  setDeliverable,
  submitFeedback,
  systemHealth,
  updateHealthTargets,
  updateRisk,
  usageByUser,
} from "@/server/services/adoption";
import { decideApproval } from "@/server/services/approvals";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { createTask } from "@/server/services/tasks";
import { readSetting, updateSetting } from "@/server/services/settings";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const NOW = at("2026-11-27T10:00:00");
const NEXT = { nextAction: "Follow up", nextActionDueAt: at("2026-12-02T10:00:00") };

async function team() {
  const owner = await userWithActor(["owner"], { now: NOW });
  const ops = await userWithActor(["admin_ops"], { now: NOW });
  const sales = await userWithActor(["sales"], { now: NOW });
  return { owner, ops, sales };
}

describe("ADP-01 the maturity level is worked out from the data", () => {
  it("climbs from memory-based to process-based as the records appear, and warns about skipping levels", async () => {
    expect((await maturity(NOW)).level).toBe(1);
    const t = await team();
    expect((await maturity(NOW)).level).toBe(1);
    await createTask(t.owner.actor, { title: "Start using the system", dueAt: at("2026-11-30T17:00:00") });
    const two = await maturity(NOW);
    expect(two).toMatchObject({ level: 2, name: "Tool-based", skipping: false });

    await prisma.reviewPack.create({
      data: { cadence: "monthly", period: "2026-10", status: "provisional", data: {} },
    });
    expect((await maturity(NOW)).skipping).toBe(true);

    await prisma.renewalItem.create({
      data: {
        kind: "domain",
        name: "bizmaster.lk",
        provider: "LK Domain Registry",
        cost: "6500",
        billingCycle: "annual",
        renewalDate: new Date("2027-03-01T00:00:00Z"),
        ownerId: t.owner.user.id,
        ...NEXT,
      },
    });
    expect((await maturity(NOW)).facts.process).toBe(false);
    await prisma.sop.create({
      data: {
        title: "Renewal handling",
        ownerId: t.owner.user.id,
        reviewDueAt: new Date("2027-05-01T00:00:00Z"),
        status: "published",
      },
    });
    const company = await prisma.company.create({ data: { name: "Lanka Tiles", normalizedName: "lanka tiles" } });
    await prisma.opportunity.create({
      data: { number: "OPP-2026-0001", companyId: company.id, title: "Website", ownerId: t.sales.user.id, ...NEXT },
    });
    const three = await maturity(NOW);
    expect(three).toMatchObject({ level: 3, name: "Process-based", skipping: false });
    // Automated needs ≥ 6 system rules running for 30 days.
    expect(three.facts.automated).toBe(false);
  });

  it("the checklist detects what's already done; only adoption Full ticks items", async () => {
    const t = await team();
    await prisma.renewalItem.create({
      data: {
        kind: "domain",
        name: "bizmaster.lk",
        provider: "LK Domain Registry",
        cost: "6500",
        billingCycle: "annual",
        renewalDate: new Date("2027-03-01T00:00:00Z"),
        ownerId: t.owner.user.id,
        ...NEXT,
      },
    });
    const o = await adoptionOverview(t.ops.actor, NOW);
    const reg = o.items.find((i) => i.key === "w1_renewals_register")!;
    expect(reg.detected).toBe(true);
    expect(reg.done).toBe(false);
    expect(o.items.find((i) => i.key === "w1_2fa")?.detected).toBe(false);
    await expect(setChecklistItem(t.sales.actor, reg.id, { done: true })).rejects.toBeInstanceOf(ForbiddenError);
    const done = await setChecklistItem(t.ops.actor, reg.id, { done: true, ownerId: t.ops.user.id });
    expect(done).toMatchObject({ done: true, doneById: t.ops.user.id, ownerId: t.ops.user.id });
    expect(
      await prisma.auditLog.count({ where: { action: "adoption.checklist", entityId: reg.id, outcome: "success" } }),
    ).toBe(1);
  });
});

describe("ADP-06 every external tool has an owner and a reason; a new one needs the Owner", () => {
  it("a team member's request waits for the Owner's approval; the Owner records directly", async () => {
    const t = await team();
    const input = {
      name: "Canva",
      reason: "Social media graphics",
      dataStored: "Brand assets, post drafts",
      sorCategory: "design",
      ownerId: t.sales.user.id,
    };
    await expect(addTool(t.sales.actor, { ...input, reason: "x" })).rejects.toBeInstanceOf(ValidationError);
    const req = await addTool(t.sales.actor, input, true, NOW);
    expect(req.status).toBe("requested");
    const approval = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.approvalRequestId! } });
    expect(approval).toMatchObject({
      type: "tool_request",
      subjectType: "ToolInventory",
      subjectId: req.id,
      approverRoleKey: "owner",
    });
    await decideApproval(t.owner.actor, approval.id, { decision: "approve", version: approval.version }, NOW);
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    expect((await prisma.toolInventory.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("in_use");

    const own = await addTool(t.owner.actor, { ...input, name: "Zoom" }, false, NOW);
    expect(own.status).toBe("in_use");
    expect(own.approvalRequestId).toBeNull();
    // Admin/Ops (adoption Full) records a tool that's already in use without an approval.
    const existing = await addTool(t.ops.actor, { ...input, name: "WhatsApp Business" }, true, NOW);
    expect(existing.status).toBe("in_use");
    await expect(retireTool(t.sales.actor, existing.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await retireTool(t.ops.actor, existing.id)).status).toBe("retired");
  });

  it("a rejected request is marked rejected", async () => {
    const t = await team();
    const req = await addTool(
      t.sales.actor,
      {
        name: "Trello",
        reason: "Track content tasks",
        dataStored: "Task cards",
        sorCategory: "tasks",
        ownerId: t.sales.user.id,
      },
      false,
      NOW,
    );
    const approval = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: req.approvalRequestId! } });
    await decideApproval(
      t.owner.actor,
      approval.id,
      { decision: "reject", version: approval.version, comment: "Use system tasks instead" },
      NOW,
    );
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    expect((await prisma.toolInventory.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("rejected");
  });
});

describe("ADP-07 feedback and usage", () => {
  it("anonymous feedback stores no user; only adoption Full reads feedback and usage", async () => {
    const t = await team();
    await expect(submitFeedback(t.sales.actor, { message: "ok" })).rejects.toBeInstanceOf(ValidationError);
    await expect(
      submitFeedback(t.sales.actor, { message: "Too many clicks to log a call", rating: 9 }),
    ).rejects.toBeInstanceOf(ValidationError);
    const anon = await submitFeedback(t.sales.actor, {
      message: "Too many clicks to log a call",
      rating: 3,
      anonymous: true,
    });
    expect(anon.userId).toBeNull();
    const named = await submitFeedback(t.sales.actor, { message: "The renewals list is great" });
    expect(named.userId).toBe(t.sales.user.id);
    expect((await adoptionOverview(t.sales.actor, NOW)).feedback).toEqual([]);
    expect((await adoptionOverview(t.ops.actor, NOW)).feedback).toHaveLength(2);
    await expect(usageByUser(t.sales.actor, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await createTask(t.sales.actor, { title: "Call Nimal", dueAt: at("2026-11-28T10:00:00") });
    const usage = await usageByUser(t.ops.actor, new Date());
    const s = usage.find((u) => u.id === t.sales.user.id)!;
    expect(s.logins).toBe(1);
    expect(s.created).toBeGreaterThanOrEqual(1);
  });
});

describe("ADP-04 the 16-week rollout tracker", () => {
  it("places the phases on the calendar from the start date and tracks deliverables", async () => {
    const t = await team();
    const empty = await rollout(t.sales.actor, NOW);
    expect(empty.start).toBeNull();
    expect(empty.week).toBeNull();
    const current = await readSetting(prisma, "adoption.rollout");
    await updateSetting(
      t.owner.actor,
      "adoption.rollout",
      { ...current.value, startDate: "2026-10-05" },
      current.version,
    );
    const r = await rollout(t.sales.actor, NOW);
    expect(r.week).toBe(8);
    const first = r.phases[0];
    expect(first.weekStart).toBe(1);
    expect(first.startsOn).toBe("2026-10-05");
    const d = first.deliverables[0];
    await expect(setDeliverable(t.sales.actor, d.id, { done: true })).rejects.toBeInstanceOf(ForbiddenError);
    await setDeliverable(t.ops.actor, d.id, { done: true });
    expect((await rollout(t.ops.actor, NOW)).phases[0].done).toBe(1);
  });
});

describe("ADP-05 the risk register", () => {
  it("an open risk needs a review date; a passed review date makes one task for its owner", async () => {
    const t = await team();
    const risk = await prisma.risk.findUniqueOrThrow({ where: { key: "low_adoption" } });
    await expect(
      updateRisk(t.ops.actor, risk.id, { status: "open", mitigation: risk.mitigation, reviewDate: "" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      updateRisk(t.sales.actor, risk.id, { status: "open", mitigation: risk.mitigation, reviewDate: "2026-11-25" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await updateRisk(t.ops.actor, risk.id, {
      status: "monitoring",
      ownerId: t.ops.user.id,
      mitigation: risk.mitigation,
      reviewDate: "2026-11-25",
    });
    expect(await runRiskReviews(at("2026-11-24T07:00:00"))).toEqual({ tasks: 0 });
    expect(await runRiskReviews(NOW)).toEqual({ tasks: 1 });
    expect(await runRiskReviews(NOW)).toEqual({ tasks: 0 });
    const task = await prisma.task.findFirstOrThrow({ where: { relatedEntityType: "Risk", relatedEntityId: risk.id } });
    expect(task.ownerId).toBe(t.ops.user.id);
    // A risk without an owner goes to the Owner; a closed risk makes no task.
    const dirty = await prisma.risk.findUniqueOrThrow({ where: { key: "dirty_data" } });
    await updateRisk(t.ops.actor, dirty.id, { status: "open", mitigation: dirty.mitigation, reviewDate: "2026-11-26" });
    await updateRisk(t.ops.actor, risk.id, { status: "closed", mitigation: risk.mitigation, reviewDate: "2026-11-01" });
    expect(await runRiskReviews(NOW)).toEqual({ tasks: 1 });
    expect((await prisma.task.findFirstOrThrow({ where: { relatedEntityId: dirty.id } })).ownerId).toBe(
      t.owner.user.id,
    );
  });
});

describe("Ch.10 system health and AUT-16 restore tests", () => {
  it("targets are the Owner's to calibrate and decide pass / fail", async () => {
    const t = await team();
    await createTask(t.owner.actor, { title: "Old task", dueAt: at("2026-11-10T10:00:00") });
    const before = (await systemHealth(NOW)).rows.find((r) => r.key === "health.overdue_tasks_7d")!;
    expect(before).toMatchObject({ value: "1", target: 0, ok: false });
    await expect(updateHealthTargets(t.ops.actor, { overdueTasks7d: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    await updateHealthTargets(t.owner.actor, { overdueTasks7d: 2 });
    const after = (await systemHealth(NOW)).rows.find((r) => r.key === "health.overdue_tasks_7d")!;
    expect(after).toMatchObject({ target: 2, ok: true });
    const page = await healthPage(t.sales.actor, NOW);
    expect(page.health.rows).toHaveLength(5);
    expect(page.health.trend).toHaveLength(12);
  });

  it("an Admin records a restore test: next one due in six months, the reminder task closes", async () => {
    const t = await team();
    await prisma.task.create({
      data: {
        title: "Run the six-monthly restore test",
        ownerId: t.ops.user.id,
        dueAt: NOW,
        sourceKey: "restore-test:2026-H2",
        source: "automation",
      },
    });
    await expect(
      recordRestoreTest(t.sales.actor, {
        testedOn: "2026-11-26",
        result: "pass",
        notes: "Restored last night's dump to staging",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      recordRestoreTest(t.ops.actor, { testedOn: "2026-11-26", result: "pass", notes: "short" }),
    ).rejects.toBeInstanceOf(ValidationError);
    const pass = await recordRestoreTest(t.ops.actor, {
      testedOn: "2026-11-26",
      result: "pass",
      notes: "Restored last night's dump to staging; invoices and renewals checked",
    });
    expect(pass.nextDueAt.toISOString().slice(0, 10)).toBe("2027-05-26");
    expect((await prisma.task.findUniqueOrThrow({ where: { sourceKey: "restore-test:2026-H2" } })).status).toBe("done");
    const fail = await recordRestoreTest(t.ops.actor, {
      testedOn: "2026-11-27",
      result: "fail",
      notes: "Dump was truncated — backup job fixed, retest next week",
    });
    expect(fail.nextDueAt.toISOString().slice(0, 10)).toBe("2026-12-04");
  });
});
