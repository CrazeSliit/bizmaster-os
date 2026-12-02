/**
 * 5.6 Approvals engine + P-2 (owner · next action · due date) + P-4 (never automatic).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/errors";
import { systemActor } from "@/server/policies/actor";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import {
  decideApproval,
  listApprovalRules,
  listApprovals,
  pendingCount,
  requestApproval,
  runApprovalEscalations,
  saveApprovalRule,
  withdrawApproval,
} from "@/server/services/approvals";
import { createDelegation } from "@/server/services/users";
import { actorFor, auditEntries, createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const expense = (over: Record<string, unknown> = {}) => ({
  type: "expense_one_off" as const,
  subjectType: "Expense",
  subjectId: `exp_${Math.random().toString(36).slice(2)}`,
  title: "New office chairs",
  reason: "Two chairs broke",
  amount: "35000.00",
  currency: "LKR",
  ...over,
});

async function team() {
  const owner = await userWithActor(["owner"]);
  const finance = await userWithActor(["finance"]);
  const requester = await userWithActor(["admin_ops"]);
  return { owner, finance, requester };
}

describe("5.6 routing via the approval rules table", () => {
  it("one-off below LKR 50,000 → Finance; at or above → Owner", async () => {
    const { owner, finance, requester } = await team();
    const small = await requestApproval(requester.actor, expense());
    expect(small.ownerId).toBe(finance.user.id);
    expect(small.ruleId).toBe("seed-rule-one-off-small");
    const large = await requestApproval(requester.actor, expense({ amount: "50000" }));
    expect(large.ownerId).toBe(owner.user.id);
  });

  it("converts foreign currency to LKR before applying thresholds", async () => {
    const { owner, requester } = await team();
    // USD 200 × 300 = LKR 60,000 → Owner.
    const r = await requestApproval(requester.actor, expense({ amount: "200", currency: "USD", fxRate: "300" }));
    expect(r.ownerId).toBe(owner.user.id);
    expect(r.context).toMatchObject({ baseAmount: "60000" });
    await expect(requestApproval(requester.actor, expense({ amount: "200", currency: "USD" }))).rejects.toThrow(
      /exchange rate/,
    );
  });

  it("salary changes go to an Owner even if a rule is edited to say otherwise", async () => {
    const { owner } = await team();
    const hr = await userWithActor(["hr"]);
    await prisma.approvalRule.update({ where: { id: "seed-rule-salary" }, data: { approverRoleKey: "finance" } });
    const r = await requestApproval(hr.actor, {
      type: "salary_change",
      subjectType: "Employee",
      subjectId: "emp_1",
      title: "Raise for EMP-2026-0003",
      reason: "Annual review",
    });
    expect(r.ownerId).toBe(owner.user.id);
  });

  it("spreads role-based approvals across the role (least loaded first)", async () => {
    const { finance, requester } = await team();
    const finance2 = await userWithActor(["finance"]);
    const a = await requestApproval(requester.actor, expense());
    const b = await requestApproval(requester.actor, expense());
    expect(new Set([a.ownerId, b.ownerId])).toEqual(new Set([finance.user.id, finance2.user.id]));
  });

  it("no self-approval: a Finance requester's request goes to the other Finance user or the Owner", async () => {
    const { owner, finance } = await team();
    const r = await requestApproval(finance.actor, expense());
    expect(r.ownerId).toBe(owner.user.id);
  });

  it("refuses when nobody but the requester could approve", async () => {
    const solo = await userWithActor(["owner"]);
    await expect(requestApproval(solo.actor, expense({ amount: "90000" }))).rejects.toThrow(/No one else can approve/);
  });

  it("refuses a second pending request for the same item", async () => {
    const { requester } = await team();
    const input = expense();
    await requestApproval(requester.actor, input);
    await expect(requestApproval(requester.actor, input)).rejects.toThrow(/already has a pending/);
  });
});

describe("P-2 a pending approval always has owner, next action and due date", () => {
  it("sets them on create — due in 2 working days", async () => {
    const { requester } = await team();
    const now = new Date("2026-11-27T05:00:00Z"); // Friday 10:30 Colombo
    const r = await requestApproval(requester.actor, expense(), now);
    expect(r.ownerId).toBeTruthy();
    expect(r.nextAction).toBe("Approve or reject: New office chairs");
    expect(r.nextActionDueAt?.toISOString()).toBe("2026-12-01T05:00:00.000Z"); // Tuesday 10:30
  });

  it("the database itself rejects an open approval without them (check constraint)", async () => {
    const { requester } = await team();
    const r = await requestApproval(requester.actor, expense());
    await expect(prisma.approvalRequest.update({ where: { id: r.id }, data: { nextAction: null } })).rejects.toThrow(
      /open_requires_owner_next_action/,
    );
    await expect(prisma.approvalRequest.update({ where: { id: r.id }, data: { ownerId: null } })).rejects.toThrow();
  });
});

describe("5.6 deciding — human only, step-up for money, segregation of duties", () => {
  it("the approver approves with a fresh step-up; requester is notified; audited", async () => {
    const { finance, requester } = await team();
    const r = await requestApproval(requester.actor, expense());
    const decided = await decideApproval(finance.actor, r.id, { decision: "approve", version: r.version });
    expect(decided).toMatchObject({ status: "approved", decidedById: finance.user.id, nextAction: null });
    await dispatchPendingEvents();
    const notes = await prisma.notification.findMany({ where: { userId: requester.user.id } });
    expect(notes.map((n) => n.title)).toContain("Approved");
    expect(await auditEntries({ action: "approval.approved", entityId: r.id })).toHaveLength(1);
  });

  it("E-87 money approvals need the sign-in 2FA only — no new code after 15 minutes", async () => {
    const { finance, requester } = await team();
    const r = await requestApproval(requester.actor, expense());
    const earlier = await actorFor(finance.user.id, { verifiedAgoMs: 20 * 60_000 });
    await decideApproval(earlier, r.id, { decision: "approve", version: r.version });
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("approved");
  });

  it("P-4: the automation/system actor can raise a request but never decide one", async () => {
    const { finance, requester } = await team();
    const sys = systemActor("automation.test");
    const r = await requestApproval(sys, { ...expense(), onBehalfOfUserId: requester.user.id });
    expect(r.requestedById).toBe(requester.user.id);
    await expect(decideApproval(sys, r.id, { decision: "approve", version: r.version })).rejects.toThrow(
      ForbiddenError,
    );
    const [denied] = await auditEntries({ outcome: "denied", entityId: r.id });
    expect(denied.diff).toMatchObject({ meta: { reason: expect.stringContaining("P-4") } });
    await expect(requestApproval(sys, expense())).rejects.toThrow(/onBehalfOfUserId/);
    expect(finance).toBeTruthy();
  });

  it("only the current approver decides; never your own request; Owner-only types need an Owner", async () => {
    const { owner, finance, requester } = await team();
    const r = await requestApproval(requester.actor, expense());
    await expect(decideApproval(owner.actor, r.id, { decision: "approve", version: 1 })).rejects.toThrow(
      /assigned to someone else/,
    );
    await expect(decideApproval(requester.actor, r.id, { decision: "approve", version: 1 })).rejects.toThrow(
      /your own request/,
    );

    const hr = await userWithActor(["hr"]);
    const salary = await requestApproval(hr.actor, {
      type: "salary_change",
      subjectType: "Employee",
      subjectId: "e1",
      title: "Raise",
      reason: "Review",
    });
    // Force a non-owner as approver to prove the decide-time guard.
    await prisma.approvalRequest.update({ where: { id: salary.id }, data: { ownerId: finance.user.id } });
    await expect(
      decideApproval(finance.actor, salary.id, { decision: "approve", version: salary.version }),
    ).rejects.toThrow(/Only an Owner/);
  });

  it("rejecting needs a reason; a stale version conflicts; decided requests are closed", async () => {
    const { finance, requester } = await team();
    const r = await requestApproval(requester.actor, expense());
    await expect(decideApproval(finance.actor, r.id, { decision: "reject", version: 1 })).rejects.toThrow(
      /why you are rejecting/,
    );
    await expect(decideApproval(finance.actor, r.id, { decision: "approve", version: 7 })).rejects.toThrow(
      ConflictError,
    );
    await decideApproval(finance.actor, r.id, { decision: "reject", comment: "Use the spare chairs", version: 1 });
    await expect(decideApproval(finance.actor, r.id, { decision: "approve", version: 2 })).rejects.toThrow(
      /already rejected/,
    );
  });

  it("the requester can withdraw a pending request; nobody else can", async () => {
    const { finance, requester } = await team();
    const r = await requestApproval(requester.actor, expense());
    await expect(withdrawApproval(finance.actor, r.id, 1)).rejects.toThrow(ForbiddenError);
    await withdrawApproval(requester.actor, r.id, 1);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("withdrawn");
    await expect(withdrawApproval(requester.actor, r.id, 2)).rejects.toThrow(/already withdrawn/);
  });
});

describe("5.6 delegation and escalation", () => {
  it("routes to the delegate while the approver is away", async () => {
    const { finance, requester } = await team();
    const delegate = await userWithActor(["finance"]);
    // Make the primary the only candidate the router would choose, then delegate.
    await prisma.roleAssignment.deleteMany({ where: { userId: delegate.user.id } });
    await prisma.roleAssignment.create({
      data: { userId: delegate.user.id, roleId: (await prisma.role.findUniqueOrThrow({ where: { key: "sales" } })).id },
    });
    await createDelegation(finance.actor, {
      fromUserId: finance.user.id,
      toUserId: delegate.user.id,
      startsAt: new Date(Date.now() - 3600_000),
      endsAt: new Date(Date.now() + 86400_000),
      reason: "Annual leave",
    });
    const r = await requestApproval(requester.actor, expense());
    expect(r.ownerId).toBe(delegate.user.id);
    expect(r.delegatedFromId).toBe(finance.user.id);
  });

  it("Owner-only approvals are not delegated to a non-Owner", async () => {
    const { owner } = await team();
    const hr = await userWithActor(["hr"]);
    const sales = await createUser(["sales"]);
    await createDelegation(owner.actor, {
      fromUserId: owner.user.id,
      toUserId: sales.id,
      startsAt: new Date(Date.now() - 1000),
      endsAt: new Date(Date.now() + 86400_000),
      reason: "Travel",
    });
    const r = await requestApproval(hr.actor, {
      type: "contract",
      subjectType: "Contract",
      subjectId: "c1",
      title: "Vendor MSA",
      reason: "Renewal",
    });
    expect(r.ownerId).toBe(owner.user.id);
  });

  it("reminds after 2 working days and escalates to an Owner after 5", async () => {
    const { owner, finance, requester } = await team();
    const created = new Date("2026-11-23T04:00:00Z"); // Monday 09:30 Colombo
    const r = await requestApproval(requester.actor, expense(), created);
    expect(r.ownerId).toBe(finance.user.id);

    // Tue 24 Nov is Il Full Moon Poya (seeded holiday) and does not count.
    const wed = new Date("2026-11-25T12:00:00Z"); // Wed 17:30 → Mon + Wed = 1.9 working days
    expect(await runApprovalEscalations(wed)).toEqual({ reminded: 0, escalated: 0, rerouted: 0 });
    const thu = new Date("2026-11-26T12:00:00Z"); // Thu 17:30 → 2.9 working days
    expect(await runApprovalEscalations(thu)).toEqual({ reminded: 1, escalated: 0, rerouted: 0 });
    expect(await runApprovalEscalations(thu)).toEqual({ reminded: 0, escalated: 0, rerouted: 0 });

    const nextTue = new Date("2026-12-01T06:00:00Z"); // Tue 11:30 → 5.2 working days
    expect(await runApprovalEscalations(nextTue)).toEqual({ reminded: 0, escalated: 1, rerouted: 0 });
    const after = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(after).toMatchObject({ ownerId: owner.user.id, priority: "high" });

    await dispatchPendingEvents();
    const types = (
      await prisma.notification.findMany({ where: { userId: { in: [owner.user.id, finance.user.id] } } })
    ).map((n) => n.type);
    expect(types).toEqual(expect.arrayContaining(["approval.requested", "approval.reminder", "approval.escalated"]));
  });

  it("re-routes when the approver is deactivated", async () => {
    const { owner, finance, requester } = await team();
    const r = await requestApproval(requester.actor, expense());
    await prisma.user.update({ where: { id: finance.user.id }, data: { status: "deactivated" } });
    expect((await runApprovalEscalations()).rerouted).toBe(1);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: r.id } })).ownerId).toBe(owner.user.id);
  });
});

describe("approval lists and rules", () => {
  it("scopes lists: waiting for me, requested by me, all (Owner only)", async () => {
    const { owner, finance, requester } = await team();
    await requestApproval(requester.actor, expense());
    expect(await listApprovals(finance.actor, "waiting")).toHaveLength(1);
    expect(await listApprovals(requester.actor, "requested")).toHaveLength(1);
    expect(await listApprovals(requester.actor, "waiting")).toHaveLength(0);
    expect(await listApprovals(owner.actor, "all")).toHaveLength(1);
    await expect(listApprovals(finance.actor, "all")).rejects.toThrow(ForbiddenError);
    expect(await pendingCount(finance.actor)).toBe(1);
  });

  it("only the Owner edits rules; Owner-only types stay with the Owner", async () => {
    const { owner, finance } = await team();
    const admin = await userWithActor(["admin_ops"]);
    expect((await listApprovalRules(admin.actor)).length).toBeGreaterThan(10);
    await expect(listApprovalRules(finance.actor)).rejects.toThrow(ForbiddenError);
    const rule = {
      name: "Software under 10k → Finance",
      type: "expense_recurring",
      priority: 5,
      approverRoleKey: "finance",
      conditions: { maxAmount: "10000", categoryKeys: ["software"] },
      active: true,
    };
    await expect(saveApprovalRule(admin.actor, null, rule)).rejects.toThrow(ForbiddenError);
    const created = await saveApprovalRule(owner.actor, null, rule);
    const updated = await saveApprovalRule(owner.actor, created.id, { ...rule, priority: 6 }, created.version);
    expect(updated.priority).toBe(6);
    await expect(saveApprovalRule(owner.actor, created.id, rule, 1)).rejects.toThrow(ConflictError);
    await expect(saveApprovalRule(owner.actor, null, { ...rule, type: "contract" })).rejects.toThrow(
      /always go to the Owner/,
    );
    await expect(
      saveApprovalRule(owner.actor, null, { ...rule, conditions: { minAmount: "9", maxAmount: "1" } }),
    ).rejects.toThrow(ValidationError);
  });
});
