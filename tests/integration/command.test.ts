/** Ch.02 Command Centre scenarios MGT-S2, MGT-S6, MGT-S7, MGT-S8 + MGT-03/04/06/07 and the KPI formulas (7.9). */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { emitEvent } from "@/server/events/outbox";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { ceoDashboard, myDay, pipelineByStage } from "@/server/services/command";
import { createTask } from "@/server/services/tasks";
import { createGoal, goalProgress, listGoals, refreshGoals, updateGoal } from "@/server/services/goals";
import { decide, listDecisions, recordDecision, runDecisionReviews } from "@/server/services/decisions";
import { getKpi } from "@/server/kpi/definitions";
import { snapshotKpis, weeklyTrend } from "@/server/kpi/snapshots";
import { periodFromKey } from "@/lib/periods";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);

async function company(name = "Kandy Motors") {
  return prisma.company.create({ data: { name, normalizedName: name.toLowerCase() } });
}

let oppSeq = 0;
async function opp(
  ownerId: string,
  companyId: string,
  data: Partial<{
    stage: "NEW_LEAD" | "QUALIFIED" | "NEGOTIATION" | "WON" | "LOST";
    potentialValue: string;
    currency: string;
    fxRate: string;
    closedAt: Date;
    nextAction: string;
    nextActionDueAt: Date;
  }> = {},
) {
  oppSeq++;
  return prisma.opportunity.create({
    data: {
      number: `OPP-2026-${String(oppSeq).padStart(4, "0")}`,
      companyId,
      title: "Website",
      ownerId,
      nextAction: "Call",
      nextActionDueAt: at("2026-12-01T10:00:00"),
      ...data,
    },
  });
}

describe("MGT-S2 / MGT-07 an overdue task shows on the CEO dashboard", () => {
  it("counts in Overdue tasks and appears in Needs your attention as high (red dot)", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    const now = at("2026-11-27T10:00:00");
    await createTask(owner, { title: "Send the board pack", dueAt: at("2026-11-26T17:00:00"), priority: "normal" });
    await createTask(owner, { title: "Plan Q1", dueAt: at("2026-12-10T17:00:00") });
    const d = await ceoDashboard(owner, now);
    expect(d.tiles.overdueTasks).toBe(1);
    const item = d.attention.find((a) => a.title === "Send the board pack");
    expect(item?.priority).toBe("high");
    expect(d.attention[0].title).toBe("Send the board pack");
    expect(d.attention.some((a) => a.title === "Plan Q1")).toBe(false);
  });

  it("pipeline by stage groups open stages and this month's won / lost in LKR", async () => {
    const { user } = await userWithActor(["owner"]);
    const c = await company();
    await opp(user.id, c.id, { stage: "NEW_LEAD", potentialValue: "100000" });
    await opp(user.id, c.id, { stage: "QUALIFIED", potentialValue: "1000", currency: "USD", fxRate: "300" });
    await opp(user.id, c.id, { stage: "WON", potentialValue: "500000", closedAt: at("2026-11-20T10:00:00") });
    await opp(user.id, c.id, { stage: "LOST", potentialValue: "50000", closedAt: at("2026-10-20T10:00:00") });
    const bars = await pipelineByStage(at("2026-11-27T10:00:00"));
    expect(bars.map((b) => b.label)).toEqual(["Lead", "Qualified", "Proposal", "Negot.", "Won", "Lost"]);
    expect(bars.find((b) => b.label === "Qualified")).toMatchObject({ count: 1, value: "300000.00" });
    expect(bars.find((b) => b.label === "Won")).toMatchObject({ count: 1, kind: "won" });
    // Lost last month does not count this month.
    expect(bars.find((b) => b.label === "Lost")?.count).toBe(0);
  });
});

describe("MGT-S8 / MGT-11 only the Owner sees the CEO dashboard", () => {
  it("a Sales user is refused the CEO dashboard and gets their own My Day", async () => {
    const { actor: sales, user } = await userWithActor(["sales"]);
    const { actor: owner } = await userWithActor(["owner"]);
    await expect(ceoDashboard(sales)).rejects.toBeInstanceOf(ForbiddenError);
    const now = at("2026-11-27T10:00:00");
    await createTask(sales, { title: "Call Nimal", dueAt: at("2026-11-27T15:00:00") });
    await createTask(owner, { title: "Owner's own task", dueAt: at("2026-11-27T15:00:00") });
    const c = await company();
    await opp(user.id, c.id, {
      stage: "QUALIFIED",
      nextAction: "Book the meeting",
      nextActionDueAt: at("2026-11-26T10:00:00"),
    });
    const d = await myDay(sales, now);
    expect(d.today.map((t) => t.title)).toEqual(["Call Nimal"]);
    expect(d.attention.some((a) => a.kind === "opportunity" && a.title.includes("Book the meeting"))).toBe(true);
  });
});

describe("MGT-03 / MGT-S6 goals follow their KPI", () => {
  it("a Q4 revenue goal linked to revenue collected updates when a payment is recorded and shows on/off track", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const now = at("2026-11-27T10:00:00");
    const goal = await createGoal(
      owner,
      {
        title: "Q4 revenue LKR 10M",
        period: "quarter",
        periodKey: "2026-Q4",
        metricKey: "finance.revenue_collected",
        target: "10000000",
        ownerId: user.id,
      },
      now,
    );
    expect(goal.unit).toBe("lkr");
    expect(goal.actual?.toString()).toBe("0");
    const c = await company();
    const pay = await prisma.payment.create({
      data: {
        number: "PAY-2026-0001",
        companyId: c.id,
        amount: "2000",
        currency: "USD",
        fxRate: "300",
        method: "bank",
        receivedOn: new Date("2026-11-20T00:00:00Z"),
        recordedById: user.id,
        unallocated: "0",
      },
    });
    await prisma.$transaction((tx) =>
      emitEvent(tx, { type: "payment.recorded", entityType: "Payment", entityId: pay.id, actor: owner }),
    );
    await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
    const after = await prisma.goal.findUniqueOrThrow({ where: { id: goal.id } });
    expect(after.actual?.toString()).toBe("600000");
    // 6% achieved with ~63% of the quarter gone → behind.
    expect(goalProgress(after, now)).toMatchObject({ onTrack: false, label: "Behind" });
    const [listed] = await listGoals(owner, { periodKey: "2026-11" }, now);
    expect(listed.id).toBe(goal.id);
  });

  it("closes goals when the period ends; manual goals cannot be overwritten by a KPI and vice versa", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const manual = await createGoal(
      owner,
      {
        title: "Sign 3 ERP clients",
        period: "month",
        periodKey: "2026-11",
        target: "3",
        unit: "count",
        ownerId: user.id,
      },
      at("2026-11-02T10:00:00"),
    );
    const linked = await createGoal(
      owner,
      {
        title: "20 new leads",
        period: "month",
        periodKey: "2026-11",
        metricKey: "sales.new_leads",
        target: "20",
        ownerId: user.id,
      },
      at("2026-11-02T10:00:00"),
    );
    await expect(updateGoal(owner, linked.id, { actual: "25", version: linked.version + 1 })).rejects.toBeInstanceOf(
      ValidationError,
    );
    const v = (await prisma.goal.findUniqueOrThrow({ where: { id: manual.id } })).version;
    await updateGoal(owner, manual.id, { actual: "3", version: v });
    const res = await refreshGoals(at("2026-12-01T01:00:00"));
    expect(res.closed).toBe(2);
    expect((await prisma.goal.findUniqueOrThrow({ where: { id: manual.id } })).status).toBe("achieved");
    expect((await prisma.goal.findUniqueOrThrow({ where: { id: linked.id } })).status).toBe("missed");
  });

  it("limited Mgmt sees only goals assigned to them; Sales has no goals access", async () => {
    const { actor: owner, user: ownerUser } = await userWithActor(["owner"]);
    const { actor: fin, user: finUser } = await userWithActor(["finance"]);
    const { actor: sales } = await userWithActor(["sales"]);
    await createGoal(owner, {
      title: "Collections 95%",
      period: "quarter",
      periodKey: "2026-Q4",
      target: "95",
      unit: "pct",
      ownerId: finUser.id,
    });
    await createGoal(owner, {
      title: "Owner's strategic goal",
      period: "year",
      periodKey: "2026",
      target: "1",
      unit: "count",
      ownerId: ownerUser.id,
    });
    expect((await listGoals(fin)).map((g) => g.title)).toEqual(["Collections 95%"]);
    await expect(
      createGoal(fin, {
        title: "Mine",
        period: "month",
        periodKey: "2026-12",
        target: "1",
        unit: "count",
        ownerId: finUser.id,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listGoals(sales)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("MGT-04 / MGT-S7 decision register", () => {
  it("a pending decision past its review date creates one review task for its owner", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const d = await recordDecision(
      owner,
      {
        title: "Hire a second developer",
        context: "Two projects are late and the pipeline is growing.",
        options: "Hire now\nContract freelancer\nWait for Q1",
        ownerId: user.id,
        reviewDate: "2026-11-30",
      },
      at("2026-11-23T10:00:00"),
    );
    expect((await runDecisionReviews(at("2026-11-29T08:00:00"))).tasks).toBe(0);
    expect((await runDecisionReviews(at("2026-12-01T07:05:00"))).tasks).toBe(1);
    expect((await runDecisionReviews(at("2026-12-02T07:05:00"))).tasks).toBe(0);
    const task = await prisma.task.findFirstOrThrow({
      where: { relatedEntityType: "Decision", relatedEntityId: d.id },
    });
    expect(task.ownerId).toBe(user.id);
    expect(task.priority).toBe("high");
    // Deciding answers the reminder and needs a decision, rationale and review date.
    await expect(
      decide(
        owner,
        d.id,
        {
          outcome: "decided",
          rationale: "Late projects cost more than a salary.",
          reviewDate: "2027-03-01",
          version: d.version,
        },
        at("2026-12-01T10:00:00"),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    const decided = await decide(
      owner,
      d.id,
      {
        outcome: "decided",
        decision: "Hire a mid-level developer in January",
        rationale: "Late projects cost more than a salary.",
        reviewDate: "2027-03-01",
        version: d.version,
      },
      at("2026-12-01T10:00:00"),
    );
    expect(decided.status).toBe("decided");
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("done");
  });

  it("confidential decisions are hidden from limited Mgmt", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const { actor: admin } = await userWithActor(["admin_ops"]);
    await recordDecision(owner, {
      title: "Restructure sales commissions",
      context: "Commissions are not tied to collections.",
      options: "A\nB",
      ownerId: user.id,
      reviewDate: "2027-01-15",
      isConfidential: true,
    });
    await recordDecision(owner, {
      title: "Approve the new hosting vendor",
      context: "The current host had two outages.",
      options: "Stay\nMove",
      ownerId: user.id,
      reviewDate: "2027-01-15",
    });
    expect((await listDecisions(owner)).length).toBe(2);
    expect((await listDecisions(admin)).map((d) => d.title)).toEqual(["Approve the new hosting vendor"]);
    await expect(
      recordDecision(admin, {
        title: "x decision",
        context: "context long enough",
        options: "a",
        ownerId: user.id,
        reviewDate: "2027-01-15",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("7.9 KPI formulas", () => {
  it("win rate = won ÷ (won + lost) closed in the period; weighted pipeline uses stage probabilities", async () => {
    const { user } = await userWithActor(["owner"]);
    const c = await company();
    const nov = periodFromKey("2026-11");
    await opp(user.id, c.id, { stage: "WON", potentialValue: "300000", closedAt: at("2026-11-10T10:00:00") });
    await opp(user.id, c.id, { stage: "LOST", potentialValue: "100000", closedAt: at("2026-11-11T10:00:00") });
    await opp(user.id, c.id, { stage: "LOST", potentialValue: "100000", closedAt: at("2026-11-12T10:00:00") });
    await opp(user.id, c.id, { stage: "NEGOTIATION", potentialValue: "200000" });
    await opp(user.id, c.id, { stage: "NEW_LEAD", potentialValue: "100000" });
    const now = at("2026-11-27T10:00:00");
    expect((await getKpi("sales.win_rate").compute(prisma, nov, now))?.toString()).toBe("33.3");
    expect((await getKpi("sales.win_rate_value").compute(prisma, nov, now))?.toString()).toBe("60");
    // 200,000 × 75% + 100,000 × 5%
    expect((await getKpi("sales.pipeline_weighted").compute(prisma, nov, now))?.toString()).toBe("155000");
    expect((await getKpi("health.open_opps_complete").compute(prisma, nov, now))?.toString()).toBe("100");
    // No closed deals in October → no win rate, not 0%.
    expect(await getKpi("sales.win_rate").compute(prisma, periodFromKey("2026-10"), now)).toBeNull();
  });

  it("the nightly snapshot stores month-to-date flows and daily + weekly stocks for trends", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    await createTask(owner, { title: "Very late", dueAt: at("2026-11-10T10:00:00") });
    const now = at("2026-11-27T23:45:00");
    const res = await snapshotKpis(now);
    expect(res.stored).toBeGreaterThan(10);
    const snap = await prisma.kpiSnapshot.findUniqueOrThrow({
      where: { key_period: { key: "health.overdue_tasks_7d", period: "2026-W48" } },
    });
    expect(snap.value.toString()).toBe("1");
    const trend = await weeklyTrend("health.overdue_tasks_7d", 12, now);
    expect(trend).toHaveLength(12);
    expect(trend[11]).toEqual({ period: "2026-W48", value: 1 });
    expect(trend[0].value).toBeNull();
  });
});
