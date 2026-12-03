/**
 * Leave (HR-05, HR-S3): types, yearly entitlements and balances, half days,
 * approval by the manager (HR can override), a team calendar. Weekends and
 * holidays don't count. An overlapping request is refused; a request over the
 * balance is allowed only as no-pay, with a warning.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { closeTasksFor, createSystemTask } from "@/server/services/tasks";
import { myEmployee } from "@/server/services/hr/employees";
import { dec } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { addWorkingDays, countWorkingDays } from "@/lib/workdays";

const ENTITY = "LeaveRequest";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export const leaveInput = z.object({
  employeeId: z.string().optional(),
  leaveTypeId: z.string().min(1, "Choose the leave type"),
  startDate: z.string().regex(DATE, "Start date"),
  endDate: z.string().regex(DATE, "End date"),
  halfDay: z.enum(["none", "am", "pm"]).default("none"),
  reason: z.string().trim().max(500).optional(),
  /** Over the balance: confirm it as no-pay leave. */
  acceptNoPay: z.boolean().default(false),
});

async function approverFor(employeeId: string): Promise<string> {
  const e = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
  if (e.managerId) {
    const m = await prisma.employee.findUnique({ where: { id: e.managerId }, select: { userId: true } });
    if (m?.userId) {
      const u = await prisma.user.findFirst({ where: { id: m.userId, status: "active" } });
      if (u) return u.id;
    }
  }
  const hr = await prisma.user.findFirst({
    where: {
      status: "active",
      id: { not: e.userId ?? "" },
      roles: { some: { role: { key: { in: ["hr", "owner"] } } } },
    },
    orderBy: { createdAt: "asc" },
  });
  if (!hr) throw new ValidationError("No manager or HR user can approve this leave yet.");
  return hr.id;
}

export async function leaveDays(startKey: string, endKey: string, halfDay: "none" | "am" | "pm"): Promise<number> {
  if (endKey < startKey) throw new ValidationError("The end date is before the start date.", { endDate: "Invalid" });
  const cal = await loadCalendar();
  if (halfDay !== "none") {
    if (startKey !== endKey) throw new ValidationError("A half day is one date only.", { endDate: "Same as start" });
    return countWorkingDays(startKey, endKey, cal) > 0 ? 0.5 : 0;
  }
  return countWorkingDays(startKey, endKey, cal);
}

export async function requestLeave(actor: Actor, raw: z.input<typeof leaveInput>, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "leave.request", entityType: ENTITY });
  const p = leaveInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid leave request");
  const v = p.data;
  const own = await myEmployee(user);
  const employeeId = v.employeeId ?? own?.id;
  if (!employeeId) throw new ValidationError("You don't have an employee record yet — ask HR.");
  if (employeeId !== own?.id && user.access.hr !== "full")
    throw new ForbiddenError("You can request leave for yourself only.");
  const type = await prisma.leaveType.findUnique({ where: { id: v.leaveTypeId } });
  if (!type?.active) throw new ValidationError("Choose an active leave type.", { leaveTypeId: "Invalid" });
  const days = await leaveDays(v.startDate, v.endDate, v.halfDay);
  if (days <= 0) throw new ValidationError("Those dates are all weekends or holidays — no leave needed.");
  // HR-S3: no overlap with pending or approved leave.
  const overlap = await prisma.leaveRequest.findFirst({
    where: {
      employeeId,
      status: { in: ["pending", "approved"] },
      startDate: { lte: dateOnly(v.endDate) },
      endDate: { gte: dateOnly(v.startDate) },
    },
  });
  if (overlap)
    throw new ValidationError(
      `This overlaps leave already ${overlap.status} (${keyOf(overlap.startDate)} to ${keyOf(overlap.endDate)}).`,
      { startDate: "Overlaps" },
    );
  const year = Number(v.startDate.slice(0, 4));
  const balance = await prisma.leaveBalance.findFirst({ where: { employeeId, leaveTypeId: type.id, year } });
  const remaining = balance ? balance.entitled.minus(balance.taken) : dec(type.yearlyEntitlement);
  const pendingDays =
    (
      await prisma.leaveRequest.aggregate({
        where: {
          employeeId,
          leaveTypeId: type.id,
          status: "pending",
          startDate: { gte: dateOnly(`${year}-01-01`), lt: dateOnly(`${year + 1}-01-01`) },
        },
        _sum: { days: true },
      })
    )._sum.days ?? dec(0);
  const available = remaining.minus(pendingDays);
  let noPay = !type.paid;
  if (type.paid && available.lt(days)) {
    if (!v.acceptNoPay)
      throw new ValidationError(
        `Only ${available.toString()} day(s) of ${type.name} left. Tick "take it as no-pay leave" to continue — no-pay days are deducted from salary.`,
        { acceptNoPay: "Over the balance" },
      );
    noPay = true;
  }
  const approverId = await approverFor(employeeId);
  const cal = await loadCalendar();
  const e = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
  return prisma.$transaction(async (tx) => {
    const r = await tx.leaveRequest.create({
      data: {
        employeeId,
        leaveTypeId: type.id,
        startDate: dateOnly(v.startDate),
        endDate: dateOnly(v.endDate),
        halfDay: v.halfDay,
        days: dec(days),
        reason: v.reason || null,
        noPay,
        approverId,
        nextAction: "Approve or reject the leave",
        nextActionDueAt: addWorkingDays(now, 2, cal),
      },
    });
    await createSystemTask(tx, {
      sourceKey: `leave:${r.id}:decide`,
      source: "hr",
      title: `Leave request: ${e.fullName}, ${type.name} ${v.startDate}${v.endDate !== v.startDate ? ` → ${v.endDate}` : ""} (${days} day${days === 1 ? "" : "s"}${noPay ? ", no-pay" : ""})`,
      ownerId: approverId,
      dueAt: addWorkingDays(now, 2, cal),
      relatedEntityType: ENTITY,
      relatedEntityId: r.id,
      link: "/hr/leave?view=approve",
    });
    await writeAudit(tx, {
      actor,
      action: "leave.request",
      entityType: ENTITY,
      entityId: r.id,
      sensitivity: "hr",
      after: { days, noPay, type: type.key },
    });
    return {
      request: r,
      warning: noPay && type.paid ? `Over the ${type.name} balance — ${days} day(s) recorded as no-pay leave.` : null,
    };
  });
}

/** The manager decides; HR (full) may override. */
export async function decideLeave(
  actor: Actor,
  id: string,
  input: { decision: "approve" | "reject"; note?: string; version: number },
  now: Date = new Date(),
) {
  const user = await requireHuman(actor, { action: "leave.decide", entityType: ENTITY, entityId: id });
  const r = await prisma.leaveRequest.findUnique({ where: { id }, include: { employee: true, leaveType: true } });
  if (!r) throw new NotFoundError("Leave request not found.");
  if (r.status !== "pending") throw new ValidationError(`This request is already ${r.status}.`);
  const hrOverride = user.access.hr === "full" && r.approverId !== user.userId;
  if (r.approverId !== user.userId && user.access.hr !== "full")
    throw new ForbiddenError("Only the approver or HR can decide this leave.");
  if (r.employee.userId === user.userId) throw new ForbiddenError("You can't approve your own leave.");
  if (input.decision === "reject" && !(input.note && input.note.trim().length >= 3))
    throw new ValidationError("Say why it is rejected.", { note: "Required" });
  return prisma.$transaction(async (tx) => {
    const res = await tx.leaveRequest.updateMany({
      where: { id, version: input.version, status: "pending" },
      data: {
        status: input.decision === "approve" ? "approved" : "rejected",
        decidedById: user.userId,
        decidedAt: now,
        decisionNote: input.note?.trim() || null,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    if (input.decision === "approve" && !r.noPay) {
      const year = r.startDate.getUTCFullYear();
      const b = await tx.leaveBalance.findFirst({
        where: { employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, year },
      });
      if (b) await tx.leaveBalance.update({ where: { id: b.id }, data: { taken: { increment: r.days } } });
      else
        await tx.leaveBalance.create({
          data: {
            employeeId: r.employeeId,
            leaveTypeId: r.leaveTypeId,
            year,
            entitled: r.leaveType.yearlyEntitlement,
            taken: r.days,
          },
        });
    }
    await closeTasksFor(tx, ENTITY, id, "done", now);
    if (r.employee.userId)
      await notify(tx, {
        userId: r.employee.userId,
        type: "approval.decided",
        title: input.decision === "approve" ? "Leave approved" : "Leave rejected",
        body: `${r.leaveType.name} ${keyOf(r.startDate)}${input.note ? ` — ${input.note}` : ""}`,
        link: "/hr/leave",
      });
    await writeAudit(tx, {
      actor,
      action: `leave.${input.decision}`,
      entityType: ENTITY,
      entityId: id,
      sensitivity: "hr",
      meta: { hrOverride, note: input.note },
    });
    return tx.leaveRequest.findUniqueOrThrow({ where: { id } });
  });
}

export async function cancelLeave(actor: Actor, id: string) {
  const user = await requireHuman(actor, { action: "leave.cancel", entityType: ENTITY, entityId: id });
  const r = await prisma.leaveRequest.findUnique({ where: { id }, include: { employee: true } });
  if (!r) throw new NotFoundError("Leave request not found.");
  if (r.employee.userId !== user.userId && user.access.hr !== "full") throw new ForbiddenError();
  if (r.status !== "pending" && r.status !== "approved") throw new ValidationError(`This request is ${r.status}.`);
  return prisma.$transaction(async (tx) => {
    await tx.leaveRequest.update({
      where: { id },
      data: { status: "cancelled", nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
    });
    if (r.status === "approved" && !r.noPay) {
      const b = await tx.leaveBalance.findFirst({
        where: { employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, year: r.startDate.getUTCFullYear() },
      });
      if (b) await tx.leaveBalance.update({ where: { id: b.id }, data: { taken: { decrement: r.days } } });
    }
    await closeTasksFor(tx, ENTITY, id, "cancelled", new Date());
    await writeAudit(tx, { actor, action: "leave.cancel", entityType: ENTITY, entityId: id, sensitivity: "hr" });
  });
}

export async function leaveOverview(actor: Actor, month: string) {
  const user = await requireHuman(actor, { action: "leave.view", entityType: ENTITY });
  const own = await myEmployee(user);
  const hr = hasArea(user, "hr", "limited");
  const [y, m] = month.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 1));
  const teamWhere: Prisma.LeaveRequestWhereInput = hr
    ? {}
    : {
        OR: [{ employeeId: own?.id ?? "-" }, { approverId: user.userId }, { employee: { managerId: own?.id ?? "-" } }],
      };
  const [mine, toApprove, calendar, balances, types] = await Promise.all([
    own
      ? prisma.leaveRequest.findMany({
          where: { employeeId: own.id },
          include: { leaveType: true },
          orderBy: { startDate: "desc" },
          take: 30,
        })
      : Promise.resolve([]),
    prisma.leaveRequest.findMany({
      where: { status: "pending", ...(user.access.hr === "full" ? {} : { approverId: user.userId }) },
      include: { leaveType: true, employee: { select: { fullName: true, userId: true } } },
      orderBy: { startDate: "asc" },
    }),
    prisma.leaveRequest.findMany({
      where: { ...teamWhere, status: "approved", startDate: { lt: to }, endDate: { gte: from } },
      include: { leaveType: true, employee: { select: { fullName: true } } },
      orderBy: { startDate: "asc" },
    }),
    own
      ? prisma.leaveBalance.findMany({ where: { employeeId: own.id, year: y }, include: { leaveType: true } })
      : Promise.resolve([]),
    prisma.leaveType.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
  ]);
  return {
    own,
    mine,
    toApprove: toApprove.filter((r) => r.employee.userId !== user.userId),
    calendar,
    balances,
    types,
  };
}
