/**
 * Expenses (FIN-07/08/09/15, AUT-6).
 *
 *  • FIN-08: date + category + vendor + amount + method + responsible person + receipt + approval status.
 *    No receipt → "receipt pending" with a 3-working-day task; it blocks month close (FIN-S10).
 *  • FIN-09 / 5.6: approval routing by type, amount (LKR), new vendor and budget (FIN-S7, FIN-S8).
 *  • Cannot be marked paid before approval; paying is Finance/Owner with step-up (P-4).
 *  • FIN-S9: recurring expenses are generated `leadDays` before their due date by the worker.
 *  • REN-07: a paid renewal becomes a linked, paid expense with its receipt.
 */
import {
  Prisma,
  type Expense,
  type ExpenseType,
  type PaymentMethod,
  type RenewalEvent,
  type RenewalItem,
  type RenewalKind,
} from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman, requireStepUp } from "@/server/policies/access";
import { systemActor, type Actor, type UserActor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { fileFromForm, saveUpload } from "@/server/services/files";
import { allocateNumber } from "@/server/services/numbering";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { assertPeriodOpen } from "@/server/services/finance/period";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { dec, isCurrencyCode, toBase } from "@/lib/money";
import { addDaysToKey, addWorkingDays, seekWorkingDay, shiftDueDate, toDateKey } from "@/lib/workdays";

const ENTITY = "Expense";
export const PAYMENT_METHODS = ["bank", "cash", "card", "cheque", "online"] as const satisfies readonly PaymentMethod[];
export const EXPENSE_TYPES = [
  "one_off",
  "monthly_recurring",
  "annual_recurring",
  "payroll",
] as const satisfies readonly ExpenseType[];
export const RECEIPT_TASK_WORKING_DAYS = 3;

export const EXPENSE_TYPE_LABELS: Record<ExpenseType, string> = {
  one_off: "One-off",
  monthly_recurring: "Monthly recurring",
  annual_recurring: "Annual recurring",
  payroll: "Payroll",
};

/** Renewal kind → expense category key (REN-07). */
export const CATEGORY_FOR_KIND: Record<RenewalKind, string> = {
  domain: "domains_hosting",
  hosting: "domains_hosting",
  email: "software_subscriptions",
  software_saas: "software_subscriptions",
  ai_service: "software_subscriptions",
  licence: "software_subscriptions",
  contract: "professional_services",
  warranty: "equipment",
  other: "other",
};

const asDate = (key: string) => new Date(`${key}T00:00:00Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

function isFinance(user: UserActor) {
  return user.isOwner || user.roleKeys.includes("finance");
}

// ─── Budget (FIN-15) ─────────────────────────────────────────────────────────

/** Would this amount keep the category within its monthly budget? No budget line → not within budget. */
export async function withinBudget(
  db: Tx | typeof prisma,
  categoryId: string,
  date: Date,
  baseAmount: Prisma.Decimal,
  excludeId?: string,
): Promise<boolean> {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const line = await db.budgetLine.findUnique({ where: { year_month_categoryId: { year, month, categoryId } } });
  if (!line) return false;
  const spent = await db.expense.aggregate({
    where: {
      categoryId,
      date: { gte: new Date(Date.UTC(year, month - 1, 1)), lt: new Date(Date.UTC(year, month, 1)) },
      status: { in: ["pending_approval", "approved", "paid"] },
      deletedAt: null,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    _sum: { baseAmount: true },
  });
  return (spent._sum.baseAmount ?? dec(0)).plus(baseAmount).lte(line.amount);
}

export const budgetInput = z.object({
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(1).max(12),
  categoryId: z.string().min(1),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "Use a plain amount"),
});

export async function setBudgetLine(actor: Actor, raw: z.input<typeof budgetInput>) {
  const ctx = { action: "budget.set", entityType: "BudgetLine" };
  await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "full", ctx);
  const p = budgetInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid budget");
  const { year, month, categoryId, amount } = p.data;
  return prisma.$transaction(async (tx) => {
    const before = await tx.budgetLine.findUnique({ where: { year_month_categoryId: { year, month, categoryId } } });
    const row = await tx.budgetLine.upsert({
      where: { year_month_categoryId: { year, month, categoryId } },
      create: { year, month, categoryId, amount: dec(amount) },
      update: { amount: dec(amount) },
    });
    await writeAudit(tx, {
      actor,
      action: "budget.set",
      entityType: "BudgetLine",
      entityId: row.id,
      before,
      after: row,
    });
    return row;
  });
}

/** Budget vs actual for a month (FIN-15). */
export async function budgetVsActual(actor: Actor, year: number, month: number) {
  await requireArea(actor, "finance", "limited", { action: "budget.view", entityType: "BudgetLine" });
  const [categories, lines, actuals] = await Promise.all([
    prisma.expenseCategory.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
    prisma.budgetLine.findMany({ where: { year, month } }),
    prisma.expense.groupBy({
      by: ["categoryId"],
      where: {
        date: { gte: new Date(Date.UTC(year, month - 1, 1)), lt: new Date(Date.UTC(year, month, 1)) },
        status: { in: ["approved", "paid"] },
        deletedAt: null,
      },
      _sum: { baseAmount: true },
    }),
  ]);
  return categories.map((c) => ({
    category: c,
    budget: lines.find((l) => l.categoryId === c.id)?.amount ?? null,
    actual: actuals.find((a) => a.categoryId === c.id)?._sum.baseAmount ?? dec(0),
  }));
}

// ─── Input ───────────────────────────────────────────────────────────────────

export const expenseInput = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
    categoryId: z.string().min(1, "Choose a category"),
    vendorId: z.string().min(1, "Choose the vendor (add it first if it is new)"),
    description: z.string().trim().min(3, "Describe the expense").max(300),
    amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "Use a plain amount, e.g. 12500.00"),
    currency: z.string().default(BASE_CURRENCY),
    fxRate: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .optional(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    responsibleUserId: z.string().min(1, "Who is responsible?"),
    type: z.enum(["one_off", "monthly_recurring", "annual_recurring"]).default("one_off"),
    businessUnitId: z.string().optional(),
  })
  .refine((v) => isCurrencyCode(v.currency), { message: "Use a 3-letter currency code", path: ["currency"] })
  .refine((v) => v.currency === BASE_CURRENCY || !!v.fxRate, {
    message: "A foreign currency needs an exchange rate",
    path: ["fxRate"],
  });
export type ExpenseInput = z.input<typeof expenseInput>;

async function receiptPendingTask(tx: Tx, e: Expense, now: Date) {
  const cal = await loadCalendar(tx);
  await createSystemTask(tx, {
    sourceKey: `expense:${e.id}:receipt`,
    source: "finance",
    title: `Attach the receipt for ${e.number} (${e.payeeName})`,
    notes: "FIN-08: every expense needs its receipt or document. Missing receipts block the month close.",
    ownerId: e.responsibleUserId,
    dueAt: addWorkingDays(now, RECEIPT_TASK_WORKING_DAYS, cal),
    priority: "high",
    relatedEntityType: ENTITY,
    relatedEntityId: e.id,
    link: `/finance/expenses?focus=${e.id}`,
  });
}

/** Record an expense and route it for approval (FIN-08/09). */
export async function createExpense(
  actor: Actor,
  raw: ExpenseInput,
  receipt: { name: string; bytes: Buffer } | null,
  now: Date = new Date(),
) {
  const ctx = { action: "expense.create", entityType: ENTITY };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "limited", ctx);
  const p = expenseInput.safeParse(raw);
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
    throw new ValidationError(p.error.issues[0]?.message ?? "Invalid expense", fieldErrors);
  }
  const input = p.data;
  const date = asDate(input.date);
  await assertPeriodOpen(prisma, date);
  const [vendor, category, responsible] = await Promise.all([
    prisma.vendor.findUnique({ where: { id: input.vendorId } }),
    prisma.expenseCategory.findUnique({ where: { id: input.categoryId } }),
    prisma.user.findUnique({ where: { id: input.responsibleUserId }, select: { status: true } }),
  ]);
  if (!vendor || vendor.status === "inactive")
    throw new ValidationError("Choose an active vendor.", { vendorId: "Not active" });
  if (!category?.active) throw new ValidationError("Choose an active category.", { categoryId: "Not active" });
  if (responsible?.status !== "active") throw new ValidationError("The responsible person must be an active user.");
  const fxRate = input.currency === BASE_CURRENCY ? "1" : input.fxRate!;
  const baseAmount = toBase(input.amount, input.currency, fxRate);
  const recurring = input.type !== "one_off";
  const budgetOk = await withinBudget(prisma, category.id, date, baseAmount);

  const expense = await prisma.$transaction(async (tx) => {
    const row = await tx.expense.create({
      data: {
        number: await allocateNumber(tx, "EXP", now),
        date,
        categoryId: category.id,
        vendorId: vendor.id,
        payeeName: vendor.name,
        description: input.description,
        amount: dec(input.amount),
        currency: input.currency,
        fxRate: dec(fxRate),
        baseAmount,
        paymentMethod: input.paymentMethod,
        responsibleUserId: input.responsibleUserId,
        type: input.type,
        status: "pending_approval",
        businessUnitId: input.businessUnitId || null,
        nextAction: `Get approval: ${input.description}`.slice(0, 200),
        nextActionDueAt: addWorkingDays(now, 2, await loadCalendar(tx)),
        createdById: user.userId,
      },
    });
    if (receipt) {
      const fileId = await saveUpload(tx, user, receipt, { entityType: ENTITY, entityId: row.id });
      await tx.expense.update({ where: { id: row.id }, data: { receiptFileId: fileId } });
    } else {
      await receiptPendingTask(tx, row, now);
    }
    await writeAudit(tx, { actor, action: "expense.create", entityType: ENTITY, entityId: row.id, after: row });
    return row;
  });

  try {
    const approval = await requestApproval(
      actor,
      {
        type: recurring ? "expense_recurring" : "expense_one_off",
        subjectType: ENTITY,
        subjectId: expense.id,
        title: `${expense.number}: ${expense.description}`,
        reason: `${category.name} · ${vendor.name}${vendor.status === "pending_approval" ? " (new vendor)" : ""}`,
        amount: expense.amount.toFixed(2),
        currency: expense.currency,
        fxRate: expense.fxRate.toString(),
        newVendor: vendor.status === "pending_approval",
        withinBudget: budgetOk,
        categoryKey: category.key,
        businessUnitId: expense.businessUnitId ?? undefined,
      },
      now,
    );
    await prisma.expense.update({ where: { id: expense.id }, data: { approvalRequestId: approval.id } });
  } catch (e) {
    // The expense exists; tell the user why it could not be routed (e.g. no second Owner for self-requests).
    if (e instanceof ValidationError) {
      await prisma.expense.update({
        where: { id: expense.id },
        data: { nextAction: `Route for approval: ${e.message}`.slice(0, 200) },
      });
    } else throw e;
  }
  return prisma.expense.findUniqueOrThrow({ where: { id: expense.id } });
}

/** Event handler: an approval decision on an expense (P-4 — decided by a human in the approvals engine). */
export async function applyExpenseDecision(tx: Tx, expenseId: string, approved: boolean, now: Date) {
  const e = await tx.expense.findUnique({ where: { id: expenseId } });
  if (!e || e.status !== "pending_approval") return;
  const cal = await loadCalendar(tx);
  await tx.expense.update({
    where: { id: expenseId },
    data: approved
      ? {
          status: "approved",
          approvedAt: now,
          approvedVia: "rule",
          nextAction: `Pay ${e.payeeName}: ${e.number}`.slice(0, 200),
          nextActionDueAt: endOfDay(
            shiftDueDate(
              seekWorkingDay(
                keyOf(e.date) < toDateKey(now, TIME_ZONE) ? toDateKey(now, TIME_ZONE) : keyOf(e.date),
                cal,
                1,
              ),
              "payment",
              cal,
            ),
            cal,
          ),
          version: { increment: 1 },
        }
      : { status: "rejected", nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
  });
  if (!approved) await closeTasksFor(tx, ENTITY, expenseId, "cancelled", now);
}

export async function attachExpenseReceipt(
  actor: Actor,
  id: string,
  file: { name: string; bytes: Buffer } | null,
  now: Date = new Date(),
) {
  const ctx = { action: "expense.receipt", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "limited", ctx);
  if (!file) throw new ValidationError("Choose the receipt file.");
  const e = await prisma.expense.findFirst({ where: { id, deletedAt: null } });
  if (!e) throw new NotFoundError("Expense not found.");
  if (e.receiptFileId) throw new ValidationError("This expense already has its receipt.");
  await prisma.$transaction(async (tx) => {
    const fileId = await saveUpload(tx, user, file, { entityType: ENTITY, entityId: id });
    await tx.expense.update({ where: { id }, data: { receiptFileId: fileId, version: { increment: 1 } } });
    await tx.task.updateMany({
      where: { sourceKey: `expense:${id}:receipt`, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: now },
    });
    await writeAudit(tx, { actor, action: "expense.receipt", entityType: ENTITY, entityId: id });
  });
}

/** FIN-S7: cannot be marked paid before approval. Finance/Owner, step-up (P-4). */
export async function markExpensePaid(
  actor: Actor,
  id: string,
  input: { paidOn: string; version: number },
  now: Date = new Date(),
) {
  const ctx = { action: "expense.mark_paid", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "limited", ctx);
  if (!isFinance(user)) {
    await writeAudit(prisma, { ...ctx, actor, outcome: "denied", meta: { reason: "finance or owner only (P-4)" } });
    throw new ForbiddenError("Only Finance or an Owner can record a payment.");
  }
  requireStepUp(user, now);
  const e = await prisma.expense.findFirst({ where: { id, deletedAt: null } });
  if (!e) throw new NotFoundError("Expense not found.");
  if (e.status !== "approved")
    throw new ValidationError(
      e.status === "pending_approval" ? "This expense is not approved yet." : `This expense is ${e.status}.`,
    );
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paidOn) || input.paidOn > toDateKey(now, TIME_ZONE)) {
    throw new ValidationError("Enter the payment date (not in the future).", { paidOn: "Invalid" });
  }
  await assertPeriodOpen(prisma, e.date);
  return prisma.$transaction(async (tx) => {
    const res = await tx.expense.updateMany({
      where: { id, version: input.version, status: "approved" },
      data: {
        status: "paid",
        paidAt: new Date(`${input.paidOn}T12:00:00+05:30`),
        paidById: user.userId,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: "expense.mark_paid",
      entityType: ENTITY,
      entityId: id,
      after: { paidOn: input.paidOn },
    });
    return tx.expense.findUniqueOrThrow({ where: { id } });
  });
}

export async function voidExpense(actor: Actor, id: string, reason: string, version: number, now: Date = new Date()) {
  const ctx = { action: "expense.void", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "full", ctx);
  if (reason.trim().length < 5) throw new ValidationError("Give the reason for voiding.");
  const e = await prisma.expense.findFirst({ where: { id, deletedAt: null } });
  if (!e) throw new NotFoundError("Expense not found.");
  if (e.status === "paid")
    throw new ValidationError("A paid expense can't be voided — record a refund or a correcting entry.");
  await assertPeriodOpen(prisma, e.date);
  await prisma.$transaction(async (tx) => {
    const res = await tx.expense.updateMany({
      where: { id, version },
      data: { status: "void", nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, ENTITY, id, "cancelled", now);
    if (e.approvalRequestId) {
      await tx.approvalRequest.updateMany({
        where: { id: e.approvalRequestId, status: "pending" },
        data: {
          status: "withdrawn",
          decidedAt: now,
          nextAction: null,
          nextActionDueAt: null,
          version: { increment: 1 },
        },
      });
    }
    await writeAudit(tx, { actor: user, action: "expense.void", entityType: ENTITY, entityId: id, meta: { reason } });
  });
}

/** REN-07: a paid renewal becomes a paid expense in Finance, with the receipt (called inside markRenewalPaid). */
export async function createExpenseFromRenewal(
  tx: Tx,
  user: UserActor,
  item: RenewalItem,
  event: RenewalEvent,
  now: Date,
): Promise<string> {
  const category = await tx.expenseCategory.findUnique({ where: { key: CATEGORY_FOR_KIND[item.kind] } });
  const fallback = category ?? (await tx.expenseCategory.findUnique({ where: { key: "other" } }));
  if (!fallback) throw new ValidationError("Expense categories are missing — run the seed.");
  const amount = event.amount ?? item.cost;
  const fxRate = item.currency === BASE_CURRENCY ? dec(1) : item.fxRate;
  const row = await tx.expense.create({
    data: {
      number: await allocateNumber(tx, "EXP", now),
      date: event.paidAt ? asDate(toDateKey(event.paidAt, TIME_ZONE)) : asDate(toDateKey(now, TIME_ZONE)),
      categoryId: fallback.id,
      vendorId: item.vendorId,
      payeeName: item.provider,
      description: `Renewal: ${item.name}${item.plan ? ` (${item.plan})` : ""}`,
      amount,
      currency: item.currency,
      fxRate,
      baseAmount: toBase(amount, item.currency, fxRate),
      paymentMethod: "bank",
      responsibleUserId: item.ownerId ?? user.userId,
      receiptFileId: event.receiptFileId,
      type: item.billingCycle === "monthly" ? "monthly_recurring" : "annual_recurring",
      status: "paid",
      approvedVia: "renewal",
      approvedAt: now,
      paidAt: event.paidAt ?? now,
      paidById: user.userId,
      renewalId: item.id,
      businessUnitId: item.businessUnitId,
      createdById: user.userId,
    },
  });
  await writeAudit(tx, {
    actor: user,
    action: "expense.create_from_renewal",
    entityType: ENTITY,
    entityId: row.id,
    meta: { renewalId: item.id },
  });
  return row.id;
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export type ExpenseView = "open" | "receipt_pending" | "paid" | "rejected" | "all";

export async function listExpenses(actor: Actor, filter: { view?: ExpenseView; q?: string; month?: string } = {}) {
  const user = await requireHuman(actor, { action: "expense.list", entityType: ENTITY });
  await requireArea(actor, "finance", "limited", { action: "expense.list", entityType: ENTITY });
  const fullFinance = user.access.finance === "full";
  const view = filter.view ?? "open";
  const where: Prisma.ExpenseWhereInput = {
    deletedAt: null,
    // 11.2: Admin/Ops (limited) sees recurring costs and vendor bills — not payroll.
    ...(fullFinance ? {} : { type: { not: "payroll" } }),
    ...(view === "open" ? { status: { in: ["pending_approval", "approved"] } } : {}),
    ...(view === "receipt_pending" ? { receiptFileId: null, status: { notIn: ["void", "rejected"] } } : {}),
    ...(view === "paid" ? { status: "paid" } : {}),
    ...(view === "rejected" ? { status: { in: ["rejected", "void"] } } : {}),
    ...(filter.month && /^\d{4}-\d{2}$/.test(filter.month)
      ? {
          date: {
            gte: asDate(`${filter.month}-01`),
            lt: asDate(addDaysToKey(`${filter.month}-28`, 7).slice(0, 7) + "-01"),
          },
        }
      : {}),
    ...(filter.q?.trim()
      ? {
          OR: [
            { description: { contains: filter.q.trim(), mode: "insensitive" } },
            { payeeName: { contains: filter.q.trim(), mode: "insensitive" } },
            { number: filter.q.trim() },
          ],
        }
      : {}),
  };
  return prisma.expense.findMany({
    where,
    include: { category: { select: { name: true } }, responsible: { select: { name: true } } },
    orderBy: [{ date: "desc" }, { number: "desc" }],
    take: 300,
  });
}

export async function expenseFormOptions(actor: Actor) {
  await requireArea(actor, "finance", "limited", { action: "expense.options", entityType: ENTITY });
  const [categories, vendors, users] = await Promise.all([
    prisma.expenseCategory.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
    prisma.vendor.findMany({
      where: { status: { in: ["approved", "pending_approval"] } },
      select: { id: true, name: true, status: true },
      orderBy: { name: "asc" },
    }),
    prisma.user.findMany({ where: { status: "active" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return { categories, vendors, users };
}

// ─── Recurring expenses (FIN-07, FIN-S9, AUT-6) ──────────────────────────────

export const recurringInput = z.object({
  name: z.string().trim().min(2).max(120),
  vendorId: z.string().min(1, "Choose the vendor"),
  categoryId: z.string().min(1, "Choose a category"),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "Use a plain amount"),
  currency: z.string().default(BASE_CURRENCY),
  fxRate: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).default("bank"),
  cycle: z.enum(["monthly", "quarterly", "annual"]),
  nextDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  leadDays: z.number().int().min(0).max(60).default(4),
  ownerId: z.string().min(1, "Who is responsible?"),
  businessUnitId: z.string().optional(),
});

export async function createRecurringExpense(actor: Actor, raw: z.input<typeof recurringInput>) {
  const ctx = { action: "recurring_expense.create", entityType: "RecurringExpense" };
  await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "limited", ctx);
  const p = recurringInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid recurring expense");
  const v = p.data;
  if (!isCurrencyCode(v.currency) || (v.currency !== BASE_CURRENCY && !v.fxRate))
    throw new ValidationError("Check the currency and exchange rate.");
  return prisma.$transaction(async (tx) => {
    const row = await tx.recurringExpense.create({
      data: {
        ...v,
        amount: dec(v.amount),
        fxRate: dec(v.currency === BASE_CURRENCY ? "1" : v.fxRate!),
        nextDueDate: asDate(v.nextDueDate),
        businessUnitId: v.businessUnitId || null,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "recurring_expense.create",
      entityType: "RecurringExpense",
      entityId: row.id,
      after: row,
    });
    return row;
  });
}

export async function setRecurringActive(actor: Actor, id: string, active: boolean) {
  const ctx = { action: "recurring_expense.status", entityType: "RecurringExpense", entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "limited", ctx);
  await prisma.$transaction(async (tx) => {
    await tx.recurringExpense.update({ where: { id }, data: { active, version: { increment: 1 } } });
    await writeAudit(tx, {
      actor,
      action: active ? "recurring_expense.resume" : "recurring_expense.pause",
      entityType: "RecurringExpense",
      entityId: id,
    });
  });
}

export async function listRecurring(actor: Actor) {
  await requireArea(actor, "finance", "limited", { action: "recurring_expense.list", entityType: "RecurringExpense" });
  return prisma.recurringExpense.findMany({
    include: { vendor: { select: { name: true } }, owner: { select: { name: true } } },
    orderBy: [{ active: "desc" }, { nextDueDate: "asc" }],
  });
}

function advance(key: string, cycle: string): string {
  const months = cycle === "annual" ? 12 : cycle === "quarterly" ? 3 : 1;
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** Job (FIN-S9): generate each recurring expense `leadDays` before it is due, route it, remind to pay. */
export async function runRecurringExpenses(now: Date = new Date()): Promise<number> {
  const todayKey = toDateKey(now, TIME_ZONE);
  const due = await prisma.recurringExpense.findMany({ where: { active: true } });
  const cal = await loadCalendar();
  let generated = 0;
  for (const r of due) {
    const dueKey = keyOf(r.nextDueDate);
    if (addDaysToKey(dueKey, -r.leadDays) > todayKey) continue;
    const category = await prisma.expenseCategory.findUnique({ where: { id: r.categoryId } });
    const vendor = await prisma.vendor.findUnique({ where: { id: r.vendorId } });
    if (!category || !vendor) continue;
    const baseAmount = toBase(r.amount, r.currency, r.currency === BASE_CURRENCY ? 1 : r.fxRate);
    const budgetOk = await withinBudget(prisma, r.categoryId, asDate(dueKey), baseAmount);
    const expense = await prisma.$transaction(async (tx) => {
      const claimed = await tx.recurringExpense.updateMany({
        where: { id: r.id, nextDueDate: r.nextDueDate },
        data: { nextDueDate: asDate(advance(dueKey, r.cycle)), version: { increment: 1 } },
      });
      if (claimed.count === 0) return null;
      const payBy = shiftDueDate(dueKey, "payment", cal);
      const row = await tx.expense.create({
        data: {
          number: await allocateNumber(tx, "EXP", now),
          date: asDate(dueKey),
          categoryId: r.categoryId,
          vendorId: r.vendorId,
          payeeName: vendor.name,
          description: `${r.name} — ${dueKey.slice(0, 7)}`,
          amount: r.amount,
          currency: r.currency,
          fxRate: r.fxRate,
          baseAmount,
          paymentMethod: r.paymentMethod,
          responsibleUserId: r.ownerId,
          type: r.cycle === "annual" ? "annual_recurring" : "monthly_recurring",
          status: "pending_approval",
          recurringExpenseId: r.id,
          businessUnitId: r.businessUnitId,
          nextAction: `Approve and pay ${vendor.name} by ${payBy}`.slice(0, 200),
          nextActionDueAt: endOfDay(payBy, cal),
        },
      });
      await createSystemTask(tx, {
        sourceKey: `recurring:${r.id}:${dueKey}:pay`,
        source: "finance",
        title: `Pay ${vendor.name} (${r.name}) by ${payBy} and attach the receipt`,
        ownerId: r.ownerId,
        dueAt: endOfDay(payBy, cal),
        priority: "high",
        relatedEntityType: ENTITY,
        relatedEntityId: row.id,
        link: `/finance/expenses?focus=${row.id}`,
      });
      await writeAudit(tx, {
        actor: systemActor("finance.recurring"),
        action: "expense.generate",
        entityType: ENTITY,
        entityId: row.id,
        meta: { recurringExpenseId: r.id },
      });
      return row;
    });
    if (!expense) continue;
    generated++;
    try {
      const approval = await requestApproval(
        systemActor("finance.recurring"),
        {
          type: "expense_recurring",
          subjectType: ENTITY,
          subjectId: expense.id,
          title: `${expense.number}: ${expense.description}`,
          reason: `Recurring ${r.cycle} cost · ${vendor.name}`,
          amount: expense.amount.toFixed(2),
          currency: expense.currency,
          fxRate: expense.fxRate.toString(),
          withinBudget: budgetOk,
          newVendor: vendor.status === "pending_approval",
          categoryKey: category.key,
          onBehalfOfUserId: r.ownerId,
        },
        now,
      );
      await prisma.expense.update({ where: { id: expense.id }, data: { approvalRequestId: approval.id } });
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
    }
  }
  return generated;
}

/** Form helper for server actions. */
export { fileFromForm };
