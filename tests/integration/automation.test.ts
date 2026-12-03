/** Ch.09 automation engine: AUT-E1, E2, E3, E5, editable thresholds, AUT-2/13/14/16 and the P-4 guard. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { emitEvent } from "@/server/events/outbox";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { systemActor } from "@/server/policies/actor";
import {
  listRules,
  listRuns,
  previewRule,
  runJob,
  setAutomationOn,
  setRuleEnabled,
  updateThreshold,
} from "@/server/automation/engine";
import { runMeetingPrompts, runMonthEnd, runQuarterStart, runRestoreTestReminder } from "@/server/automation/cadence";
import { JOBS } from "@/jobs/schedule";
import { createTask } from "@/server/services/tasks";
import { decideApproval } from "@/server/services/approvals";
import { recordPayment } from "@/server/services/finance/payments";
import { approveInvoice } from "@/server/services/finance/invoices";
import { markExpensePaid } from "@/server/services/finance/expenses";
import { proposeSalary } from "@/server/services/hr/compensation";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const job = (name: string) => JOBS.find((j) => j.name === name)!;

describe("AUT-E5 kill switches (Owner only)", () => {
  it("a disabled rule's job does nothing; the global switch stops every rule", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    const { actor: admin } = await userWithActor(["admin_ops"]);
    await createTask(owner, { title: "Old task", dueAt: at("2026-11-01T10:00:00") });
    const now = at("2026-11-27T02:00:00");
    await expect(setRuleEnabled(admin, "AUT-9", false)).rejects.toBeInstanceOf(ForbiddenError);
    await setRuleEnabled(owner, "AUT-9", false);
    expect(await runJob(job("tasks-escalate"), now)).toEqual({ skipped: "rule AUT-9 is off" });
    expect(await prisma.task.count({ where: { escalatedAt: { not: null } } })).toBe(0);
    await setRuleEnabled(owner, "AUT-9", true);
    await setAutomationOn(owner, false);
    expect(await runJob(job("tasks-escalate"), now)).toMatchObject({ skipped: expect.any(String) });
    await setAutomationOn(owner, true);
    await runJob(job("tasks-escalate"), now);
    expect(await prisma.task.count({ where: { escalatedAt: { not: null } } })).toBe(1);
    // AUT-E3: the run is logged with what it did.
    const runs = await listRuns(owner, "AUT-9");
    expect(runs[0]).toMatchObject({ status: "success" });
    // Jobs without a rule (maintenance) are never gated.
    await setAutomationOn(owner, false);
    expect(await runJob(job("maintenance-auth-cleanup"), now)).toMatchObject({ sessions: expect.any(Number) });
  });

  it("thresholds are edited by the Owner and read by the job (AUT-9 overdue days)", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    await createTask(owner, { title: "Four days late", dueAt: at("2026-11-23T10:00:00") });
    const now = at("2026-11-27T12:00:00");
    await runJob(job("tasks-escalate"), now);
    expect(await prisma.task.count({ where: { escalatedAt: { not: null } } })).toBe(0);
    await updateThreshold(owner, "AUT-9", "overdueDays", "3");
    await runJob(job("tasks-escalate"), now);
    expect(await prisma.task.count({ where: { escalatedAt: { not: null } } })).toBe(1);
    // A setting-backed threshold writes through to the setting.
    await updateThreshold(owner, "AUT-3", "proposalFollowUpWorkingDays", "4");
    const { rules } = await listRules(owner);
    expect(
      rules.find((r) => r.key === "AUT-3")!.thresholds.find((t) => t.key === "proposalFollowUpWorkingDays")!.value,
    ).toBe(4);
  });
});

describe("AUT-E1 / AUT-E3 event rules run once per event and log per record", () => {
  it("deal.won onboarding (AUT-4) is skipped while off and handled once when on", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const company = await prisma.company.create({ data: { name: "Matara Foods", normalizedName: "matara foods" } });
    const opp = await prisma.opportunity.create({
      data: { number: "OPP-2026-0001", companyId: company.id, title: "Website", ownerId: user.id, stage: "WON" },
    });
    const deal = await prisma.deal.create({
      data: {
        number: "DEAL-2026-0001",
        opportunityId: opp.id,
        outcome: "won",
        finalValue: "100000",
        paymentTerms: "100_advance",
        paymentSchedule: [{ label: "100% advance", pct: 100, trigger: "on_signing" }],
        wonAt: new Date(),
      },
    });
    await setRuleEnabled(owner, "AUT-4", false);
    await prisma.$transaction((tx) =>
      emitEvent(tx, { type: "deal.won", entityType: "Deal", entityId: deal.id, actor: null }),
    );
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    expect(await prisma.project.count()).toBe(0);
    expect((await prisma.automationRun.findFirstOrThrow({ where: { entityId: deal.id } })).status).toBe("skipped");
    await setRuleEnabled(owner, "AUT-4", true);
    const e = await prisma.$transaction((tx) =>
      emitEvent(tx, { type: "deal.won", entityType: "Deal", entityId: deal.id, actor: null }),
    );
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    expect(await prisma.project.count()).toBe(1);
    const run = await prisma.automationRun.findFirstOrThrow({ where: { dedupeKey: e, status: "success" } });
    expect(run.entityType).toBe("Deal");
    // Replaying the same event does not onboard twice.
    await prisma.domainEvent.update({ where: { id: e }, data: { processedAt: null } });
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    expect(await prisma.project.count()).toBe(1);
  });
});

describe("AUT-E2 dry run", () => {
  it("shows what a rule would do without changing anything", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    await createTask(owner, { title: "Very late", dueAt: at("2026-10-01T10:00:00") });
    const before = await prisma.task.findMany();
    const p = await previewRule(owner, "AUT-9");
    expect(p.summary).toMatch(/Would escalate 1 task/);
    expect(p.items[0].label).toContain("Very late");
    expect(await prisma.task.findMany()).toEqual(before);
    for (const r of (await listRules(owner)).rules)
      await expect(previewRule(owner, r.key)).resolves.toHaveProperty("summary");
  });
});

describe("calendar rules", () => {
  it("AUT-2 prompts the organiser an hour after a meeting, then reminds after a working day", async () => {
    const { user } = await userWithActor(["sales"]);
    const company = await prisma.company.create({ data: { name: "Jaffna Tech", normalizedName: "jaffna tech" } });
    await prisma.activity.create({
      data: {
        type: "meeting",
        subject: "Discovery meeting",
        occurredAt: at("2026-11-26T10:00:00"),
        companyId: company.id,
        ownerId: user.id,
      },
    });
    expect(await runMeetingPrompts(at("2026-11-26T11:30:00"))).toEqual({ prompts: 0, reminders: 0 });
    expect(await runMeetingPrompts(at("2026-11-26T12:05:00"))).toEqual({ prompts: 1, reminders: 0 });
    expect(await runMeetingPrompts(at("2026-11-27T12:30:00"))).toEqual({ prompts: 0, reminders: 1 });
    expect(await runMeetingPrompts(at("2026-11-27T13:30:00"))).toEqual({ prompts: 0, reminders: 0 });
  });

  it("AUT-13 quarter start, AUT-14 month end and AUT-16 restore test create their tasks once", async () => {
    const { user: owner } = await userWithActor(["owner"]);
    await userWithActor(["finance"]);
    await userWithActor(["admin_ops"]);
    expect((await runQuarterStart(at("2027-01-01T08:00:00"))).tasks).toBe(3);
    expect((await runQuarterStart(at("2027-01-04T08:00:00"))).tasks).toBe(0);
    expect((await runQuarterStart(at("2027-02-15T08:00:00"))).tasks).toBe(0);
    expect((await runMonthEnd(at("2026-12-01T08:00:00"))).tasks).toBe(2);
    expect((await runMonthEnd(at("2026-12-02T08:00:00"))).tasks).toBe(0);
    expect((await runRestoreTestReminder(at("2026-12-01T08:00:00"))).tasks).toBe(2);
    await prisma.restoreTest.create({
      data: {
        testedAt: at("2026-12-02T10:00:00"),
        testedById: owner.id,
        result: "pass",
        notes: "Restored to scratch DB",
        nextDueAt: new Date("2027-06-02T00:00:00Z"),
      },
    });
    expect((await runRestoreTestReminder(at("2026-12-09T08:00:00"))).tasks).toBe(0);
  });
});

describe("P-4: the system actor can never pay, approve, change salary or refund", () => {
  it("every human-only operation refuses the automation actor", async () => {
    const sys = systemActor("automation");
    await expect(
      recordPayment(sys, { companyId: "x", amount: "1", method: "cash", receivedOn: "2026-11-27" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(approveInvoice(sys, "x", 1)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(markExpensePaid(sys, "x", { paidOn: "2026-11-27", version: 1 })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(decideApproval(sys, "x", { decision: "approve", version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      proposeSalary(sys, "x", { basic: "1", allowance: "0", effectiveFrom: "2026-12-01", reason: "automated" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
