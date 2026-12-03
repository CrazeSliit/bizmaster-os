/**
 * Offboarding (HR-10, HR-S6, HR-S7, AUT-12).
 *
 *  • the exit date starts the checklist (employee.exit_set → AUT-12): same-day
 *    access removal, Google Workspace suspension, equipment return, ownership
 *    reassignment, final settlement, exit documents — as tasks with owners
 *  • at 17:30 on the exit day the app account is deactivated and its sessions
 *    revoked; Google suspension stays a same-day task for the admin (no Admin SDK
 *    scope is configured)
 *  • exit can't complete while the person still owns open deals, tasks, renewals,
 *    clients or projects, or holds equipment; final settlement waits for the
 *    equipment to be returned or written off with approval
 */
import type { DomainEvent } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { TIME_ZONE } from "@/config/brand";
import { dateOnly } from "@/lib/periods";
import { addWorkingDays, toDateKey } from "@/lib/workdays";

const ENTITY = "OffboardingCase";
const SYSTEM = { kind: "system", job: "offboarding" } as const;

export const OFFBOARDING_ITEMS = [
  { field: "accessRevokedAt", label: "App access removed (automatic at 17:30 on the exit day)", who: "admin" },
  { field: "googleSuspendedAt", label: "Google Workspace account suspended (mail, Drive) — same day", who: "admin" },
  { field: "assetsReturnedAt", label: "Equipment returned and condition noted", who: "admin" },
  { field: "ownershipReassignedAt", label: "Deals, tasks, renewals, clients and projects reassigned", who: "manager" },
  { field: "finalSettlementAt", label: "Final settlement paid", who: "finance" },
  { field: "exitDocumentsAt", label: "Exit documents issued and filed", who: "hr" },
] as const;
export type OffboardingField = (typeof OFFBOARDING_ITEMS)[number]["field"];

/** AUT-12 handler: start the checklist (idempotent). */
export async function startOffboarding(tx: Tx, e: DomainEvent) {
  const emp = await tx.employee.findUnique({ where: { id: e.entityId } });
  if (!emp?.exitDate) return;
  const existing = await tx.offboardingCase.findUnique({ where: { employeeId: emp.id } });
  const exitKey = emp.exitDate.toISOString().slice(0, 10);
  if (existing) {
    await tx.offboardingCase.update({ where: { id: existing.id }, data: { exitDate: emp.exitDate } });
    return;
  }
  const c = await tx.offboardingCase.create({ data: { employeeId: emp.id, exitDate: emp.exitDate } });
  const cal = await loadCalendar(tx);
  const dueExit = endOfDay(exitKey, cal);
  const [admin, hr, finance, manager] = await Promise.all([
    tx.user.findFirst({
      where: { status: "active", roles: { some: { role: { key: "admin_ops" } } } },
      orderBy: { createdAt: "asc" },
    }),
    tx.user.findFirst({
      where: { status: "active", roles: { some: { role: { key: "hr" } } } },
      orderBy: { createdAt: "asc" },
    }),
    tx.user.findFirst({
      where: { status: "active", roles: { some: { role: { key: "finance" } } } },
      orderBy: { createdAt: "asc" },
    }),
    emp.managerId ? tx.employee.findUnique({ where: { id: emp.managerId }, select: { userId: true } }) : null,
  ]);
  const owner = await tx.user.findFirst({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    orderBy: { createdAt: "asc" },
  });
  const fallback = hr?.id ?? owner!.id;
  const whoId = (who: string) =>
    (who === "admin" ? admin?.id : who === "finance" ? finance?.id : who === "manager" ? manager?.userId : hr?.id) ??
    fallback;
  for (const item of OFFBOARDING_ITEMS) {
    await createSystemTask(tx, {
      sourceKey: `offboarding:${c.id}:${item.field}`,
      source: "hr",
      title: `${emp.fullName} leaves ${exitKey}: ${item.label}`,
      ownerId: whoId(item.who),
      dueAt: dueExit,
      priority: item.field === "accessRevokedAt" || item.field === "googleSuspendedAt" ? "urgent" : "high",
      relatedEntityType: ENTITY,
      relatedEntityId: c.id,
      link: `/hr/employees/${emp.id}`,
    });
  }
  await writeAudit(tx, {
    actor: SYSTEM,
    action: "offboarding.start",
    entityType: ENTITY,
    entityId: c.id,
    sensitivity: "hr",
    meta: { employeeId: emp.id, exitDate: exitKey },
  });
}

/** HR-S7: what the leaver still owns. */
export async function ownershipBlockers(db: Tx | typeof prisma, employeeId: string) {
  const emp = await db.employee.findUniqueOrThrow({ where: { id: employeeId } });
  const assets = await db.asset.findMany({
    where: { assignedToEmployeeId: employeeId, deletedAt: null, status: { in: ["assigned", "repair"] } },
    select: { id: true, tag: true, model: true },
  });
  if (!emp.userId) return { leads: 0, opportunities: 0, tasks: 0, renewals: 0, clients: 0, projects: 0, assets };
  const u = emp.userId;
  const [leads, opportunities, tasks, renewals, clients, projects] = await Promise.all([
    // CRM-S12: open leads and opportunities.
    db.lead.count({ where: { ownerId: u, status: "new" } }),
    db.opportunity.count({ where: { ownerId: u, deletedAt: null, stage: { notIn: ["WON", "LOST"] } } }),
    db.task.count({
      where: {
        ownerId: u,
        deletedAt: null,
        status: { in: ["open", "in_progress"] },
        relatedEntityType: { not: ENTITY },
      },
    }),
    // REN-S9: renewals the leaver owns, or whose login / 2FA device they hold.
    db.renewalItem.count({
      where: {
        deletedAt: null,
        status: { notIn: ["cancelled"] },
        OR: [{ ownerId: u }, { credentialHolderUserId: u }, { twoFactorHolderUserId: u }],
      },
    }),
    db.client.count({ where: { accountManagerId: u, status: { not: "churned" } } }),
    db.project.count({ where: { pmId: u, deletedAt: null, stage: { notIn: ["closed", "cancelled"] } } }),
  ]);
  return { leads, opportunities, tasks, renewals, clients, projects, assets };
}

function blockerText(b: Awaited<ReturnType<typeof ownershipBlockers>>): string[] {
  const out: string[] = [];
  if (b.leads) out.push(`${b.leads} open lead(s)`);
  if (b.opportunities) out.push(`${b.opportunities} open deal(s)`);
  if (b.tasks) out.push(`${b.tasks} open task(s)`);
  if (b.renewals) out.push(`${b.renewals} renewal(s) owned or with their login / 2FA`);
  if (b.clients) out.push(`${b.clients} client account(s)`);
  if (b.projects) out.push(`${b.projects} project(s)`);
  if (b.assets.length) out.push(`${b.assets.length} asset(s) not returned: ${b.assets.map((a) => a.tag).join(", ")}`);
  return out;
}

/** Hand everything the leaver owns to someone else in one go. */
export async function reassignOwnership(actor: Actor, employeeId: string, toUserId: string) {
  const ctx = { action: "offboarding.reassign", entityType: ENTITY, entityId: employeeId, sensitivity: "hr" as const };
  await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  const emp = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!emp?.userId) throw new ValidationError("This employee has no app account to reassign from.");
  if (toUserId === emp.userId) throw new ValidationError("Choose someone else.");
  const target = await prisma.user.findFirst({ where: { id: toUserId, status: "active" } });
  if (!target) throw new ValidationError("Choose an active user.", { toUserId: "Invalid" });
  const from = emp.userId;
  const cal = await loadCalendar();
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const held = await tx.renewalItem.findMany({
      where: {
        deletedAt: null,
        status: { notIn: ["cancelled"] },
        OR: [{ credentialHolderUserId: from }, { twoFactorHolderUserId: from }],
      },
      select: { id: true, name: true },
    });
    const moved = {
      leads: (await tx.lead.updateMany({ where: { ownerId: from, status: "new" }, data: { ownerId: toUserId } })).count,
      opportunities: (
        await tx.opportunity.updateMany({
          where: { ownerId: from, deletedAt: null, stage: { notIn: ["WON", "LOST"] } },
          data: { ownerId: toUserId },
        })
      ).count,
      tasks: (
        await tx.task.updateMany({
          where: {
            ownerId: from,
            deletedAt: null,
            status: { in: ["open", "in_progress"] },
            relatedEntityType: { not: ENTITY },
          },
          data: { ownerId: toUserId },
        })
      ).count,
      renewals: (
        await tx.renewalItem.updateMany({
          where: { ownerId: from, deletedAt: null, status: { notIn: ["cancelled"] } },
          data: { ownerId: toUserId },
        })
      ).count,
      renewalLogins: held.length,
      clients: (
        await tx.client.updateMany({
          where: { accountManagerId: from, status: { not: "churned" } },
          data: { accountManagerId: toUserId },
        })
      ).count,
      projects: (
        await tx.project.updateMany({
          where: { pmId: from, deletedAt: null, stage: { notIn: ["closed", "cancelled"] } },
          data: { pmId: toUserId },
        })
      ).count,
      companies: (
        await tx.company.updateMany({ where: { accountManagerId: from }, data: { accountManagerId: toUserId } })
      ).count,
    };
    // REN-S9 / C-6: the record names the new holder; the login and 2FA device still have to move — a task each.
    await tx.renewalItem.updateMany({
      where: { id: { in: held.map((r) => r.id) }, credentialHolderUserId: from },
      data: { credentialHolderUserId: toUserId },
    });
    await tx.renewalItem.updateMany({
      where: { id: { in: held.map((r) => r.id) }, twoFactorHolderUserId: from },
      data: { twoFactorHolderUserId: toUserId },
    });
    for (const r of held) {
      await createSystemTask(tx, {
        sourceKey: `offboarding:${employeeId}:renewal-login:${r.id}`,
        source: "offboarding",
        title: `Move the login and 2FA device for ${r.name} from ${emp.fullName} to you, and update the vault reference`,
        ownerId: toUserId,
        dueAt: addWorkingDays(now, 1, cal),
        relatedEntityType: "RenewalItem",
        relatedEntityId: r.id,
        link: `/renewals/${r.id}`,
      });
    }
    await notify(tx, {
      userId: toUserId,
      type: "task.assigned",
      title: `You took over ${emp.fullName}'s work`,
      body:
        Object.entries(moved)
          .filter(([, n]) => n)
          .map(([k, n]) => `${n} ${k}`)
          .join(", ") || "Nothing open.",
      link: "/command",
    });
    const c = await tx.offboardingCase.findUnique({ where: { employeeId } });
    if (c) await tx.offboardingCase.update({ where: { id: c.id }, data: { ownershipReassignedAt: new Date() } });
    await writeAudit(tx, {
      actor,
      action: "offboarding.reassign",
      entityType: ENTITY,
      entityId: employeeId,
      sensitivity: "hr",
      meta: { to: toUserId, moved },
    });
    return moved;
  });
}

/** Tick one checklist item; settlement waits for the equipment (HR-S7). */
export async function completeItem(actor: Actor, employeeId: string, field: OffboardingField, now: Date = new Date()) {
  const ctx = { action: "offboarding.item", entityType: ENTITY, entityId: employeeId, sensitivity: "hr" as const };
  const user = await requireHuman(actor, ctx);
  const c = await prisma.offboardingCase.findUnique({ where: { employeeId } });
  if (!c) throw new NotFoundError("No offboarding has started for this employee.");
  const item = OFFBOARDING_ITEMS.find((i) => i.field === field);
  if (!item) throw new ValidationError("Unknown checklist item.");
  const hr = user.access.hr === "full";
  const isFinance = user.isOwner || user.roleKeys.includes("finance");
  const isAdmin = user.isAdmin;
  if (!(hr || (item.who === "finance" && isFinance) || (item.who === "admin" && isAdmin))) throw new ForbiddenError();
  const blockers = await ownershipBlockers(prisma, employeeId);
  if (field === "assetsReturnedAt" && blockers.assets.length)
    throw new ValidationError(`Return first: ${blockers.assets.map((a) => `${a.tag} ${a.model}`).join(", ")}.`);
  if (field === "finalSettlementAt" && blockers.assets.length)
    throw new ValidationError(
      "Final settlement waits until the equipment is returned or written off with approval (HR-S7).",
    );
  if (field === "ownershipReassignedAt") {
    const owned = blockerText({ ...blockers, assets: [] });
    if (owned.length) throw new ValidationError(`Still owned: ${owned.join(", ")}. Reassign them first.`);
  }
  return prisma.$transaction(async (tx) => {
    const u = await tx.offboardingCase.update({ where: { id: c.id }, data: { [field]: c[field] ?? now } });
    await tx.task.updateMany({
      where: { sourceKey: `offboarding:${c.id}:${field}`, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: now },
    });
    await writeAudit(tx, {
      actor,
      action: "offboarding.item",
      entityType: ENTITY,
      entityId: c.id,
      sensitivity: "hr",
      meta: { field },
    });
    return u;
  });
}

/** HR-10: exit completes only with every item done and nothing left owned. */
export async function completeOffboarding(actor: Actor, employeeId: string, now: Date = new Date()) {
  const ctx = { action: "offboarding.complete", entityType: ENTITY, entityId: employeeId, sensitivity: "hr" as const };
  await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  const c = await prisma.offboardingCase.findUnique({ where: { employeeId }, include: { employee: true } });
  if (!c) throw new NotFoundError("No offboarding has started for this employee.");
  const missing = OFFBOARDING_ITEMS.filter((i) => !c[i.field]).map((i) => i.label);
  const owned = blockerText(await ownershipBlockers(prisma, employeeId));
  if (missing.length || owned.length)
    throw new ValidationError(
      `Exit can't be completed yet — ${[...missing.map((m) => `not done: ${m}`), ...owned.map((o) => `still owned: ${o}`)].join("; ")}.`,
    );
  return prisma.$transaction(async (tx) => {
    await tx.offboardingCase.update({ where: { id: c.id }, data: { status: "completed", completedAt: now } });
    await tx.employee.update({ where: { id: employeeId }, data: { status: "exited", version: { increment: 1 } } });
    await closeTasksFor(tx, ENTITY, c.id, "done", now);
    await writeAudit(tx, {
      actor,
      action: "offboarding.complete",
      entityType: ENTITY,
      entityId: c.id,
      sensitivity: "hr",
    });
  });
}

/**
 * HR-S6: at the end of the exit day the app account is deactivated and every
 * session revoked (immediate). Google suspension remains a same-day admin task.
 */
export async function runExitAccessRevocation(now: Date = new Date()): Promise<{ revoked: number }> {
  const cal = await loadCalendar();
  const today = toDateKey(now, TIME_ZONE);
  const leavers = await prisma.employee.findMany({
    where: { exitDate: { lte: dateOnly(today) }, userId: { not: null }, user: { status: "active" } },
    include: { offboarding: true },
  });
  let revoked = 0;
  for (const e of leavers) {
    const exitKey = e.exitDate!.toISOString().slice(0, 10);
    if (exitKey === today && now < endOfDay(exitKey, cal)) continue;
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: e.userId! }, data: { status: "deactivated", version: { increment: 1 } } });
      await tx.session.updateMany({ where: { userId: e.userId!, revokedAt: null }, data: { revokedAt: now } });
      if (e.offboarding && !e.offboarding.accessRevokedAt) {
        await tx.offboardingCase.update({ where: { id: e.offboarding.id }, data: { accessRevokedAt: now } });
        await tx.task.updateMany({
          where: {
            sourceKey: `offboarding:${e.offboarding.id}:accessRevokedAt`,
            status: { in: ["open", "in_progress"] },
          },
          data: { status: "done", completedAt: now },
        });
      }
      await writeAudit(tx, {
        actor: SYSTEM,
        action: "offboarding.access_revoked",
        entityType: "User",
        entityId: e.userId!,
        sensitivity: "hr",
        meta: { employeeId: e.id, exitDate: exitKey },
      });
    });
    revoked++;
  }
  return { revoked };
}

export async function offboardingView(actor: Actor, employeeId: string) {
  const ctx = { action: "offboarding.view", entityType: ENTITY, entityId: employeeId, sensitivity: "hr" as const };
  await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "limited", ctx);
  const c = await prisma.offboardingCase.findUnique({ where: { employeeId } });
  if (!c) return null;
  const blockers = await ownershipBlockers(prisma, employeeId);
  return {
    case: c,
    items: OFFBOARDING_ITEMS.map((i) => ({ ...i, doneAt: c[i.field] })),
    blockers,
    blockerText: blockerText(blockers),
  };
}
