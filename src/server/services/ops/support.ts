/**
 * Support tickets (OPS-08, OPS-S10).
 *
 * SLA by priority in working hours (Settings › ops.slaHours: urgent 4 h,
 * high 1 working day, normal 3, low 5). A client-visible reference
 * (TKT-YYYY-NNNN). A breach escalates to the project's PM (or the account
 * manager), and if still open after another SLA period, to the Owner.
 */
import { z } from "zod";
import type { Priority, Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask } from "@/server/services/tasks";
import { addBusinessMinutes } from "@/lib/workdays";

const ENTITY = "SupportTicket";
export const OPEN_TICKET = ["open", "in_progress", "waiting_client"];
export const TICKET_STATUSES = ["open", "in_progress", "waiting_client", "resolved", "closed"] as const;

function ticketScope(user: UserActor): Prisma.SupportTicketWhereInput {
  if (user.access.projects === "full") return {};
  return {
    OR: [
      { assigneeId: user.userId },
      { client: { accountManagerId: user.userId } },
      { project: { OR: [{ pmId: user.userId }, { members: { some: { userId: user.userId } } }] } },
    ],
  };
}

async function viewer(actor: Actor, action: string, entityId?: string) {
  const ctx = { action, entityType: ENTITY, entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "projects", "limited", ctx);
  return user;
}

export async function slaDueAt(priority: Priority, from: Date): Promise<Date> {
  const [sla, cal] = await Promise.all([getSetting(prisma, "ops.slaHours"), loadCalendar()]);
  return addBusinessMinutes(from, sla[priority] * 60, cal);
}

export const ticketInput = z.object({
  clientId: z.string().min(1, "Choose the client"),
  projectId: z.string().optional(),
  title: z.string().trim().min(3, "Summarise the issue").max(200),
  description: z.string().trim().min(5, "Describe the issue").max(5000),
  priority: z.enum(["urgent", "high", "normal", "low"]).default("normal"),
  assigneeId: z.string().optional(),
});

export async function createTicket(actor: Actor, raw: z.input<typeof ticketInput>, now: Date = new Date()) {
  const user = await viewer(actor, "ticket.create");
  const p = ticketInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid ticket");
  const input = p.data;
  const client = await prisma.client.findUnique({
    where: { id: input.clientId },
    include: { company: { select: { name: true } } },
  });
  if (!client) throw new ValidationError("Client not found.", { clientId: "Not found" });
  const project = input.projectId
    ? await prisma.project.findFirst({ where: { id: input.projectId, clientId: client.id } })
    : null;
  if (input.projectId && !project) throw new ValidationError("That project belongs to another client.");
  const assigneeId = input.assigneeId || project?.pmId || client.accountManagerId;
  const slaDue = await slaDueAt(input.priority, now);
  return prisma.$transaction(async (tx) => {
    const number = await allocateNumber(tx, "TKT", now);
    const t = await tx.supportTicket.create({
      data: {
        number,
        clientId: client.id,
        projectId: project?.id ?? null,
        title: input.title,
        description: input.description,
        priority: input.priority,
        assigneeId,
        slaDueAt: slaDue,
        nextAction: "Respond to the client",
        nextActionDueAt: slaDue,
        createdById: user.userId,
      },
    });
    if (assigneeId !== user.userId)
      await notify(tx, {
        userId: assigneeId,
        type: "task.assigned",
        title: `New ${input.priority} ticket ${number}`,
        body: `${client.company.name}: ${input.title}`,
        link: `/ops/support?focus=${t.id}`,
        priority: input.priority === "urgent" ? "urgent" : "normal",
      });
    await writeAudit(tx, {
      actor,
      action: "ticket.create",
      entityType: ENTITY,
      entityId: t.id,
      after: { number, priority: t.priority, slaDueAt: slaDue },
    });
    return t;
  });
}

export async function updateTicket(
  actor: Actor,
  id: string,
  input: {
    status?: (typeof TICKET_STATUSES)[number];
    assigneeId?: string;
    nextAction?: string;
    nextActionDueAt?: Date;
    note?: string;
    version: number;
  },
  now: Date = new Date(),
) {
  const user = await viewer(actor, "ticket.update", id);
  const t = await prisma.supportTicket.findFirst({ where: { id, ...ticketScope(user) } });
  if (!t) throw new NotFoundError("Ticket not found.");
  if (user.access.projects !== "full" && t.assigneeId !== user.userId)
    throw new ForbiddenError("Only the assignee or Operations can update this ticket.");
  const status = input.status ?? t.status;
  const open = OPEN_TICKET.includes(status);
  if (open && status !== "open" && !(input.nextAction ?? t.nextAction))
    throw new ValidationError("Every open ticket needs a next action and a date (P-2).", { nextAction: "Required" });
  return prisma.$transaction(async (tx) => {
    const res = await tx.supportTicket.updateMany({
      where: { id, version: input.version },
      data: {
        status,
        ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
        ...(input.nextAction !== undefined ? { nextAction: input.nextAction } : {}),
        ...(input.nextActionDueAt ? { nextActionDueAt: input.nextActionDueAt } : {}),
        ...(!t.firstResponseAt && status !== "open" ? { firstResponseAt: now } : {}),
        ...(status === "resolved" || status === "closed"
          ? { resolvedAt: t.resolvedAt ?? now, nextAction: null, nextActionDueAt: null }
          : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    if (!open) await closeTasksFor(tx, ENTITY, id, "done", now);
    await writeAudit(tx, {
      actor,
      action: "ticket.update",
      entityType: ENTITY,
      entityId: id,
      before: { status: t.status, assigneeId: t.assigneeId },
      after: { status, assigneeId: input.assigneeId ?? t.assigneeId },
      meta: { note: input.note },
    });
    return tx.supportTicket.findUniqueOrThrow({ where: { id } });
  });
}

/** OPS-S10: breach → PM (level 1); still open one more SLA period later → Owner (level 2). */
export async function runSlaChecks(now: Date = new Date()): Promise<{ breached: number; escalated: number }> {
  const [sla, cal] = await Promise.all([getSetting(prisma, "ops.slaHours"), loadCalendar()]);
  const open = await prisma.supportTicket.findMany({
    where: { status: { in: OPEN_TICKET }, slaDueAt: { lt: now } },
    include: { client: { include: { company: { select: { name: true } } } }, project: { select: { pmId: true } } },
  });
  let breached = 0;
  let escalated = 0;
  for (const t of open) {
    await prisma.$transaction(async (tx) => {
      if (t.escalationLevel === 0) {
        const pm = t.project?.pmId ?? t.client.accountManagerId;
        await tx.supportTicket.update({
          where: { id: t.id },
          data: { breachedAt: t.breachedAt ?? now, escalationLevel: 1 },
        });
        await createSystemTask(tx, {
          sourceKey: `ticket:${t.id}:breach`,
          source: "support",
          title: `SLA breached: ${t.number} (${t.client.company.name}) — ${t.title}`,
          ownerId: pm,
          dueAt: addBusinessMinutes(now, 60, cal),
          priority: "urgent",
          relatedEntityType: ENTITY,
          relatedEntityId: t.id,
          link: `/ops/support?focus=${t.id}`,
        });
        await emitEvent(tx, {
          type: "ticket.breached",
          entityType: ENTITY,
          entityId: t.id,
          actor: null,
          payload: { clientId: t.clientId, priority: t.priority },
        });
        await writeAudit(tx, { actor: null, action: "ticket.breached", entityType: ENTITY, entityId: t.id });
        breached++;
      } else if (
        t.escalationLevel === 1 &&
        t.breachedAt &&
        addBusinessMinutes(t.breachedAt, sla[t.priority] * 60, cal) < now
      ) {
        await tx.supportTicket.update({ where: { id: t.id }, data: { escalationLevel: 2 } });
        const owners = await tx.user.findMany({
          where: { status: "active", roles: { some: { role: { key: "owner" } } } },
          select: { id: true },
        });
        for (const o of owners)
          await notify(tx, {
            userId: o.id,
            type: "task.escalated",
            title: "Support ticket still breached",
            body: `${t.number} — ${t.client.company.name}: ${t.title}`,
            link: `/ops/support?focus=${t.id}`,
            priority: "urgent",
          });
        await writeAudit(tx, { actor: null, action: "ticket.escalated_owner", entityType: ENTITY, entityId: t.id });
        escalated++;
      }
    });
  }
  return { breached, escalated };
}

export async function listTickets(
  actor: Actor,
  filter: { view?: "open" | "breached" | "mine" | "closed"; q?: string } = {},
) {
  const user = await viewer(actor, "ticket.list");
  const view = filter.view ?? "open";
  const q = filter.q?.trim();
  return prisma.supportTicket.findMany({
    where: {
      ...ticketScope(user),
      ...(view === "open"
        ? { status: { in: OPEN_TICKET } }
        : view === "breached"
          ? { status: { in: OPEN_TICKET }, breachedAt: { not: null } }
          : view === "mine"
            ? { status: { in: OPEN_TICKET }, assigneeId: user.userId }
            : { status: { in: ["resolved", "closed"] } }),
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" } },
              { title: { contains: q, mode: "insensitive" } },
              { client: { company: { name: { contains: q, mode: "insensitive" } } } },
            ],
          }
        : {}),
    },
    include: {
      client: { include: { company: { select: { name: true } } } },
      assignee: { select: { id: true, name: true } },
      project: { select: { id: true, number: true } },
    },
    orderBy: [{ slaDueAt: "asc" }],
    take: 300,
  });
}
