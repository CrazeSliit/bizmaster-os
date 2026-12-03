/**
 * Clients (OPS-02, OPS-06, OPS-11, OPS-S6, OPS-S7).
 *
 *  • onboarding checklist: welcome, requirements, access (references only), kickoff
 *  • health check at go-live + 30 days, then quarterly: value, satisfaction,
 *    usage and payment behaviour 1–5; ≤ 2 → at risk (task + Owner told);
 *    upsell notes → one-click upsell opportunity
 *  • the lifecycle across the 13 stages of the operating model
 *  • email drafts (welcome, …) are reviewed and sent by a person, never automatically
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { createSystemTask } from "@/server/services/tasks";
import { configuredMailer } from "@/server/integrations/email/mailer";
import { LIFECYCLE_STAGES } from "@/config/modules";
import { TIME_ZONE } from "@/config/brand";
import { dec } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, addWorkingDays, toDateKey } from "@/lib/workdays";

const ENTITY = "Client";
export const AT_RISK_SCORE = 2;
export const QUARTERLY_DAYS = 91;

function clientScope(user: UserActor): Prisma.ClientWhereInput {
  if (user.access.projects === "full") return {};
  return {
    OR: [
      { accountManagerId: user.userId },
      { projects: { some: { OR: [{ pmId: user.userId }, { members: { some: { userId: user.userId } } }] } } },
    ],
  };
}

async function viewer(actor: Actor, action: string, entityId?: string) {
  const ctx = { action, entityType: ENTITY, entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "projects", "limited", ctx);
  return user;
}

async function manager(actor: Actor, clientId: string, action: string) {
  const user = await viewer(actor, action, clientId);
  const client = await prisma.client.findFirst({
    where: { id: clientId, ...clientScope(user) },
    include: { company: true },
  });
  if (!client) throw new NotFoundError("Client not found.");
  if (user.access.projects !== "full" && client.accountManagerId !== user.userId)
    throw new ForbiddenError("Only the account manager or Operations can change this client.");
  return { user, client };
}

export async function listClients(actor: Actor, filter: { status?: string; q?: string } = {}) {
  const user = await viewer(actor, "client.list");
  const q = filter.q?.trim();
  return prisma.client.findMany({
    where: {
      ...clientScope(user),
      ...(filter.status && ["onboarding", "active", "at_risk", "churned"].includes(filter.status)
        ? { status: filter.status as "active" }
        : {}),
      ...(q ? { company: { name: { contains: q, mode: "insensitive" } } } : {}),
    },
    include: {
      company: { select: { id: true, name: true } },
      accountManager: { select: { name: true } },
      projects: { where: { stage: { notIn: ["closed", "cancelled"] } }, select: { id: true } },
      tickets: { where: { status: { in: ["open", "in_progress", "waiting_client"] } }, select: { id: true } },
      healthChecks: { where: { completedAt: null }, orderBy: { dueAt: "asc" }, take: 1 },
    },
    orderBy: { company: { name: "asc" } },
  });
}

export async function getClient(actor: Actor, id: string) {
  const user = await viewer(actor, "client.view", id);
  const client = await prisma.client.findFirst({
    where: { id, ...clientScope(user) },
    include: {
      company: { include: { contacts: { where: { deletedAt: null }, orderBy: { isDecisionMaker: "desc" } } } },
      accountManager: { select: { id: true, name: true } },
      projects: { orderBy: { createdAt: "desc" }, include: { pm: { select: { name: true } } } },
      tickets: { orderBy: { createdAt: "desc" }, take: 20, include: { assignee: { select: { name: true } } } },
      healthChecks: { orderBy: { dueAt: "desc" }, include: { owner: { select: { name: true } } } },
      onboardingItems: { orderBy: { sortOrder: "asc" } },
    },
  });
  if (!client) throw new NotFoundError("Client not found.");
  const [drafts, renewals, folders] = await Promise.all([
    prisma.emailDraft.findMany({
      where: { relatedEntityType: ENTITY, relatedEntityId: id, status: "draft" },
      orderBy: { createdAt: "desc" },
    }),
    hasArea(user, "renewals", "limited")
      ? prisma.renewalItem.findMany({
          where: { clientCompanyId: client.companyId, deletedAt: null, status: { not: "cancelled" } },
          orderBy: { renewalDate: "asc" },
        })
      : Promise.resolve([]),
    prisma.documentLink.findMany({
      where: { linkedEntityType: "Company", linkedEntityId: client.companyId, docType: "folder" },
      orderBy: { title: "asc" },
    }),
  ]);
  const canEdit = user.access.projects === "full" || client.accountManagerId === user.userId;
  return { client, drafts, renewals, folders, canEdit };
}

export async function toggleOnboardingItem(actor: Actor, itemId: string, done: boolean, notes?: string) {
  const item = await prisma.onboardingChecklistItem.findUnique({ where: { id: itemId } });
  if (!item) throw new NotFoundError("Checklist item not found.");
  const { user } = await manager(actor, item.clientId, "client.onboarding");
  if (item.key === "access" && notes && /(password|passwd|pwd)\s*[:=]/i.test(notes))
    throw new ValidationError("Record where the credentials are kept, not the credentials (C-6).", {
      notes: "No secrets",
    });
  return prisma.$transaction(async (tx) => {
    const u = await tx.onboardingChecklistItem.update({
      where: { id: itemId },
      data: {
        done,
        doneAt: done ? new Date() : null,
        doneById: done ? user.userId : null,
        ...(notes !== undefined ? { notes: notes || null } : {}),
      },
    });
    await writeAudit(tx, {
      actor,
      action: done ? "client.onboarding_done" : "client.onboarding_undone",
      entityType: ENTITY,
      entityId: item.clientId,
      meta: { key: item.key },
    });
    return u;
  });
}

// ─── Health checks (OPS-06) ──────────────────────────────────────────────────

export const healthInput = z.object({
  valueScore: z.number().int().min(1).max(5),
  satisfactionScore: z.number().int().min(1).max(5),
  usageScore: z.number().int().min(1).max(5),
  paymentScore: z.number().int().min(1).max(5),
  notes: z.string().trim().max(2000).optional(),
  upsellNotes: z.string().trim().max(1000).optional(),
});

export async function completeHealthCheck(
  actor: Actor,
  checkId: string,
  raw: z.input<typeof healthInput>,
  now: Date = new Date(),
) {
  const check = await prisma.healthCheck.findUnique({ where: { id: checkId } });
  if (!check) throw new NotFoundError("Health check not found.");
  const { client } = await manager(actor, check.clientId, "client.health_check");
  if (check.completedAt) throw new ValidationError("This health check is already done.");
  const p = healthInput.safeParse(raw);
  if (!p.success) throw new ValidationError("Score each of the four areas from 1 to 5.");
  const s = p.data;
  const score = dec(s.valueScore + s.satisfactionScore + s.usageScore + s.paymentScore)
    .dividedBy(4)
    .toDecimalPlaces(1);
  const atRisk = score.lte(AT_RISK_SCORE);
  const cal = await loadCalendar();
  const today = toDateKey(now, TIME_ZONE);
  return prisma.$transaction(async (tx) => {
    const done = await tx.healthCheck.update({
      where: { id: checkId },
      data: {
        ...s,
        notes: s.notes || null,
        upsellNotes: s.upsellNotes || null,
        score,
        churnRisk: atRisk,
        completedAt: now,
      },
    });
    await tx.client.update({
      where: { id: client.id },
      data: {
        healthScore: score,
        ...(atRisk ? { status: "at_risk" } : client.status === "at_risk" ? { status: "active" } : {}),
        version: { increment: 1 },
      },
    });
    // Then quarterly.
    await tx.healthCheck.create({
      data: {
        clientId: client.id,
        type: "quarterly",
        dueAt: dateOnly(addDaysToKey(today, QUARTERLY_DAYS)),
        ownerId: client.accountManagerId,
      },
    });
    if (atRisk) {
      await createSystemTask(tx, {
        sourceKey: `client:${client.id}:at-risk:${checkId}`,
        source: "operations",
        title: `${client.company.name} scored ${score.toString()}/5 — call them and agree a recovery plan`,
        ownerId: client.accountManagerId,
        dueAt: addWorkingDays(now, 1, cal),
        priority: "urgent",
        relatedEntityType: ENTITY,
        relatedEntityId: client.id,
        link: `/ops/clients/${client.id}`,
      });
      const owners = await tx.user.findMany({
        where: { status: "active", roles: { some: { role: { key: "owner" } } } },
        select: { id: true },
      });
      for (const o of owners)
        await notify(tx, {
          userId: o.id,
          type: "task.escalated",
          title: "Client at risk",
          body: `${client.company.name} health check ${score.toString()}/5.`,
          link: `/ops/clients/${client.id}`,
          priority: "high",
        });
    }
    await writeAudit(tx, {
      actor,
      action: "client.health_check",
      entityType: ENTITY,
      entityId: client.id,
      after: { score: score.toString(), atRisk },
    });
    await emitEvent(tx, {
      type: "health_check.completed",
      entityType: "HealthCheck",
      entityId: checkId,
      actor,
      payload: { clientId: client.id, score: score.toString(), atRisk },
    });
    return done;
  });
}

/** OPS-S7: one click from a health check's upsell notes to an Upsell opportunity. */
export async function createUpsellFromHealthCheck(actor: Actor, checkId: string, now: Date = new Date()) {
  const ctx = { action: "client.upsell", entityType: "HealthCheck", entityId: checkId };
  const user = await requireHuman(actor, ctx);
  const check = await prisma.healthCheck.findUnique({
    where: { id: checkId },
    include: { client: { include: { company: true } } },
  });
  if (!check) throw new NotFoundError("Health check not found.");
  if (!hasArea(user, "crm", "full") && user.access.projects !== "full" && check.client.accountManagerId !== user.userId)
    throw new ForbiddenError();
  if (check.upsellOpportunityId) throw new ValidationError("An upsell project already exists for this health check.");
  if (!check.upsellNotes) throw new ValidationError("Write the upsell idea in the health check first.");
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const number = await allocateNumber(tx, "OPP", now);
    const opp = await tx.opportunity.create({
      data: {
        number,
        companyId: check.client.companyId,
        title: check.upsellNotes!.slice(0, 120),
        requirement: `From the health check of ${toDateKey(check.completedAt ?? now, TIME_ZONE)}: ${check.upsellNotes}`,
        type: "upsell",
        ownerId: check.client.accountManagerId,
        nextAction: "Call the client about the new need",
        nextActionDueAt: addWorkingDays(now, 2, cal),
        stageChanges: { create: { toStage: "NEW_LEAD", actorId: user.userId, note: "Upsell from health check" } },
      },
    });
    await tx.healthCheck.update({ where: { id: checkId }, data: { upsellOpportunityId: opp.id } });
    await writeAudit(tx, {
      actor,
      action: "client.upsell",
      entityType: "Opportunity",
      entityId: opp.id,
      meta: { healthCheckId: checkId },
    });
    await emitEvent(tx, {
      type: "opportunity.stage_changed",
      entityType: "Opportunity",
      entityId: opp.id,
      actor,
      payload: { to: "NEW_LEAD", upsell: true },
    });
    return opp;
  });
}

/** Due health checks → a task for the account manager (once per check). */
export async function runHealthCheckReminders(now: Date = new Date()): Promise<{ tasks: number }> {
  const today = toDateKey(now, TIME_ZONE);
  const due = await prisma.healthCheck.findMany({
    where: { completedAt: null, dueAt: { lte: dateOnly(today) } },
    include: { client: { include: { company: { select: { name: true } } } } },
  });
  const cal = await loadCalendar();
  let tasks = 0;
  for (const h of due) {
    const t = await prisma.$transaction((tx) =>
      createSystemTask(tx, {
        sourceKey: `health-check:${h.id}`,
        source: "operations",
        title: `Health check: ${h.client.company.name} (${h.type === "golive_plus_30" ? "30 days after go-live" : "quarterly"})`,
        ownerId: h.ownerId,
        dueAt: addWorkingDays(now, 2, cal),
        relatedEntityType: ENTITY,
        relatedEntityId: h.clientId,
        link: `/ops/health-checks?focus=${h.id}`,
      }),
    );
    if (t) tasks++;
  }
  return { tasks };
}

export async function listHealthChecks(actor: Actor, view: "due" | "done" = "due") {
  const user = await viewer(actor, "client.health_checks");
  return prisma.healthCheck.findMany({
    where: { client: clientScope(user), ...(view === "due" ? { completedAt: null } : { completedAt: { not: null } }) },
    include: { client: { include: { company: { select: { name: true } } } }, owner: { select: { name: true } } },
    orderBy: view === "due" ? { dueAt: "asc" } : { completedAt: "desc" },
    take: 200,
  });
}

// ─── Lifecycle (OPS-11) ──────────────────────────────────────────────────────

export interface LifecycleStep {
  stage: (typeof LIFECYCLE_STAGES)[number];
  at: Date | null;
  detail?: string;
  href?: string;
}

export async function clientLifecycle(actor: Actor, clientId: string) {
  const user = await viewer(actor, "client.lifecycle", clientId);
  const client = await prisma.client.findFirst({
    where: { id: clientId, ...clientScope(user) },
    include: { company: true },
  });
  if (!client) throw new NotFoundError("Client not found.");
  const companyId = client.companyId;
  const seeFinance = hasArea(user, "finance", "full");
  const seeCrm = hasArea(user, "crm", "limited");
  const [
    lead,
    firstActivity,
    meeting,
    requirementMove,
    qualifiedMove,
    proposal,
    negotiation,
    won,
    invoice,
    payment,
    project,
    ticket,
    renewal,
  ] = await Promise.all([
    prisma.lead.findFirst({ where: { companyId }, orderBy: { createdAt: "asc" } }),
    prisma.activity.findFirst({ where: { companyId, twoWay: true }, orderBy: { occurredAt: "asc" } }),
    prisma.activity.findFirst({
      where: { companyId, type: { in: ["meeting", "visit"] } },
      orderBy: { occurredAt: "asc" },
    }),
    prisma.opportunityStageChange.findFirst({
      where: { opportunity: { companyId }, toStage: "REQUIREMENT" },
      orderBy: { at: "asc" },
    }),
    // E-79: the requirement is now gathered on the move to Qualified; older records moved to Requirement.
    prisma.opportunityStageChange.findFirst({
      where: { opportunity: { companyId }, toStage: "QUALIFIED" },
      orderBy: { at: "asc" },
    }),
    prisma.proposal.findFirst({
      where: { opportunity: { companyId }, sentAt: { not: null } },
      orderBy: { sentAt: "asc" },
    }),
    prisma.opportunityStageChange.findFirst({
      where: { opportunity: { companyId }, toStage: "NEGOTIATION" },
      orderBy: { at: "asc" },
    }),
    prisma.deal.findFirst({ where: { opportunity: { companyId }, cancelledAt: null }, orderBy: { wonAt: "desc" } }),
    prisma.invoice.findFirst({ where: { companyId, number: { not: null } }, orderBy: { issueDate: "desc" } }),
    prisma.payment.findFirst({ where: { companyId, status: { not: "bounced" } }, orderBy: { receivedOn: "desc" } }),
    prisma.project.findFirst({ where: { clientId }, orderBy: { createdAt: "desc" } }),
    prisma.supportTicket.findFirst({ where: { clientId }, orderBy: { createdAt: "desc" } }),
    prisma.renewalItem.findFirst({
      where: { clientCompanyId: companyId, deletedAt: null },
      orderBy: { renewalDate: "asc" },
    }),
  ]);
  const steps: LifecycleStep[] = [
    { stage: "Lead", at: lead?.createdAt ?? client.company.createdAt, detail: lead?.number },
    { stage: "Contact", at: firstActivity?.occurredAt ?? null },
    { stage: "Meeting", at: meeting?.occurredAt ?? null },
    { stage: "Requirement", at: (requirementMove ?? qualifiedMove)?.at ?? null },
    {
      stage: "Proposal",
      at: proposal?.sentAt ?? null,
      detail: proposal ? `${proposal.number} v${proposal.revision}` : undefined,
      href: seeCrm && proposal && hasArea(user, "crm", "full") ? `/crm/proposals/${proposal.id}` : undefined,
    },
    { stage: "Negotiation", at: negotiation?.at ?? null },
    { stage: "Won", at: won?.wonAt ?? null, detail: won?.number },
    {
      stage: "Invoice",
      at: seeFinance ? (invoice?.issueDate ?? null) : invoice ? invoice.issueDate : null,
      detail: seeFinance ? (invoice?.number ?? undefined) : undefined,
      href: seeFinance && invoice ? `/finance/invoices/${invoice.id}` : undefined,
    },
    { stage: "Payment", at: payment ? payment.receivedOn : null, detail: seeFinance ? payment?.number : undefined },
    { stage: "Onboard", at: client.onboardedAt ?? client.createdAt },
    {
      stage: "Deliver",
      at: project?.goLiveAt ?? project?.startDate ?? null,
      detail: project ? `${project.number} · ${project.stage.replace("_", "-")}` : undefined,
      href: project ? `/ops/projects/${project.id}` : undefined,
    },
    { stage: "Support", at: ticket?.createdAt ?? null, detail: ticket?.number },
    {
      stage: "Renew",
      at: renewal?.renewalDate ?? null,
      detail: renewal ? `${renewal.name} renews` : undefined,
      href: renewal && hasArea(user, "renewals", "limited") ? `/renewals/${renewal.id}` : undefined,
    },
  ];
  // The current stage is the furthest one reached (Renew loops back to a new sale).
  let current = 0;
  steps.forEach((s, i) => {
    if (s.at && i !== steps.length - 1) current = i;
  });
  if (renewal && project?.stage === "renewal") current = steps.length - 1;
  return { client, steps, current };
}

// ─── Email drafts (OPS-01.6) ─────────────────────────────────────────────────

export async function updateEmailDraft(
  actor: Actor,
  id: string,
  input: { subject: string; body: string; toEmail: string },
) {
  const d = await prisma.emailDraft.findUnique({ where: { id } });
  if (!d) throw new NotFoundError("Draft not found.");
  const user = await requireHuman(actor, { action: "email_draft.update", entityType: "EmailDraft", entityId: id });
  if (d.ownerId !== user.userId && !user.isOwner) throw new ForbiddenError("Only the draft's owner can change it.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.toEmail))
    throw new ValidationError("Enter a valid email address.", { toEmail: "Invalid" });
  if (d.status !== "draft") throw new ValidationError(`This email was already ${d.status}.`);
  return prisma.$transaction(async (tx) => {
    const u = await tx.emailDraft.update({
      where: { id },
      data: {
        subject: input.subject.trim().slice(0, 200),
        body: input.body.trim().slice(0, 10000),
        toEmail: input.toEmail.trim(),
      },
    });
    await writeAudit(tx, { actor, action: "email_draft.update", entityType: "EmailDraft", entityId: id });
    return u;
  });
}

/** A person presses send — the system never auto-sends client emails. */
export async function sendEmailDraft(actor: Actor, id: string, now: Date = new Date()) {
  const d = await prisma.emailDraft.findUnique({ where: { id } });
  if (!d) throw new NotFoundError("Draft not found.");
  const user = await requireHuman(actor, { action: "email_draft.send", entityType: "EmailDraft", entityId: id });
  if (d.ownerId !== user.userId && !user.isOwner) throw new ForbiddenError("Only the draft's owner can send it.");
  if (d.status !== "draft") throw new ValidationError(`This email was already ${d.status}.`);
  const mailer = configuredMailer();
  if (!mailer)
    throw new ValidationError(
      "No email transport is configured (SMTP_URL). Copy the text into your email instead and mark it sent.",
    );
  await mailer.send({ to: d.toEmail, subject: d.subject, text: d.body });
  return prisma.$transaction(async (tx) => {
    const u = await tx.emailDraft.update({ where: { id }, data: { status: "sent", sentAt: now } });
    await tx.task.updateMany({
      where: {
        relatedEntityType: d.relatedEntityType ?? "",
        relatedEntityId: d.relatedEntityId ?? "",
        sourceKey: { contains: ":welcome:" },
        status: { in: ["open", "in_progress"] },
      },
      data: { status: "done", completedAt: now },
    });
    await writeAudit(tx, {
      actor,
      action: "email_draft.send",
      entityType: "EmailDraft",
      entityId: id,
      meta: { to: d.toEmail },
    });
    return u;
  });
}

export async function closeEmailDraft(
  actor: Actor,
  id: string,
  outcome: "sent_manually" | "discarded",
  now: Date = new Date(),
) {
  const d = await prisma.emailDraft.findUnique({ where: { id } });
  if (!d) throw new NotFoundError("Draft not found.");
  const user = await requireHuman(actor, { action: "email_draft.close", entityType: "EmailDraft", entityId: id });
  if (d.ownerId !== user.userId && !user.isOwner) throw new ForbiddenError("Only the draft's owner can close it.");
  return prisma.$transaction(async (tx) => {
    const u = await tx.emailDraft.update({
      where: { id },
      data: { status: outcome === "discarded" ? "discarded" : "sent", sentAt: outcome === "discarded" ? null : now },
    });
    if (outcome === "sent_manually")
      await tx.task.updateMany({
        where: {
          relatedEntityType: d.relatedEntityType ?? "",
          relatedEntityId: d.relatedEntityId ?? "",
          sourceKey: { contains: ":welcome:" },
          status: { in: ["open", "in_progress"] },
        },
        data: { status: "done", completedAt: now },
      });
    await writeAudit(tx, { actor, action: `email_draft.${outcome}`, entityType: "EmailDraft", entityId: id });
    return u;
  });
}
