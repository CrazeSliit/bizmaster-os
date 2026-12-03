/** Ch.06 renewals: REN-S1..S8, S10 + REN-07 (paid → linked expense) + REN-09 wizard. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { decideApproval } from "@/server/services/approvals";
import {
  activateRenewal,
  addCycle,
  bulkAddDomains,
  cancelRenewal,
  completeAudit,
  confirmBudget,
  createRenewal,
  listRenewals,
  markRenewalPaid,
  planNextAction,
  preparePayment,
  renewalCounts,
  reviewAuditItem,
  runQuarterlyAudit,
  runRenewalReminders,
  type RenewalInput,
} from "@/server/services/renewals";
import { loadCalendar } from "@/server/services/calendar";
import { actorFor, createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const PDF = { name: "receipt.pdf", bytes: Buffer.from("%PDF-1.4\n% test receipt\n") };

async function team() {
  const owner = await userWithActor(["owner"]);
  const admin = await userWithActor(["admin_ops"]);
  const finance = await userWithActor(["finance"]);
  return { owner, admin, finance };
}

function domain(ownerId: string, over: Partial<RenewalInput> = {}): RenewalInput {
  return {
    kind: "domain",
    name: "bizmastersolutions.lk",
    provider: "LK Domain Registry",
    ownerId,
    cost: "4500",
    billingCycle: "annual",
    renewalDate: "2027-03-01",
    ...over,
  };
}

const tasksFor = (id: string) =>
  prisma.task.findMany({
    where: { relatedEntityType: "RenewalItem", relatedEntityId: id },
    orderBy: { createdAt: "asc" },
  });

describe("REN-S1 reminders on 90/60/30/7 days, working-day adjusted, 7-day urgent", () => {
  it("fires each stage once, to the owner, on the right day", async () => {
    const { admin } = await team();
    const item = await createRenewal(admin.actor, domain(admin.user.id), at("2026-11-27T10:00:00"));
    expect(item.number).toMatch(/^REN-2026-\d{4}$/);
    expect(item.nextAction).toBe("Review need and price: bizmastersolutions.lk");

    expect((await runRenewalReminders(at("2026-11-30T07:00:00"))).stageTasks).toBe(0);
    // 90 days before 2027-03-01 = Tue 2026-12-01.
    expect((await runRenewalReminders(at("2026-12-01T07:00:00"))).stageTasks).toBe(1);
    expect((await runRenewalReminders(at("2026-12-01T15:00:00"))).stageTasks).toBe(0);
    // 60 days = Thu 2026-12-31; 30 days = Sat 2027-01-30 → Fri 2027-01-29; 7 days = Mon 2027-02-22.
    expect((await runRenewalReminders(at("2026-12-31T07:00:00"))).stageTasks).toBe(1);
    expect((await runRenewalReminders(at("2027-01-28T07:00:00"))).stageTasks).toBe(0);
    expect((await runRenewalReminders(at("2027-01-29T07:00:00"))).stageTasks).toBe(1);
    expect((await runRenewalReminders(at("2027-02-22T07:00:00"))).stageTasks).toBe(1);

    const tasks = await tasksFor(item.id);
    expect(tasks.map((t) => t.title)).toEqual([
      "Review need and price: bizmastersolutions.lk",
      "Confirm budget: bizmastersolutions.lk",
      "Prepare payment: bizmastersolutions.lk (due 2027-03-01)",
      "Urgent — pay before 2027-03-01: bizmastersolutions.lk",
    ]);
    expect(tasks.every((t) => t.ownerId === admin.user.id)).toBe(true);
    expect(tasks[3].priority).toBe("urgent");
  });

  it("a renewal added late only fires the current stage, not every missed one", async () => {
    const { admin } = await team();
    const item = await createRenewal(
      admin.actor,
      domain(admin.user.id, { renewalDate: "2026-12-20" }),
      at("2026-11-27T10:00:00"),
    );
    await runRenewalReminders(at("2026-11-27T11:00:00"));
    const tasks = await tasksFor(item.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toMatch(/^Prepare payment/);
  });
});

describe("REN-S2 due unpaid → escalate to Owner; day +1 → lapsed", () => {
  it("escalates on the due date and lapses the day after", async () => {
    const { owner, admin } = await team();
    const item = await createRenewal(
      admin.actor,
      domain(admin.user.id, { renewalDate: "2027-03-01" }),
      at("2026-11-27T10:00:00"),
    );
    expect((await runRenewalReminders(at("2027-03-01T07:00:00"))).due).toBe(1);
    const due = await prisma.renewalItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(due.status).toBe("due");
    const escalation = (await tasksFor(item.id)).find((t) => t.sourceKey?.endsWith(":due"));
    expect(escalation).toMatchObject({ ownerId: owner.user.id, priority: "urgent" });

    expect((await runRenewalReminders(at("2027-03-02T07:00:00"))).lapsed).toBe(1);
    expect((await prisma.renewalItem.findUniqueOrThrow({ where: { id: item.id } })).status).toBe("lapsed");
    const alerts = await prisma.notification.count({ where: { type: "renewal.alert", userId: owner.user.id } });
    expect(alerts).toBe(1);
    expect((await renewalCounts(owner.actor, at("2027-03-02T09:00:00"))).unpaid).toBe(1);
  });
});

describe("REN-S3 auto-renew keeps reminders as a backup", () => {
  it("still fires, and the 7-day task asks to confirm the card/balance", async () => {
    const { admin } = await team();
    const item = await createRenewal(
      admin.actor,
      domain(admin.user.id, { autoRenew: true }),
      at("2026-11-27T10:00:00"),
    );
    await runRenewalReminders(at("2027-02-22T07:00:00"));
    const [task] = await tasksFor(item.id);
    expect(task.title).toBe("Confirm card/balance for auto-renew: bizmastersolutions.lk (2027-03-01)");
  });
});

describe("REN-S4 / REN-07 paid → receipt required → next renewal date → linked expense", () => {
  it("Finance records it with a receipt; the next cycle starts; the expense is created", async () => {
    const { admin, finance } = await team();
    const item = await createRenewal(admin.actor, domain(admin.user.id), at("2026-11-27T10:00:00"));
    await runRenewalReminders(at("2027-02-22T07:00:00"));
    await preparePayment(
      finance.actor,
      item.id,
      (await prisma.renewalItem.findUniqueOrThrow({ where: { id: item.id } })).version,
    );
    const v = (await prisma.renewalItem.findUniqueOrThrow({ where: { id: item.id } })).version;
    const now = at("2027-02-24T10:00:00");
    const fresh = await actorFor(finance.user.id, { now });

    await expect(
      markRenewalPaid(fresh, item.id, { amount: "4500", paidOn: "2027-02-24", receipt: null, version: v }, now),
    ).rejects.toThrow(/receipt/);
    const { item: after, event } = await markRenewalPaid(
      fresh,
      item.id,
      { amount: "4500", paidOn: "2027-02-24", receipt: PDF, version: v },
      now,
    );
    expect(after.renewalDate.toISOString().slice(0, 10)).toBe("2028-03-01");
    expect(after.status).toBe("active");
    expect(event.decision).toBe("on_time");
    expect((await tasksFor(item.id)).every((t) => t.status === "done")).toBe(true);

    const expense = await prisma.expense.findFirstOrThrow({
      where: { renewalId: item.id },
      include: { category: true },
    });
    expect(expense).toMatchObject({
      status: "paid",
      approvedVia: "renewal",
      payeeName: "LK Domain Registry",
      receiptFileId: event.receiptFileId,
    });
    expect(expense.category.key).toBe("domains_hosting");
    expect(event.expenseId).toBe(expense.id);
  });

  it("only Finance or an Owner records payment (P-4)", async () => {
    const { admin } = await team();
    const item = await createRenewal(admin.actor, domain(admin.user.id), at("2026-11-27T10:00:00"));
    await expect(
      markRenewalPaid(
        admin.actor,
        item.id,
        { amount: "4500", paidOn: "2026-11-27", receipt: PDF, version: item.version },
        at("2026-11-27T10:05:00"),
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("adds the cycle correctly, clamping month ends", () => {
    expect(addCycle("2027-01-31", "monthly")).toBe("2027-02-28");
    expect(addCycle("2027-03-01", "quarterly")).toBe("2027-06-01");
    expect(addCycle("2027-03-01", "multi_year", 36)).toBe("2030-03-01");
  });
});

describe("REN-S5 not needed → reason required → cancelled + provider cancellation task", () => {
  it("cancels with a reason and creates the task", async () => {
    const { admin } = await team();
    const item = await createRenewal(
      admin.actor,
      domain(admin.user.id, { autoRenew: true }),
      at("2026-11-27T10:00:00"),
    );
    await expect(cancelRenewal(admin.actor, item.id, "", item.version)).rejects.toThrow(/why/);
    const cancelled = await cancelRenewal(admin.actor, item.id, "Moved to the .com domain", item.version);
    expect(cancelled.status).toBe("cancelled");
    expect((await tasksFor(item.id)).map((t) => t.title)).toContain(
      "Turn off auto-renew at LK Domain Registry: bizmastersolutions.lk",
    );
  });
});

describe("REN-S6 price increase at the budget step → approval request", () => {
  it("routes the higher cost to the Owner and applies it once approved", async () => {
    const { owner, admin } = await team();
    const item = await createRenewal(admin.actor, domain(admin.user.id), at("2026-11-27T10:00:00"));
    const res = await confirmBudget(admin.actor, item.id, { newCost: "6000", version: item.version });
    expect(res.approvalRequested).toBe(true);
    const approval = await prisma.approvalRequest.findFirstOrThrow({
      where: { subjectType: "RenewalItem", subjectId: item.id },
    });
    expect(approval).toMatchObject({ type: "expense_recurring", ownerId: owner.user.id });
    expect((await prisma.renewalItem.findUniqueOrThrow({ where: { id: item.id } })).cost.toString()).toBe("4500");
    await decideApproval(owner.actor, approval.id, { decision: "approve", version: approval.version });
    await dispatchPendingEvents();
    const after = await prisma.renewalItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.cost.toString()).toBe("6000");
    expect(after.status).toBe("budget_confirmed");
  });

  it("an unchanged or lower price is simply confirmed", async () => {
    const { admin } = await team();
    const item = await createRenewal(admin.actor, domain(admin.user.id), at("2026-11-27T10:00:00"));
    const res = await confirmBudget(admin.actor, item.id, { newCost: "4000", version: item.version });
    expect(res).toMatchObject({ approvalRequested: false, item: { status: "budget_confirmed" } });
    expect(res.item.cost.toString()).toBe("4000");
  });
});

describe("REN-S7 no owner → cannot be live (service + DB check constraint)", () => {
  it("refuses a live renewal without an owner", async () => {
    const { admin } = await team();
    await expect(createRenewal(admin.actor, { ...domain(admin.user.id), ownerId: undefined })).rejects.toThrow(/owner/);
    const item = await createRenewal(admin.actor, domain(admin.user.id), at("2026-11-27T10:00:00"));
    await expect(prisma.renewalItem.update({ where: { id: item.id }, data: { ownerId: null } })).rejects.toThrow(
      /live_requires_owner/,
    );
  });

  it("shows items whose owner left in the No owner view", async () => {
    const { owner, admin } = await team();
    const leaver = await createUser(["admin_ops"]);
    await createRenewal(admin.actor, domain(leaver.id), at("2026-11-27T10:00:00"));
    await prisma.user.update({ where: { id: leaver.id }, data: { status: "deactivated" } });
    expect(await listRenewals(owner.actor, { view: "no_owner" })).toHaveLength(1);
  });
});

describe("REN-S8 personal account → warning + transfer task", () => {
  it("creates the transfer task once", async () => {
    const { admin } = await team();
    const item = await createRenewal(
      admin.actor,
      domain(admin.user.id, { registeredToCompanyAccount: false }),
      at("2026-11-27T10:00:00"),
    );
    const tasks = await tasksFor(item.id);
    expect(tasks.map((t) => t.title)).toEqual(["Transfer to a company account: bizmastersolutions.lk"]);
    expect(await listRenewals(admin.actor, { view: "personal" })).toHaveLength(1);
  });
});

describe("REN-S10 quarterly subscription audit", () => {
  it("opens on the first working day of the quarter with a task to Admin/Ops", async () => {
    const { owner, admin } = await team();
    const saas = await createRenewal(
      admin.actor,
      {
        ...domain(admin.user.id),
        kind: "software_saas",
        name: "Design tool",
        provider: "Canva",
        billingCycle: "monthly",
        renewalDate: "2027-01-15",
      },
      at("2026-11-27T10:00:00"),
    );
    await createRenewal(admin.actor, domain(admin.user.id), at("2026-11-27T10:00:00")); // domains are not subscriptions
    expect(await runQuarterlyAudit(at("2026-12-31T08:00:00"))).toBeNull();
    const auditId = await runQuarterlyAudit(at("2027-01-01T08:00:00"));
    expect(auditId).toBeTruthy();
    expect(await runQuarterlyAudit(at("2027-01-04T08:00:00"))).toBeNull();
    const audit = await prisma.subscriptionAudit.findUniqueOrThrow({
      where: { id: auditId! },
      include: { items: true },
    });
    expect(audit.period).toBe("2027-Q1");
    expect(audit.items.map((i) => i.renewalId)).toEqual([saas.id]);
    const task = await prisma.task.findFirstOrThrow({ where: { sourceKey: "subscription-audit:2027-Q1" } });
    expect(task.ownerId).toBe(admin.user.id);

    await expect(completeAudit(admin.actor, auditId!)).rejects.toThrow(/not reviewed/);
    await expect(
      reviewAuditItem(admin.actor, audit.items[0].id, {
        stillUsed: false,
        valueScore: 2,
        ownerConfirmed: true,
        outcome: "keep",
      }),
    ).rejects.toThrow(/can't be kept/);
    await reviewAuditItem(admin.actor, audit.items[0].id, {
      stillUsed: true,
      seatsUsed: 2,
      valueScore: 4,
      ownerConfirmed: true,
      outcome: "reduce",
    });
    expect(await prisma.task.count({ where: { title: { startsWith: "Reduce seats: Design tool" } } })).toBe(1);
    await completeAudit(admin.actor, auditId!);
    expect((await prisma.subscriptionAudit.findUniqueOrThrow({ where: { id: auditId! } })).status).toBe("completed");
    expect(owner).toBeTruthy();
  });
});

describe("REN-09 wizard: bulk-add domains as drafts (P-6)", () => {
  it("validates every line, creates drafts, and activation needs owner + date", async () => {
    const { admin } = await team();
    const bad = await bulkAddDomains(admin.actor, "agentbizny.com\nnot a domain\nagentbizny.com");
    expect(bad.created).toBe(0);
    expect(bad.errors.map((e) => e.message)).toEqual([
      '"not a domain" is not a domain name',
      "agentbizny.com is listed twice",
    ]);

    const ok = await bulkAddDomains(admin.actor, "agentbizny.com\nbizny.lk, 2027-06-01, Hostinger, 3200", {
      provider: "Namecheap",
    });
    expect(ok).toEqual({ created: 2, errors: [] });
    const drafts = await listRenewals(admin.actor, { view: "drafts" });
    expect(drafts.map((d) => d.name).sort()).toEqual(["agentbizny.com", "bizny.lk"]);
    expect(drafts.find((d) => d.name === "agentbizny.com")?.provider).toBe("Namecheap");
    // A draft does not fire reminders until it is activated.
    await runRenewalReminders(at("2027-05-31T07:00:00"));
    expect(await prisma.task.count({ where: { relatedEntityType: "RenewalItem" } })).toBe(0);

    const draft = drafts.find((d) => d.name === "bizny.lk")!;
    await expect(activateRenewal(admin.actor, draft.id, "", "2027-06-01", draft.version)).rejects.toThrow(
      ValidationError,
    );
    const live = await activateRenewal(admin.actor, draft.id, admin.user.id, "2027-06-01", draft.version);
    expect(live.status).toBe("active");
    expect((await bulkAddDomains(admin.actor, "bizny.lk")).errors[0].message).toMatch(/already in the register/);
  });
});

describe("access and planning", () => {
  it("Sales cannot see the register; Finance can (limited) but cannot edit", async () => {
    const { admin, finance } = await team();
    const sales = await userWithActor(["sales"]);
    await expect(listRenewals(sales.actor)).rejects.toThrow(ForbiddenError);
    expect(await listRenewals(finance.actor)).toEqual([]);
    await expect(createRenewal(finance.actor, domain(admin.user.id))).rejects.toThrow(ForbiddenError);
    await expect(
      createRenewal(admin.actor, domain(admin.user.id, { vaultReference: "password: hunter2" })),
    ).rejects.toThrow(/never the password/);
  });

  it("plans the next action from today's position", async () => {
    const cal = await loadCalendar();
    const item = {
      name: "x.lk",
      autoRenew: false,
      reminderOffsets: [90, 60, 30, 7],
      renewalDate: new Date("2027-03-01T00:00:00Z"),
    };
    expect(planNextAction(item, "2026-11-01", cal).stage).toBeNull();
    expect(planNextAction(item, "2026-12-10", cal)).toMatchObject({
      stage: "review",
      nextAction: "Review need and price: x.lk",
    });
    expect(planNextAction(item, "2027-02-25", cal).stage).toBe("urgent");
  });
});
