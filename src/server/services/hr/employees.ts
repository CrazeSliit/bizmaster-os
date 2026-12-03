/**
 * Employees (HR-01, HR-02, HR-04, HR-S1, HR-S8, HR-S10).
 *
 *  • NIC, date of birth and bank details are encrypted at rest (11.4); HR and the
 *    Owner see them masked until they press "reveal", which is audited (HR-S10)
 *  • salary is visible to the Owner, HR and Finance (payroll amounts) only —
 *    everyone else is refused, even through an export (HR-S8)
 *  • a new hire gets an onboarding checklist as tasks with owners and due dates:
 *    before day 1, day 1, week 1 (HR-S1)
 *  • setting the exit date starts offboarding (AUT-12, HR-S6)
 */
import { z } from "zod";
import type { Employee, Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman, requireStepUp } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { decryptField, encryptField } from "@/server/security/crypto";
import { loadCalendar } from "@/server/services/calendar";
import { saveUpload } from "@/server/services/files";
import { allocateNumber } from "@/server/services/numbering";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { TIME_ZONE } from "@/config/brand";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, previousWorkingDay, seekWorkingDay, toDateKey } from "@/lib/workdays";

const ENTITY = "Employee";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export const EMPLOYMENT_TYPES = ["permanent", "contract", "intern", "part_time"] as const;

/** Full HR (HR, Owner) manages people; limited HR (Finance) sees what payroll needs. */
export function isHr(user: UserActor) {
  return user.access.hr === "full";
}

/** HR-S8: salary amounts — Owner, HR, Finance only. */
export function canSeeSalary(user: UserActor) {
  return user.isOwner || user.access.hr === "full" || user.roleKeys.includes("finance");
}

export async function myEmployee(user: UserActor) {
  return prisma.employee.findUnique({ where: { userId: user.userId } });
}

async function hrUser(actor: Actor, action: string, entityId?: string) {
  const ctx = { action, entityType: ENTITY, entityId, sensitivity: "hr" as const };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  return user;
}

export function mask(value: string | null, keep = 2): string | null {
  if (!value) return null;
  return value.length <= keep
    ? "•".repeat(value.length)
    : `${"•".repeat(Math.max(4, value.length - keep))}${value.slice(-keep)}`;
}

const enc = (v: string | undefined | null) => (v && v.trim() ? encryptField(v.trim()) : null);

export const employeeInput = z.object({
  fullName: z.string().trim().min(3, "Full name").max(160),
  jobTitle: z.string().trim().min(2, "Job title").max(120),
  department: z.string().trim().min(2, "Department").max(80),
  managerId: z.string().optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).default("permanent"),
  joinDate: z.string().regex(DATE, "Join date"),
  probationEndDate: z.string().regex(DATE).optional().or(z.literal("")),
  userId: z.string().optional(),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),
  emergencyContact: z.string().trim().max(200).optional(),
  nic: z
    .string()
    .trim()
    .regex(/^(\d{9}[VvXx]|\d{12})$/, "NIC: 9 digits + V/X, or 12 digits")
    .optional()
    .or(z.literal("")),
  dob: z.string().regex(DATE).optional().or(z.literal("")),
  bank: z.string().trim().max(200).optional(),
});

function fail(e: z.ZodError): never {
  const fieldErrors: Record<string, string> = {};
  for (const i of e.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
  throw new ValidationError(e.issues[0]?.message ?? "Invalid employee", fieldErrors);
}

/** HR-04 + ADDED items, with who does them and when (relative to day 1). */
export const ONBOARDING_STEPS: {
  key: string;
  title: string;
  who: "hr" | "admin" | "manager" | "employee";
  when: "before" | "day1" | "week1";
}[] = [
  { key: "documents", title: "File the signed contract and ID documents", who: "hr", when: "before" },
  { key: "account", title: "Create the company email and role-based access", who: "admin", when: "before" },
  { key: "plan", title: "Prepare the first-week plan", who: "manager", when: "before" },
  { key: "equipment", title: "Assign and record the equipment", who: "admin", when: "day1" },
  { key: "twofactor", title: "Enable 2FA on the new account (forced at first sign-in)", who: "employee", when: "day1" },
  { key: "vault", title: "Send the password-manager invite", who: "admin", when: "day1" },
  { key: "sops", title: "Read the SOPs for the role and acknowledge them", who: "employee", when: "week1" },
  { key: "probation", title: "Book the probation review", who: "hr", when: "week1" },
];

async function onboardingTasks(tx: Tx, e: Employee, hrUserId: string, now: Date) {
  const cal = await loadCalendar(tx);
  const join = keyOf(e.joinDate);
  const due = (when: "before" | "day1" | "week1") => {
    const key =
      when === "before"
        ? previousWorkingDay(join, cal)
        : when === "day1"
          ? seekWorkingDay(join, cal, 1)
          : seekWorkingDay(addDaysToKey(join, 6), cal, -1);
    const latest = endOfDay(key, cal);
    return latest < now ? endOfDay(seekWorkingDay(toDateKey(now, TIME_ZONE), cal, 1), cal) : latest;
  };
  const [admin, manager] = await Promise.all([
    tx.user.findFirst({
      where: { status: "active", roles: { some: { role: { key: "admin_ops" } } } },
      orderBy: { createdAt: "asc" },
    }),
    e.managerId ? tx.employee.findUnique({ where: { id: e.managerId }, select: { userId: true } }) : null,
  ]);
  for (const s of ONBOARDING_STEPS) {
    const ownerId =
      s.who === "admin"
        ? (admin?.id ?? hrUserId)
        : s.who === "manager"
          ? (manager?.userId ?? hrUserId)
          : s.who === "employee"
            ? (e.userId ?? hrUserId)
            : hrUserId;
    await createSystemTask(tx, {
      sourceKey: `employee:${e.id}:onboarding:${s.key}`,
      source: "hr",
      title: `${e.fullName}: ${s.title}`,
      ownerId,
      dueAt: due(s.when),
      relatedEntityType: ENTITY,
      relatedEntityId: e.id,
      link: `/hr/employees/${e.id}`,
      notes: s.when === "before" ? "Before day 1" : s.when === "day1" ? "Day 1" : "Week 1",
    });
  }
  if (e.probationEndDate) {
    await createSystemTask(tx, {
      sourceKey: `employee:${e.id}:probation-review`,
      source: "hr",
      title: `Probation review: ${e.fullName}`,
      ownerId: manager?.userId ?? hrUserId,
      dueAt: endOfDay(seekWorkingDay(addDaysToKey(keyOf(e.probationEndDate), -7), cal, -1), cal),
      relatedEntityType: ENTITY,
      relatedEntityId: e.id,
      link: `/hr/employees/${e.id}`,
    });
  }
}

export async function createEmployee(actor: Actor, raw: z.input<typeof employeeInput>, now: Date = new Date()) {
  const user = await hrUser(actor, "employee.create");
  const p = employeeInput.safeParse(raw);
  if (!p.success) fail(p.error);
  const v = p.data;
  if (v.userId && (await prisma.employee.findUnique({ where: { userId: v.userId } })))
    throw new ValidationError("That user already has an employee record.", { userId: "Taken" });
  return prisma.$transaction(async (tx) => {
    const empNo = await allocateNumber(tx, "EMP", now);
    const e = await tx.employee.create({
      data: {
        empNo,
        fullName: v.fullName,
        jobTitle: v.jobTitle,
        department: v.department,
        managerId: v.managerId || null,
        employmentType: v.employmentType,
        joinDate: dateOnly(v.joinDate),
        probationEndDate: v.probationEndDate ? dateOnly(v.probationEndDate) : null,
        userId: v.userId || null,
        phone: v.phone || null,
        address: v.address || null,
        emergencyContact: v.emergencyContact || null,
        nicEncrypted: enc(v.nic),
        dobEncrypted: enc(v.dob),
        bankEncrypted: enc(v.bank),
        status: "onboarding",
      },
    });
    for (const lt of await tx.leaveType.findMany({ where: { active: true } })) {
      await tx.leaveBalance.create({
        data: {
          employeeId: e.id,
          leaveTypeId: lt.id,
          year: Number(toDateKey(now, TIME_ZONE).slice(0, 4)),
          entitled: lt.yearlyEntitlement,
        },
      });
    }
    await tx.documentLink.create({
      data: {
        title: `03 HR/Employee files/${empNo}_${v.fullName.replace(/\s+/g, "")}`,
        category: 3,
        docType: "folder",
        ownerId: user.userId,
        linkedEntityType: ENTITY,
        linkedEntityId: e.id,
        syncStatus: "queued",
      },
    });
    await onboardingTasks(tx, e, user.userId, now);
    await writeAudit(tx, {
      actor,
      action: "employee.create",
      entityType: ENTITY,
      entityId: e.id,
      sensitivity: "hr",
      after: { empNo, fullName: e.fullName, jobTitle: e.jobTitle },
    });
    return e;
  });
}

export async function updateEmployee(
  actor: Actor,
  id: string,
  raw: Partial<z.input<typeof employeeInput>> & { version: number; status?: "onboarding" | "active" | "notice" },
) {
  await hrUser(actor, "employee.update", id);
  const before = await prisma.employee.findUnique({ where: { id } });
  if (!before) throw new NotFoundError("Employee not found.");
  const p = employeeInput.partial().safeParse(raw);
  if (!p.success) fail(p.error);
  const v = p.data;
  if (v.managerId === id) throw new ValidationError("Someone can't manage themselves.", { managerId: "Invalid" });
  return prisma.$transaction(async (tx) => {
    const res = await tx.employee.updateMany({
      where: { id, version: raw.version },
      data: {
        ...(v.fullName ? { fullName: v.fullName } : {}),
        ...(v.jobTitle ? { jobTitle: v.jobTitle } : {}),
        ...(v.department ? { department: v.department } : {}),
        ...(v.managerId !== undefined ? { managerId: v.managerId || null } : {}),
        ...(v.employmentType ? { employmentType: v.employmentType } : {}),
        ...(v.probationEndDate !== undefined
          ? { probationEndDate: v.probationEndDate ? dateOnly(v.probationEndDate) : null }
          : {}),
        ...(v.phone !== undefined ? { phone: v.phone || null } : {}),
        ...(v.address !== undefined ? { address: v.address || null } : {}),
        ...(v.emergencyContact !== undefined ? { emergencyContact: v.emergencyContact || null } : {}),
        ...(v.nic ? { nicEncrypted: enc(v.nic) } : {}),
        ...(v.dob ? { dobEncrypted: enc(v.dob) } : {}),
        ...(v.bank ? { bankEncrypted: enc(v.bank) } : {}),
        ...(v.userId !== undefined ? { userId: v.userId || null } : {}),
        ...(raw.status && before.status !== "exited" ? { status: raw.status } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    // Encrypted fields are recorded as "changed", never their values.
    await writeAudit(tx, {
      actor,
      action: "employee.update",
      entityType: ENTITY,
      entityId: id,
      sensitivity: "hr",
      meta: { fields: Object.keys(v).map((k) => (["nic", "dob", "bank"].includes(k) ? `${k} (encrypted)` : k)) },
    });
    return tx.employee.findUniqueOrThrow({ where: { id } });
  });
}

/** HR-S10: NIC / DOB / bank details, decrypted only on purpose — and audited. */
export async function revealSensitive(actor: Actor, id: string, field: "nic" | "dob" | "bank", now: Date = new Date()) {
  const user = await hrUser(actor, "employee.reveal", id);
  requireStepUp(user, now);
  const e = await prisma.employee.findUnique({ where: { id } });
  if (!e) throw new NotFoundError("Employee not found.");
  const payload = field === "nic" ? e.nicEncrypted : field === "dob" ? e.dobEncrypted : e.bankEncrypted;
  await writeAudit(prisma, {
    actor,
    action: "employee.reveal",
    entityType: ENTITY,
    entityId: id,
    sensitivity: "hr",
    meta: { field },
  });
  return payload ? decryptField(payload) : null;
}

export function employeeScope(user: UserActor): Prisma.EmployeeWhereInput {
  if (hasArea(user, "hr", "limited")) return {};
  return { userId: user.userId };
}

export async function listEmployees(actor: Actor, filter: { view?: "current" | "exited" | "all"; q?: string } = {}) {
  const user = await requireHuman(actor, { action: "employee.list", entityType: ENTITY });
  await requireArea(actor, "hr", "limited", { action: "employee.list", entityType: ENTITY, sensitivity: "hr" });
  const q = filter.q?.trim();
  const view = filter.view ?? "current";
  const rows = await prisma.employee.findMany({
    where: {
      ...employeeScope(user),
      ...(view === "current" ? { status: { not: "exited" } } : view === "exited" ? { status: "exited" } : {}),
      ...(q
        ? {
            OR: [
              { fullName: { contains: q, mode: "insensitive" } },
              { empNo: { contains: q, mode: "insensitive" } },
              { department: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: [{ status: "asc" }, { fullName: "asc" }],
    take: 500,
  });
  const managers = new Map(
    (
      await prisma.employee.findMany({
        where: { id: { in: rows.map((r) => r.managerId).filter((x): x is string => !!x) } },
        select: { id: true, fullName: true },
      })
    ).map((m) => [m.id, m.fullName]),
  );
  // Never send encrypted payloads to the page.
  return rows.map(({ nicEncrypted, dobEncrypted, bankEncrypted, ...e }) => ({
    ...e,
    manager: e.managerId ? (managers.get(e.managerId) ?? null) : null,
    hasNic: !!nicEncrypted,
    hasDob: !!dobEncrypted,
    hasBank: !!bankEncrypted,
  }));
}

export async function getEmployee(actor: Actor, id: string) {
  const user = await requireHuman(actor, {
    action: "employee.view",
    entityType: ENTITY,
    entityId: id,
    sensitivity: "hr",
  });
  const own = await myEmployee(user);
  if (!hasArea(user, "hr", "limited") && own?.id !== id) {
    await writeAudit(prisma, {
      actor,
      action: "employee.view",
      entityType: ENTITY,
      entityId: id,
      outcome: "denied",
      sensitivity: "hr",
    });
    throw new ForbiddenError();
  }
  const e = await prisma.employee.findUnique({
    where: { id },
    include: {
      documents: { orderBy: { createdAt: "desc" } },
      leaveBalances: { include: { leaveType: true }, orderBy: { year: "desc" } },
      reviews: { orderBy: { createdAt: "desc" } },
      trainings: { orderBy: { date: "desc" } },
      assignments: { include: { asset: true }, orderBy: { assignedAt: "desc" } },
      offboarding: true,
    },
  });
  if (!e) throw new NotFoundError("Employee not found.");
  const [manager, linkedUser, tasks] = await Promise.all([
    e.managerId
      ? prisma.employee.findUnique({ where: { id: e.managerId }, select: { id: true, fullName: true } })
      : null,
    e.userId
      ? prisma.user.findUnique({
          where: { id: e.userId },
          select: { id: true, name: true, email: true, status: true, twoFactor: { select: { confirmedAt: true } } },
        })
      : null,
    prisma.task.findMany({
      where: { relatedEntityType: ENTITY, relatedEntityId: id, deletedAt: null },
      orderBy: [{ status: "asc" }, { dueAt: "asc" }],
      include: { owner: { select: { name: true } } },
    }),
  ]);
  const { nicEncrypted, dobEncrypted, bankEncrypted, ...rest } = e;
  const hr = isHr(user);
  return {
    employee: rest,
    sensitive: {
      nic: hr ? (nicEncrypted ? "•••••• (hidden)" : null) : null,
      dob: hr ? (dobEncrypted ? "•••• (hidden)" : null) : null,
      bank: hr ? (bankEncrypted ? "•••• (hidden)" : null) : null,
    },
    manager,
    linkedUser,
    tasks,
    canManage: hr,
    canSeeSalary: canSeeSalary(user),
  };
}

export async function addEmployeeDocument(
  actor: Actor,
  id: string,
  input: { title: string; kind: string; url?: string; file: { name: string; bytes: Buffer } | null },
) {
  const user = await hrUser(actor, "employee.document", id);
  if (input.title.trim().length < 3) throw new ValidationError("Name the document.", { title: "Required" });
  if (!input.file && !input.url) throw new ValidationError("Attach the file or link it.", { file: "Required" });
  if (!["contract", "id", "certificate", "other"].includes(input.kind))
    throw new ValidationError("Choose the kind of document.");
  return prisma.$transaction(async (tx) => {
    const fileId = input.file ? await saveUpload(tx, user, input.file, { entityType: ENTITY, entityId: id }) : null;
    const d = await tx.employeeDocument.create({
      data: { employeeId: id, title: input.title.trim(), kind: input.kind, url: input.url || null, fileId },
    });
    await writeAudit(tx, {
      actor,
      action: "employee.document",
      entityType: ENTITY,
      entityId: id,
      sensitivity: "hr",
      meta: { kind: input.kind, title: d.title },
    });
    if (input.kind === "contract" || input.kind === "id")
      await closeTasksFor(tx, ENTITY, id, "done", new Date()).catch(() => undefined);
    return d;
  });
}

/** HR-S6: the exit date starts offboarding (AUT-12) through the employee.exit_set event. */
export async function setExitDate(
  actor: Actor,
  id: string,
  input: { exitDate: string; reason: string; version: number },
) {
  await hrUser(actor, "employee.exit_set", id);
  if (!DATE.test(input.exitDate)) throw new ValidationError("Pick the last working day.", { exitDate: "Invalid" });
  if (input.reason.trim().length < 3) throw new ValidationError("Give the reason for leaving.", { reason: "Required" });
  const e = await prisma.employee.findUnique({ where: { id } });
  if (!e) throw new NotFoundError("Employee not found.");
  if (e.status === "exited") throw new ValidationError("This person has already left.");
  return prisma.$transaction(async (tx) => {
    const res = await tx.employee.updateMany({
      where: { id, version: input.version },
      data: {
        exitDate: dateOnly(input.exitDate),
        exitReason: input.reason.trim(),
        status: "notice",
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: "employee.exit_set",
      entityType: ENTITY,
      entityId: id,
      sensitivity: "hr",
      after: { exitDate: input.exitDate },
    });
    await emitEvent(tx, {
      type: "employee.exit_set",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { exitDate: input.exitDate },
    });
    return tx.employee.findUniqueOrThrow({ where: { id } });
  });
}

export async function employeeOptions(actor: Actor) {
  await requireArea(actor, "hr", "limited", { action: "employee.options", entityType: ENTITY });
  const [employees, users] = await Promise.all([
    prisma.employee.findMany({
      where: { status: { not: "exited" } },
      select: { id: true, fullName: true, empNo: true },
      orderBy: { fullName: "asc" },
    }),
    prisma.user.findMany({
      where: { status: "active", employee: null },
      select: { id: true, name: true, email: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return {
    employees: employees.map((e) => ({ id: e.id, name: `${e.fullName} (${e.empNo})` })),
    users: users.map((u) => ({ id: u.id, name: `${u.name} — ${u.email}` })),
  };
}
