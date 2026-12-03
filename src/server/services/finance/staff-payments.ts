/**
 * Pay entries for people (v1.1 guide 16H, E-67): commission, incentive and bonus; for partners (E-69) incentive
 * and bonus only — their commission is the partner ledger's.
 *
 *  • salary and promotion are never entered here — they are read from payroll and the approved salary
 *    changes (HR-08), so nobody is paid the same thing twice
 *  • append-only: an entry is never edited; a correction is a new entry that points at the one it corrects
 *  • two people always: Finance approves, and the CEO too for a bonus or anything above the approval limit
 *    (Settings; 0 = everything). Nobody approves an entry they made or one that pays themselves (P-4)
 *  • approving and paying need a fresh 2FA step-up; the automation engine can do neither
 *  • amounts are encrypted at rest and never written to the audit log, tasks or notifications (HR-S8)
 */
import { z } from "zod";
import type { StaffPayment, StaffPaymentType } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireStepUp } from "@/server/policies/access";
import { systemActor, type Actor, type UserActor } from "@/server/policies/actor";
import { requireTab } from "@/server/policies/command";
import { decryptField, encryptField } from "@/server/security/crypto";
import { loadCalendar } from "@/server/services/calendar";
import { assertPeriodOpen } from "@/server/services/finance/period";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask } from "@/server/services/tasks";
import { isDateKey } from "@/lib/command";
import { dec, type Decimal } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { TIME_ZONE } from "@/config/brand";
import { addWorkingDays, toDateKey } from "@/lib/workdays";

const ENTITY = "StaffPayment";
const LINK = "/command?tab=finance";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export const PAY_TYPE_LABELS: Record<StaffPaymentType, string> = {
  commission: "Commission",
  incentive: "Incentive",
  bonus: "Bonus",
};
export const PAY_STATUS_LABELS: Record<string, string> = {
  pending_finance: "Waiting for Finance",
  pending_owner: "Waiting for the CEO",
  approved: "Approved, not paid",
  paid: "Paid",
  rejected: "Rejected",
};

export const amountOf = (p: Pick<StaffPayment, "amountEncrypted">): Decimal => dec(decryptField(p.amountEncrypted));

/** E-81: the reason of every commission entry the system makes; people can't start a reason with it. */
export const AUTO_REASON = "Automatic commission:";

/** A bonus always needs the CEO; anything else does above the limit. A correction is measured by its size, not its sign. */
export function needsOwner(type: StaffPaymentType, amount: Decimal, limit: number): boolean {
  return type === "bonus" || amount.abs().gt(limit);
}

/** Owner and Finance only; a refusal is audited as an HR entry. */
async function finance(actor: Actor): Promise<UserActor> {
  return (await requireTab(actor, "finance")).user;
}

async function refuse(user: UserActor, action: string, id: string, reason: string): Promise<never> {
  await writeAudit(prisma, {
    actor: user,
    action,
    entityType: ENTITY,
    entityId: id,
    outcome: "denied",
    sensitivity: "hr",
    meta: { reason },
  });
  throw new ForbiddenError(reason);
}

const userIsOwner = async (userId: string) =>
  !!(await prisma.roleAssignment.findFirst({ where: { userId, role: { key: "owner" } }, select: { id: true } }));

/** Someone who may take the next step: a Finance person who isn't involved, otherwise an Owner who isn't. */
async function nextPerson(tx: Tx, step: "finance" | "owner", exclude: string[]): Promise<string | null> {
  const find = (key: string) =>
    tx.user.findFirst({
      where: { status: "active", id: { notIn: exclude }, roles: { some: { role: { key } } } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
  const person = step === "finance" ? ((await find("finance")) ?? (await find("owner"))) : await find("owner");
  return person?.id ?? null;
}

async function remind(tx: Tx, p: { id: string; version: number }, ownerId: string, title: string, now: Date) {
  const cal = await loadCalendar(tx);
  // No name, type or amount: tasks are visible to people who may not see pay.
  await createSystemTask(tx, {
    sourceKey: `staff-payment:${p.id}:${p.version}`,
    source: "finance",
    title,
    ownerId,
    dueAt: addWorkingDays(now, 2, cal),
    relatedEntityType: ENTITY,
    relatedEntityId: p.id,
    link: LINK,
  });
}

export const staffPaymentInput = z.object({
  /** One of the two. */
  employeeId: z.string().optional(),
  partnerId: z.string().optional(),
  type: z.enum(["commission", "incentive", "bonus"], { message: "Choose the type" }),
  month: z.string().regex(MONTH, "Pick the month"),
  amount: z.string().regex(/^-?\d{1,9}(\.\d{1,2})?$/, "Enter the amount in LKR"),
  reason: z.string().trim().min(5, "Give the reason (at least 5 characters)").max(300),
  correctsId: z.string().optional(),
});

type Payee = { employeeId: string; partnerId: null } | { employeeId: null; partnerId: string };

/** Sum of the live (not rejected) entries of one payee, type and month. */
async function liveTotal(db: Tx | typeof prisma, who: Payee, type: StaffPaymentType, month: string): Promise<Decimal> {
  const rows = await db.staffPayment.findMany({
    where: { ...who, type, month, status: { not: "rejected" } },
    select: { amountEncrypted: true },
  });
  return rows.reduce((t, r) => t.plus(amountOf(r)), dec(0));
}

export async function createStaffPayment(actor: Actor, raw: z.input<typeof staffPaymentInput>, now: Date = new Date()) {
  const user = await finance(actor);
  const p = staffPaymentInput.safeParse(raw);
  if (!p.success)
    throw new ValidationError(
      p.error.issues[0]?.message ?? "Invalid entry",
      Object.fromEntries(p.error.issues.map((i) => [i.path.join(".") || "_", i.message])),
    );
  const input = p.data;
  const amount = dec(input.amount);
  if (input.reason.toLowerCase().startsWith(AUTO_REASON.toLowerCase()))
    throw new ValidationError("That reason is kept for the system's own entries. Write your own.", {
      reason: "Write your own",
    });
  if (!input.employeeId === !input.partnerId)
    throw new ValidationError("Choose the person or the partner.", { employeeId: "Required" });
  const who: Payee = input.partnerId
    ? { employeeId: null, partnerId: input.partnerId }
    : { employeeId: input.employeeId!, partnerId: null };
  if (who.partnerId && input.type === "commission")
    throw new ValidationError("Partner commission comes from the partner ledger.", { type: "Not for partners" });
  const corrects = input.correctsId ? await prisma.staffPayment.findUnique({ where: { id: input.correctsId } }) : null;
  if (input.correctsId && !corrects) throw new NotFoundError("The entry to correct was not found.");
  if (
    corrects &&
    (corrects.employeeId !== who.employeeId ||
      corrects.partnerId !== who.partnerId ||
      corrects.type !== input.type ||
      corrects.month !== input.month)
  )
    throw new ValidationError("A correction must be for the same person, type and month.");
  if (corrects && !["approved", "paid"].includes(corrects.status))
    throw new ValidationError("Only an approved or paid entry can be corrected; reject a waiting one instead.");
  if (amount.isZero() || (!corrects && amount.lt(0)))
    throw new ValidationError("Enter an amount above zero.", { amount: "Invalid" });
  const employee = who.employeeId
    ? await prisma.employee.findFirst({
        where: { id: who.employeeId, status: { not: "candidate" } },
        select: { joinDate: true, userId: true },
      })
    : null;
  const known = who.partnerId
    ? await prisma.partner.findUnique({ where: { id: who.partnerId }, select: { id: true } })
    : employee;
  if (!known) throw new ValidationError("Choose a person or partner from the list.", { employeeId: "Not found" });
  if (employee && input.month < employee.joinDate.toISOString().slice(0, 7))
    throw new ValidationError("This person hadn't joined in that month.", { month: "Too early" });
  if (input.month > toDateKey(now, TIME_ZONE).slice(0, 7))
    throw new ValidationError("The month hasn't started yet.", { month: "Too late" });
  await assertPeriodOpen(prisma, dateOnly(`${input.month}-01`));
  const { approvalLimit } = await getSetting(prisma, "finance.staffPay");

  return prisma.$transaction(async (tx) => {
    // One writer per person and month at a time, so two submits can't both pass the checks below.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`staff-payment:${who.employeeId ?? who.partnerId}:${input.month}`}))`;
    const same = await tx.staffPayment.findMany({
      where: {
        ...who,
        type: input.type,
        month: input.month,
        reason: input.reason,
        status: { not: "rejected" },
        correctsId: corrects?.id ?? null,
      },
      select: { amountEncrypted: true },
    });
    if (same.some((s) => amountOf(s).eq(amount)))
      throw new ValidationError(
        "The same entry already exists for this person and month. Change the reason if it really is a second one.",
      );
    if (amount.lt(0) && (await liveTotal(tx, who, input.type, input.month)).plus(amount).lt(0))
      throw new ValidationError("The correction is larger than what was entered.", { amount: "Too large" });
    const reviewer = await nextPerson(tx, "finance", [user.userId, ...(employee?.userId ? [employee.userId] : [])]);
    if (!reviewer)
      throw new ValidationError("Nobody else can approve this entry. Add a second Finance person or Owner first.");
    const cal = await loadCalendar(tx);
    const row = await tx.staffPayment.create({
      data: {
        ...who,
        type: input.type,
        month: input.month,
        amountEncrypted: encryptField(amount.toFixed(2)),
        reason: input.reason,
        correctsId: corrects?.id ?? null,
        ownerRequired: needsOwner(input.type, amount, approvalLimit),
        createdById: user.userId,
        ownerId: reviewer,
        nextAction: "Approve or reject the pay entry",
        nextActionDueAt: addWorkingDays(now, 2, cal),
      },
    });
    await remind(tx, row, reviewer, "A pay entry is waiting for your approval", now);
    await writeAudit(tx, {
      actor,
      action: "staff_payment.create",
      entityType: ENTITY,
      entityId: row.id,
      sensitivity: "hr",
      after: {
        employeeId: row.employeeId,
        partnerId: row.partnerId,
        type: row.type,
        month: row.month,
        ownerRequired: row.ownerRequired,
        correctsId: row.correctsId,
      },
    });
    await emitEvent(tx, {
      type: "staff_payment.created",
      entityType: ENTITY,
      entityId: row.id,
      actor,
      payload: { month: row.month },
    });
    return row;
  });
}

/**
 * E-81: a commission entry the system makes when Finance confirms a payment. It waits for approval like any
 * other: Finance, then the CEO above the limit; the person who recorded the payment counts as its maker, so
 * someone else approves it (and an Owner who recorded it has given the CEO's agreement, as for any entry an
 * Owner makes). Nothing is approved or paid here (P-4).
 */
export async function createAutomaticCommissionTx(
  tx: Tx,
  input: {
    employeeId: string;
    employeeUserId: string | null;
    month: string;
    amount: Decimal;
    reason: string;
    madeById: string;
    approvalLimit: number;
  },
  now: Date,
) {
  const reason = `${AUTO_REASON} ${input.reason}`.slice(0, 300);
  const who = { employeeId: input.employeeId, partnerId: null };
  // The same entry is made once, however often the payment's event is handled.
  if (
    await tx.staffPayment.findFirst({
      where: { ...who, type: "commission", month: input.month, reason },
      select: { id: true },
    })
  )
    return null;
  const exclude = [input.madeById, ...(input.employeeUserId ? [input.employeeUserId] : [])];
  const reviewer =
    (await nextPerson(tx, "finance", exclude)) ??
    (await nextPerson(tx, "owner", input.employeeUserId ? [input.employeeUserId] : [])) ??
    input.madeById;
  const cal = await loadCalendar(tx);
  const row = await tx.staffPayment.create({
    data: {
      ...who,
      type: "commission",
      month: input.month,
      amountEncrypted: encryptField(input.amount.toFixed(2)),
      reason,
      ownerRequired: needsOwner("commission", input.amount, input.approvalLimit),
      createdById: input.madeById,
      ownerId: reviewer,
      nextAction: "Approve or reject the pay entry",
      nextActionDueAt: addWorkingDays(now, 2, cal),
    },
  });
  await remind(tx, row, reviewer, "A pay entry is waiting for your approval", now);
  await writeAudit(tx, {
    actor: systemActor("finance.commission"),
    action: "staff_payment.create",
    entityType: ENTITY,
    entityId: row.id,
    sensitivity: "hr",
    after: {
      employeeId: row.employeeId,
      type: row.type,
      month: row.month,
      ownerRequired: row.ownerRequired,
      automatic: true,
    },
  });
  await emitEvent(tx, {
    type: "staff_payment.created",
    entityType: ENTITY,
    entityId: row.id,
    actor: systemActor("finance.commission"),
    payload: { month: row.month },
  });
  return row;
}

async function load(id: string) {
  const row = await prisma.staffPayment.findUnique({
    where: { id },
    include: { employee: { select: { userId: true } } },
  });
  if (!row) throw new NotFoundError("Pay entry not found.");
  return row;
}

/** The actor may decide this entry now: right role for the step, not its maker, not the person it pays, not twice. */
async function requireDecider(actor: Actor, id: string, action: string) {
  const user = await finance(actor);
  const row = await load(id);
  if (row.status !== "pending_finance" && row.status !== "pending_owner")
    throw new ValidationError(`This entry is already ${PAY_STATUS_LABELS[row.status].toLowerCase()}.`);
  if (row.createdById === user.userId) return refuse(user, action, id, "You can't approve an entry you made.");
  if (row.employee?.userId === user.userId) return refuse(user, action, id, "You can't approve your own pay.");
  if (row.status === "pending_owner" && !user.isOwner) return refuse(user, action, id, "This entry needs the CEO.");
  return { user, row };
}

export async function approveStaffPayment(actor: Actor, id: string, version: number, now: Date = new Date()) {
  const { user, row } = await requireDecider(actor, id, "staff_payment.approve");
  requireStepUp(user, now);
  // An Owner's approval counts for both steps; an entry the Owner made has the CEO's agreement already.
  // E-81: an automatic entry's maker is whoever recorded the payment, so the same holds for it.
  const ownerDone = user.isOwner || !row.ownerRequired || (await userIsOwner(row.createdById));
  return prisma.$transaction(async (tx) => {
    const next = ownerDone ? "approved" : "pending_owner";
    const exclude = [row.createdById, user.userId, ...(row.employee?.userId ? [row.employee.userId] : [])];
    const to =
      next === "pending_owner"
        ? await nextPerson(tx, "owner", exclude)
        : ((await nextPerson(tx, "finance", row.employee?.userId ? [row.employee.userId] : [])) ?? user.userId);
    if (!to) throw new ValidationError("No Owner can approve this entry. Add a second Owner first.");
    const cal = await loadCalendar(tx);
    const res = await tx.staffPayment.updateMany({
      where: { id, version, status: row.status },
      data: {
        status: next,
        ...(row.status === "pending_finance" ? { financeApprovedById: user.userId, financeApprovedAt: now } : {}),
        ...(user.isOwner ? { ownerApprovedById: user.userId, ownerApprovedAt: now } : {}),
        ownerId: to,
        nextAction: next === "approved" ? "Pay with the payroll run or a payout" : "CEO approval",
        nextActionDueAt: addWorkingDays(now, next === "approved" ? 5 : 2, cal),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, ENTITY, id, "done", now);
    await remind(
      tx,
      { id, version: version + 1 },
      to,
      next === "approved" ? "An approved pay entry is ready to pay" : "A pay entry needs the CEO's approval",
      now,
    );
    await writeAudit(tx, {
      actor,
      action: "staff_payment.approve",
      entityType: ENTITY,
      entityId: id,
      sensitivity: "hr",
      before: { status: row.status },
      after: { status: next },
    });
    await emitEvent(tx, {
      type: "staff_payment.approved",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { status: next },
    });
    return next;
  });
}

/** The person whose turn it is rejects with a reason; the maker may also withdraw their own waiting entry. */
export async function rejectStaffPayment(
  actor: Actor,
  id: string,
  input: { reason: string; version: number },
  now: Date = new Date(),
) {
  const user = await finance(actor);
  const row = await load(id);
  if (row.createdById !== user.userId) await requireDecider(actor, id, "staff_payment.reject");
  else if (row.status !== "pending_finance" && row.status !== "pending_owner")
    throw new ValidationError("Only a waiting entry can be withdrawn.");
  const reason = input.reason.trim();
  if (reason.length < 5) throw new ValidationError("Give the reason (at least 5 characters).", { reason: "Required" });
  await prisma.$transaction(async (tx) => {
    const res = await tx.staffPayment.updateMany({
      where: { id, version: input.version, status: row.status },
      data: {
        status: "rejected",
        rejectedById: user.userId,
        rejectedAt: now,
        rejectReason: reason.slice(0, 300),
        ownerId: null,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, ENTITY, id, "cancelled", now);
    await writeAudit(tx, {
      actor,
      action: row.createdById === user.userId ? "staff_payment.withdraw" : "staff_payment.reject",
      entityType: ENTITY,
      entityId: id,
      sensitivity: "hr",
      before: { status: row.status },
      after: { status: "rejected" },
      meta: { reason },
    });
    await emitEvent(tx, { type: "staff_payment.rejected", entityType: ENTITY, entityId: id, actor, payload: {} });
  });
}

/** Finance records that it was paid, with the payroll run or as a payout. Nothing here moves money. */
export async function markStaffPaymentPaid(
  actor: Actor,
  id: string,
  input: { paidOn: string; via: string; version: number },
  now: Date = new Date(),
) {
  const user = await finance(actor);
  requireStepUp(user, now);
  const row = await load(id);
  if (row.status !== "approved")
    throw new ValidationError(
      `Only an approved entry can be paid; this one is ${PAY_STATUS_LABELS[row.status].toLowerCase()}.`,
    );
  if (row.employee?.userId === user.userId)
    return refuse(user, "staff_payment.pay", id, "Someone else must record your own pay.");
  if (input.via !== "payroll" && input.via !== "payout")
    throw new ValidationError("Choose payroll run or payout.", { via: "Required" });
  if (!isDateKey(input.paidOn) || input.paidOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("Enter the date it was paid.", { paidOn: "Invalid" });
  await assertPeriodOpen(prisma, dateOnly(input.paidOn));
  await prisma.$transaction(async (tx) => {
    const res = await tx.staffPayment.updateMany({
      where: { id, version: input.version, status: "approved" },
      data: {
        status: "paid",
        paidOn: dateOnly(input.paidOn),
        paidVia: input.via,
        paidById: user.userId,
        ownerId: null,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, ENTITY, id, "done", now);
    await writeAudit(tx, {
      actor,
      action: "staff_payment.pay",
      entityType: ENTITY,
      entityId: id,
      sensitivity: "hr",
      before: { status: "approved" },
      after: { status: "paid", paidOn: input.paidOn, via: input.via },
    });
    await emitEvent(tx, {
      type: "staff_payment.paid",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { paidOn: input.paidOn },
    });
  });
}
