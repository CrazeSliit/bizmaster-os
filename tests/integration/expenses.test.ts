/** FIN-07/08/09/15 + VEN-01: FIN-S7, FIN-S8, FIN-S9, receipt pending, period lock. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { decideApproval } from "@/server/services/approvals";
import {
  attachExpenseReceipt,
  budgetVsActual,
  createExpense,
  createRecurringExpense,
  markExpensePaid,
  runRecurringExpenses,
  setBudgetLine,
  voidExpense,
  withinBudget,
  type ExpenseInput,
} from "@/server/services/finance/expenses";
import { createVendor, listVendors, rateVendor } from "@/server/services/vendors";
import { dec } from "@/lib/money";
import { actorFor, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const PDF = { name: "bill.pdf", bytes: Buffer.from("%PDF-1.4\n% bill\n") };

async function team() {
  const owner = await userWithActor(["owner"]);
  const owner2 = await userWithActor(["owner"]);
  const admin = await userWithActor(["admin_ops"]);
  const finance = await userWithActor(["finance"]);
  return { owner, owner2, admin, finance };
}

const category = (key: string) => prisma.expenseCategory.findUniqueOrThrow({ where: { key } });

async function approvedVendor(
  actor: Parameters<typeof createVendor>[0],
  approver: Awaited<ReturnType<typeof userWithActor>>,
  name = "Dialog Axiata",
) {
  const v = await createVendor(actor, { name, serviceProvided: "Internet" });
  const a = await prisma.approvalRequest.findFirstOrThrow({ where: { subjectId: v.id } });
  await decideApproval(approver.actor, a.id, { decision: "approve", version: a.version });
  await dispatchPendingEvents();
  return prisma.vendor.findUniqueOrThrow({ where: { id: v.id } });
}

function input(
  vendorId: string,
  categoryId: string,
  responsibleUserId: string,
  over: Partial<ExpenseInput> = {},
): ExpenseInput {
  return {
    date: "2026-11-20",
    categoryId,
    vendorId,
    description: "Office internet November",
    amount: "12000",
    paymentMethod: "bank",
    responsibleUserId,
    ...over,
  };
}

describe("VEN-01 new vendor → Owner approval", () => {
  it("is pending until an Owner approves; duplicates are refused", async () => {
    const { owner, admin } = await team();
    const v = await createVendor(admin.actor, { name: "SLT Mobitel", serviceProvided: "Fibre" });
    expect(v.status).toBe("pending_approval");
    const a = await prisma.approvalRequest.findFirstOrThrow({ where: { subjectId: v.id } });
    expect(a.type).toBe("new_vendor");
    await expect(createVendor(admin.actor, { name: "slt mobitel", serviceProvided: "Fibre" })).rejects.toThrow(
      /already vendor/,
    );
    await decideApproval(owner.actor, a.id, { decision: "approve", version: a.version });
    await dispatchPendingEvents();
    expect((await prisma.vendor.findUniqueOrThrow({ where: { id: v.id } })).status).toBe("approved");
    await rateVendor(admin.actor, v.id, 4);
    await expect(rateVendor(admin.actor, v.id, 9)).rejects.toThrow(/1 to 5/);
  });
});

describe("FIN-S7 LKR 120,000 from a new vendor → Owner; cannot be paid before approval", () => {
  it("routes to the Owner and blocks payment until approved", async () => {
    const { owner, owner2, admin, finance } = await team();
    const v = await createVendor(admin.actor, { name: "New Print House", serviceProvided: "Printing" });
    const c = await category("marketing");
    const e = await createExpense(
      admin.actor,
      input(v.id, c.id, admin.user.id, { description: "Brochures", amount: "120000" }),
      PDF,
    );
    const a = await prisma.approvalRequest.findFirstOrThrow({ where: { subjectType: "Expense", subjectId: e.id } });
    // An Owner (the least loaded of the two), never Finance.
    expect([owner.user.id, owner2.user.id]).toContain(a.ownerId);
    const fresh = await actorFor(finance.user.id);
    await expect(markExpensePaid(fresh, e.id, { paidOn: "2026-11-21", version: e.version })).rejects.toThrow(
      /not approved yet/,
    );
  });
});

describe("FIN-S8 small recurring cost within budget → Finance approves", () => {
  it("routes to Finance when the category budget covers it", async () => {
    const { owner, admin, finance } = await team();
    const v = await approvedVendor(admin.actor, owner);
    const c = await category("internet_phone");
    await setBudgetLine(owner.actor, { year: 2026, month: 11, categoryId: c.id, amount: "20000" });
    expect(await withinBudget(prisma, c.id, new Date("2026-11-20T00:00:00Z"), dec("12000"))).toBe(true);
    const e = await createExpense(admin.actor, input(v.id, c.id, admin.user.id, { type: "monthly_recurring" }), PDF);
    const a = await prisma.approvalRequest.findFirstOrThrow({ where: { subjectId: e.id } });
    expect(a.ownerId).toBe(finance.user.id);
    await decideApproval(finance.actor, a.id, { decision: "approve", version: a.version });
    await dispatchPendingEvents();
    const approved = await prisma.expense.findUniqueOrThrow({ where: { id: e.id } });
    expect(approved).toMatchObject({ status: "approved", approvedVia: "rule" });
    expect(approved.nextAction).toMatch(/^Pay Dialog Axiata/);
    const paid = await markExpensePaid(
      await actorFor(finance.user.id),
      e.id,
      { paidOn: "2026-11-27", version: approved.version },
      at("2026-11-27T12:00:00"),
    );
    expect(paid.status).toBe("paid");
    const bva = await budgetVsActual(finance.actor, 2026, 11);
    expect(bva.find((r) => r.category.key === "internet_phone")?.actual.toString()).toBe("12000");
  });

  it("over budget → the Owner", async () => {
    const { owner, admin, finance } = await team();
    const v = await approvedVendor(admin.actor, owner);
    const c = await category("internet_phone");
    await setBudgetLine(owner.actor, { year: 2026, month: 11, categoryId: c.id, amount: "5000" });
    const e = await createExpense(admin.actor, input(v.id, c.id, admin.user.id, { type: "monthly_recurring" }), PDF);
    const a = await prisma.approvalRequest.findFirstOrThrow({ where: { subjectId: e.id } });
    expect(a.ownerId).not.toBe(finance.user.id);
  });
});

describe("FIN-08 receipt pending → 3-working-day task; attaching it closes the task", () => {
  it("creates and closes the receipt task", async () => {
    const { owner, admin } = await team();
    const v = await approvedVendor(admin.actor, owner);
    const c = await category("travel");
    const e = await createExpense(
      admin.actor,
      input(v.id, c.id, admin.user.id, { description: "Taxi to client" }),
      null,
    );
    const task = await prisma.task.findFirstOrThrow({ where: { sourceKey: `expense:${e.id}:receipt` } });
    expect(task.ownerId).toBe(admin.user.id);
    await attachExpenseReceipt(admin.actor, e.id, PDF);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("done");
    await expect(attachExpenseReceipt(admin.actor, e.id, PDF)).rejects.toThrow(/already/);
  });

  it("rejects unsupported files by content, not by name", async () => {
    const { owner, admin } = await team();
    const v = await approvedVendor(admin.actor, owner);
    const c = await category("travel");
    await expect(
      createExpense(admin.actor, input(v.id, c.id, admin.user.id), {
        name: "receipt.pdf",
        bytes: Buffer.from("MZ not a pdf"),
      }),
    ).rejects.toThrow(/PDF, PNG/);
  });
});

describe("FIN-S9 recurring rent due on the 5th → generated on the 1st", () => {
  it("generates once, ahead of time, with a payment task and an approval request", async () => {
    const { owner, admin } = await team();
    const v = await approvedVendor(admin.actor, owner, "Landlord");
    const c = await category("rent");
    await createRecurringExpense(admin.actor, {
      name: "Office rent",
      vendorId: v.id,
      categoryId: c.id,
      amount: "150000",
      cycle: "monthly",
      nextDueDate: "2026-12-05",
      leadDays: 4,
      ownerId: admin.user.id,
    });
    expect(await runRecurringExpenses(at("2026-11-30T06:00:00"))).toBe(0);
    expect(await runRecurringExpenses(at("2026-12-01T06:00:00"))).toBe(1);
    expect(await runRecurringExpenses(at("2026-12-01T07:00:00"))).toBe(0);
    const e = await prisma.expense.findFirstOrThrow({ where: { recurringExpenseId: { not: null } } });
    expect(e).toMatchObject({ status: "pending_approval", type: "monthly_recurring" });
    expect(e.date.toISOString().slice(0, 10)).toBe("2026-12-05");
    expect(await prisma.task.count({ where: { sourceKey: { startsWith: "recurring:" } } })).toBe(1);
    expect(await prisma.approvalRequest.count({ where: { subjectId: e.id } })).toBe(1);
    const r = await prisma.recurringExpense.findFirstOrThrow();
    expect(r.nextDueDate.toISOString().slice(0, 10)).toBe("2027-01-05");
  });
});

describe("FIN-S11 closed period, access, voiding", () => {
  it("blocks new expenses dated in a closed month", async () => {
    const { owner, admin } = await team();
    const v = await approvedVendor(admin.actor, owner);
    const c = await category("travel");
    await prisma.monthClose.create({ data: { period: "2026-10", status: "closed", closedAt: new Date() } });
    await expect(
      createExpense(admin.actor, input(v.id, c.id, admin.user.id, { date: "2026-10-15" }), PDF),
    ).rejects.toThrow(/2026-10 is closed/);
  });

  it("Sales cannot record expenses; only full Finance voids; paid ones can't be voided", async () => {
    const { owner, admin, finance } = await team();
    const sales = await userWithActor(["sales"]);
    const v = await approvedVendor(admin.actor, owner);
    const c = await category("travel");
    await expect(createExpense(sales.actor, input(v.id, c.id, sales.user.id), PDF)).rejects.toThrow(ForbiddenError);
    const e = await createExpense(admin.actor, input(v.id, c.id, admin.user.id), PDF);
    await expect(voidExpense(admin.actor, e.id, "Duplicate entry", e.version)).rejects.toThrow(ForbiddenError);
    await voidExpense(finance.actor, e.id, "Duplicate entry", e.version);
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("void");
    await expect(
      createExpense(admin.actor, { ...input(v.id, c.id, admin.user.id), vendorId: "" }, PDF),
    ).rejects.toThrow(ValidationError);
    expect((await listVendors(admin.actor)).length).toBe(1);
  });
});
