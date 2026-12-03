/**
 * Projects (OPS-03/04/05/07/09/10, OPS-S3/S4/S5/S8/S11).
 *
 * Planning → Execution → Go-live → Support → Renewal → Closed. Leaving a stage
 * needs its definition of done, checked on the server:
 *   planning  → scope signed off by the client (date + signer + file)
 *   execution → internal QA passed and client feedback logged
 *   go-live   → client acceptance recorded and the handover pack complete
 *   support   → every issue closed or scheduled
 *   renewal   → renewal decision recorded — and closing needs a lesson learned
 */
import { z } from "zod";
import type { Milestone, Prisma, Project, ProjectStage } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { loadCalendar } from "@/server/services/calendar";
import { ruleNumber } from "@/server/automation/config";
import { saveUpload } from "@/server/services/files";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { TIME_ZONE } from "@/config/brand";
import { dec } from "@/lib/money";
import { dateOnly, periodContaining, shiftPeriod } from "@/lib/periods";
import {
  addDaysToKey,
  addWorkingDays,
  seekWorkingDay,
  toDateKey,
  workingDaysBetween,
  type WorkCalendar,
} from "@/lib/workdays";

const ENTITY = "Project";
export const DELIVERY_STAGES: ProjectStage[] = ["planning", "execution", "go_live", "support", "renewal", "closed"];
export const STAGE_LABELS: Record<ProjectStage, string> = {
  planning: "Planning",
  execution: "Execution",
  go_live: "Go-live",
  support: "Support",
  renewal: "Renewal",
  closed: "Closed",
  cancelled: "Cancelled",
};
export const OPEN_MILESTONE = ["planned", "in_progress"];
export const HEALTH_CHECK_AFTER_GO_LIVE_DAYS = 30;
export const MILESTONE_ESCALATE_WORKING_DAYS = 3;

const keyOf = (d: Date) => d.toISOString().slice(0, 10);

export class DefinitionOfDoneError extends ValidationError {
  constructor(public missing: string[]) {
    super(`Not done yet: ${missing.join("; ")}.`);
  }
}

/** Full Projects sees all; limited sees projects they lead or work on, and (Sales) their own accounts' projects (11.2). */
export function projectScope(user: UserActor): Prisma.ProjectWhereInput {
  if (user.access.projects === "full") return { deletedAt: null };
  return {
    deletedAt: null,
    OR: [
      { pmId: user.userId },
      { members: { some: { userId: user.userId } } },
      { client: { accountManagerId: user.userId } },
      { deal: { opportunity: { ownerId: user.userId } } },
    ],
  };
}

async function viewer(actor: Actor, action: string, entityId?: string): Promise<UserActor> {
  const ctx = { action, entityType: ENTITY, entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "projects", "limited", ctx);
  return user;
}

/** Full Projects (Admin/Ops, Owner) or the project's PM may run the project. */
async function editable(actor: Actor, id: string, action: string) {
  const user = await viewer(actor, action, id);
  const p = await prisma.project.findFirst({ where: { id, ...projectScope(user) }, include: { handover: true } });
  if (!p) throw new NotFoundError("Project not found.");
  if (user.access.projects !== "full" && p.pmId !== user.userId) {
    await writeAudit(prisma, {
      actor,
      action,
      entityType: ENTITY,
      entityId: id,
      outcome: "denied",
      meta: { reason: "not the PM" },
    });
    throw new ForbiddenError("Only the project manager or Operations can change this project.");
  }
  return { user, project: p };
}

// ─── Creation from a template (OPS-09) ───────────────────────────────────────

type TemplateTask = { title: string; stage: string; offsetDays: number };
type TemplateMilestone = { name: string; stage: string; offsetDays: number; billable: boolean };

function workingKey(startKey: string, offsetDays: number, cal: WorkCalendar): string {
  return seekWorkingDay(addDaysToKey(startKey, offsetDays), cal, 1);
}

/** Inside the caller's transaction (deal won or manual). Milestones and tasks come from the template. */
export async function createProjectTx(
  tx: Tx,
  actor: Actor,
  input: {
    clientId: string;
    name: string;
    pmId: string;
    templateId: string;
    dealId?: string | null;
    startKey: string;
    businessUnitId?: string | null;
  },
  now: Date,
): Promise<Project & { milestones: Milestone[] }> {
  const template = await tx.projectTemplate.findUniqueOrThrow({ where: { id: input.templateId } });
  const cal = await loadCalendar(tx);
  const milestones = (template.milestones as TemplateMilestone[]) ?? [];
  const tasks = (template.tasks as TemplateTask[]) ?? [];
  const lastOffset = Math.max(0, ...milestones.map((m) => m.offsetDays), ...tasks.map((t) => t.offsetDays));
  const number = await allocateNumber(tx, "PRJ", now);
  const project = await tx.project.create({
    data: {
      number,
      clientId: input.clientId,
      dealId: input.dealId ?? null,
      templateId: template.id,
      name: input.name,
      stage: "planning",
      startDate: dateOnly(input.startKey),
      targetDate: dateOnly(workingKey(input.startKey, lastOffset, cal)),
      pmId: input.pmId,
      businessUnitId: input.businessUnitId ?? null,
      nextAction: "Get the scope signed off by the client",
      nextActionDueAt: endOfDay(workingKey(input.startKey, 7, cal), cal),
      members: { create: [{ userId: input.pmId, role: "pm" }] },
      milestones: {
        create: milestones.map((m, i) => {
          const due = workingKey(input.startKey, m.offsetDays, cal);
          return {
            name: m.name,
            stage: m.stage as ProjectStage,
            dueDate: dateOnly(due),
            billable: m.billable,
            ownerId: input.pmId,
            nextAction: `Deliver: ${m.name}`,
            nextActionDueAt: endOfDay(due, cal),
            sortOrder: i,
          };
        }),
      },
    },
    include: { milestones: { orderBy: { sortOrder: "asc" } } },
  });
  for (const [i, t] of tasks.entries()) {
    const due = workingKey(input.startKey, t.offsetDays, cal);
    await createSystemTask(tx, {
      sourceKey: `project:${project.id}:template:${i}`,
      source: "projects",
      title: `${project.number}: ${t.title}`,
      ownerId: input.pmId,
      dueAt: endOfDay(due, cal),
      type: "follow_up",
      relatedEntityType: ENTITY,
      relatedEntityId: project.id,
      link: `/ops/projects/${project.id}`,
      notifyOwner: false,
    });
  }
  await writeAudit(tx, {
    actor,
    action: "project.create",
    entityType: ENTITY,
    entityId: project.id,
    after: { number, name: project.name, template: template.key, dealId: project.dealId },
  });
  return project;
}

export const projectInput = z.object({
  clientId: z.string().min(1, "Choose the client"),
  name: z.string().trim().min(3, "Name the project").max(160),
  pmId: z.string().min(1, "Choose the project manager"),
  templateId: z.string().min(1, "Choose a template"),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the start date"),
});

export async function createProject(actor: Actor, raw: z.input<typeof projectInput>, now: Date = new Date()) {
  const ctx = { action: "project.create", entityType: ENTITY };
  await requireHuman(actor, ctx);
  await requireArea(actor, "projects", "full", ctx);
  const p = projectInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid project");
  const client = await prisma.client.findUnique({ where: { id: p.data.clientId } });
  if (!client) throw new ValidationError("Client not found.", { clientId: "Not found" });
  return prisma.$transaction(async (tx) => {
    const project = await createProjectTx(tx, actor, { ...p.data, startKey: p.data.startDate }, now);
    await emitEvent(tx, {
      type: "project.stage_changed",
      entityType: ENTITY,
      entityId: project.id,
      actor,
      payload: { to: "planning", clientId: project.clientId },
    });
    return project;
  });
}

// ─── Definition of done (OPS-03) ─────────────────────────────────────────────

export const HANDOVER_ITEMS = [
  "documentation",
  "training notes",
  "support contacts",
  "credential references",
  "renewal date",
] as const;

export function handoverMissing(
  h: {
    documentationUrl: string | null;
    trainingNotesUrl: string | null;
    supportContacts: string | null;
    credentialReferences: unknown;
    renewalDate: Date | null;
  } | null,
): string[] {
  if (!h) return [...HANDOVER_ITEMS];
  const missing: string[] = [];
  if (!h.documentationUrl) missing.push("documentation");
  if (!h.trainingNotesUrl) missing.push("training notes");
  if (!h.supportContacts) missing.push("support contacts");
  if (!Array.isArray(h.credentialReferences) || h.credentialReferences.length === 0)
    missing.push("credential references");
  if (!h.renewalDate) missing.push("renewal date");
  return missing;
}

export async function exitMissing(
  db: Tx | typeof prisma,
  p: Project & { handover: Parameters<typeof handoverMissing>[0] },
): Promise<string[]> {
  switch (p.stage) {
    case "planning":
      return p.scopeSignedOffAt && p.scopeSignedOffBy && p.scopeFileId
        ? []
        : ["scope signed off by the client (date, signer and the signed file)"];
    case "execution": {
      const m: string[] = [];
      if (!p.internalQaPassedAt) m.push("internal QA passed");
      if (!p.feedbackLoggedAt) m.push("client feedback logged");
      return m;
    }
    case "go_live": {
      const m: string[] = [];
      if (!p.clientAcceptedAt) m.push("client acceptance recorded");
      const h = handoverMissing(p.handover);
      if (h.length) m.push(`handover pack: ${h.join(", ")}`);
      return m;
    }
    case "support": {
      const open = await db.supportTicket.count({
        where: {
          projectId: p.id,
          status: { in: ["open", "in_progress", "waiting_client"] },
          OR: [{ nextActionDueAt: null }, { nextActionDueAt: { lt: new Date() } }],
        },
      });
      const m: string[] = [];
      if (!p.issuesResolvedAt) m.push("issues closed or scheduled (confirm it)");
      if (open) m.push(`${open} open ticket${open === 1 ? "" : "s"} without a scheduled next step`);
      return m;
    }
    case "renewal": {
      const m: string[] = [];
      if (!p.renewalDecision) m.push("renewal decision recorded");
      if ((await db.lessonLearned.count({ where: { projectId: p.id } })) === 0)
        m.push("at least one lesson learned (OPS-07)");
      return m;
    }
    default:
      return [];
  }
}

const NEXT_ACTION: Record<ProjectStage, string> = {
  planning: "Get the scope signed off by the client",
  execution: "Pass internal QA and log the client's feedback",
  go_live: "Record client acceptance and complete the handover pack",
  support: "Close or schedule every open issue",
  renewal: "Record the renewal decision and the lessons learned",
  closed: "",
  cancelled: "",
};

/** OPS-S3/S4: forward one stage only, with its definition of done; back one stage with a reason. */
export async function moveProjectStage(
  actor: Actor,
  id: string,
  to: ProjectStage,
  version: number,
  note?: string,
  now: Date = new Date(),
) {
  const { project } = await editable(actor, id, "project.stage");
  if (project.stage === "closed" || project.stage === "cancelled")
    throw new ValidationError(`This project is ${project.stage}.`);
  const from = DELIVERY_STAGES.indexOf(project.stage);
  const target = DELIVERY_STAGES.indexOf(to);
  if (target < 0) throw new ValidationError("Use Cancel to cancel a project.");
  if (target === from) throw new ValidationError("The project is already in that stage.");
  if (target > from + 1)
    throw new ValidationError("Move one stage at a time — each stage has its own definition of done.");
  if (target < from && !(note && note.trim().length >= 5))
    throw new ValidationError("Say why the project goes back a stage.", { note: "Required" });
  if (target > from) {
    const missing = await exitMissing(prisma, project);
    if (missing.length) throw new DefinitionOfDoneError(missing);
  }
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const res = await tx.project.updateMany({
      where: { id, version, stage: project.stage },
      data: {
        stage: to,
        ...(to === "closed"
          ? { closedAt: now, nextAction: null, nextActionDueAt: null }
          : { nextAction: NEXT_ACTION[to], nextActionDueAt: addWorkingDays(now, 5, cal) }),
        ...(to === "support" && !project.goLiveAt ? { goLiveAt: now } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    if (to === "closed") await closeTasksFor(tx, ENTITY, id, "done", now);
    await writeAudit(tx, {
      actor,
      action: "project.stage",
      entityType: ENTITY,
      entityId: id,
      before: { stage: project.stage },
      after: { stage: to },
      meta: { note },
    });
    await emitEvent(tx, {
      type: "project.stage_changed",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { from: project.stage, to, clientId: project.clientId },
    });
    if (to === "closed") await onProjectClosed(tx, id, now);
    return tx.project.findUniqueOrThrow({ where: { id } });
  });
}

/** OPS-S11: closing with lessons linked to an SOP → the SOP owner gets a "review SOP" task. */
async function onProjectClosed(tx: Tx, projectId: string, now: Date) {
  const lessons = await tx.lessonLearned.findMany({ where: { projectId, sopId: { not: null } } });
  if (!lessons.length) return;
  const cal = await loadCalendar(tx);
  for (const l of lessons) {
    const sop = await tx.sop.findUnique({ where: { id: l.sopId! } });
    if (!sop) continue;
    await createSystemTask(tx, {
      sourceKey: `sop:${sop.id}:review:lesson:${l.id}`,
      source: "projects",
      title: `Review SOP "${sop.title}" — a project lesson points to it`,
      ownerId: sop.ownerId,
      dueAt: addWorkingDays(now, 5, cal),
      notes: l.text,
      relatedEntityType: "Sop",
      relatedEntityId: sop.id,
      link: `/docs/sops?focus=${sop.id}`,
    });
  }
}

// ─── Definition-of-done records ──────────────────────────────────────────────

export async function signOffScope(
  actor: Actor,
  id: string,
  input: { signedOn: string; signer: string; file: { name: string; bytes: Buffer } | null },
  now: Date = new Date(),
) {
  const { user, project } = await editable(actor, id, "project.scope_signoff");
  if (project.stage !== "planning") throw new ValidationError("Scope sign-off belongs to the Planning stage.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.signedOn) || input.signedOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("Enter the date the client signed.", { signedOn: "Invalid" });
  if (input.signer.trim().length < 2) throw new ValidationError("Who signed for the client?", { signer: "Required" });
  if (!input.file && !project.scopeFileId) throw new ValidationError("Attach the signed scope.", { file: "Required" });
  return prisma.$transaction(async (tx) => {
    const fileId = input.file
      ? await saveUpload(tx, user, input.file, { entityType: ENTITY, entityId: id })
      : project.scopeFileId;
    const p = await tx.project.update({
      where: { id },
      data: {
        scopeSignedOffAt: new Date(`${input.signedOn}T12:00:00+05:30`),
        scopeSignedOffBy: input.signer.trim(),
        scopeFileId: fileId,
        version: { increment: 1 },
      },
    });
    await tx.milestone.updateMany({
      where: { projectId: id, stage: "planning", status: { in: OPEN_MILESTONE } },
      data: { status: "done", completedAt: now, nextAction: null, nextActionDueAt: null },
    });
    await writeAudit(tx, {
      actor,
      action: "project.scope_signoff",
      entityType: ENTITY,
      entityId: id,
      after: { signedOn: input.signedOn, signer: input.signer, fileId },
    });
    return p;
  });
}

export async function recordExecutionChecks(
  actor: Actor,
  id: string,
  input: { qaPassed?: boolean; feedbackLogged?: boolean; notes?: string },
  now: Date = new Date(),
) {
  const { project } = await editable(actor, id, "project.execution_checks");
  if (project.stage !== "execution") throw new ValidationError("QA and feedback belong to the Execution stage.");
  return prisma.$transaction(async (tx) => {
    const p = await tx.project.update({
      where: { id },
      data: {
        ...(input.qaPassed ? { internalQaPassedAt: project.internalQaPassedAt ?? now } : {}),
        ...(input.feedbackLogged ? { feedbackLoggedAt: project.feedbackLoggedAt ?? now } : {}),
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, { actor, action: "project.execution_checks", entityType: ENTITY, entityId: id, after: input });
    return p;
  });
}

/** OPS-S5: acceptance → the go-live invoice draft becomes "ready", Finance is told, a health check is scheduled at +30 days. */
export async function recordClientAcceptance(
  actor: Actor,
  id: string,
  input: { acceptedOn: string; acceptedBy: string },
  now: Date = new Date(),
) {
  const { project } = await editable(actor, id, "project.client_acceptance");
  if (project.stage !== "go_live") throw new ValidationError("Client acceptance belongs to the Go-live stage.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.acceptedOn) || input.acceptedOn > toDateKey(now, TIME_ZONE))
    throw new ValidationError("Enter the acceptance date.", { acceptedOn: "Invalid" });
  if (input.acceptedBy.trim().length < 2)
    throw new ValidationError("Who accepted for the client?", { acceptedBy: "Required" });
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const p = await tx.project.update({
      where: { id },
      data: {
        clientAcceptedAt: new Date(`${input.acceptedOn}T12:00:00+05:30`),
        clientAcceptedBy: input.acceptedBy.trim(),
        goLiveAt: project.goLiveAt ?? now,
        version: { increment: 1 },
      },
    });
    const goLive = await tx.milestone.findMany({ where: { projectId: id, stage: "go_live" } });
    for (const m of goLive) {
      await tx.milestone.update({
        where: { id: m.id },
        data: {
          status: "approved",
          approvedByClientAt: now,
          completedAt: m.completedAt ?? now,
          nextAction: null,
          nextActionDueAt: null,
        },
      });
      if (m.invoiceId) {
        const inv = await tx.invoice.updateMany({
          where: { id: m.invoiceId, status: "draft" },
          data: {
            status: "ready",
            nextAction: "Milestone accepted — approve and send the invoice",
            nextActionDueAt: addWorkingDays(now, 1, cal),
          },
        });
        if (inv.count) {
          const finance = await tx.user.findMany({
            where: { status: "active", roles: { some: { role: { key: { in: ["finance", "owner"] } } } } },
            select: { id: true },
          });
          for (const f of finance)
            await notify(tx, {
              userId: f.id,
              type: "task.assigned",
              title: "Invoice ready for approval",
              body: `${project.number}: the client accepted "${m.name}" — its invoice is ready.`,
              link: `/finance/invoices/${m.invoiceId}`,
              priority: "high",
            });
        }
      }
      await emitEvent(tx, {
        type: "milestone.accepted",
        entityType: "Milestone",
        entityId: m.id,
        actor,
        payload: { projectId: id, invoiceId: m.invoiceId },
      });
    }
    const client = await tx.client.findUniqueOrThrow({ where: { id: project.clientId } });
    // AUT-11: days after go-live, editable on the automation rule.
    const dueKey = addDaysToKey(
      input.acceptedOn,
      await ruleNumber(tx, "AUT-11", "firstAfterDays", HEALTH_CHECK_AFTER_GO_LIVE_DAYS),
    );
    const exists = await tx.healthCheck.findFirst({
      where: { clientId: project.clientId, type: "golive_plus_30", completedAt: null },
    });
    if (!exists)
      await tx.healthCheck.create({
        data: {
          clientId: project.clientId,
          type: "golive_plus_30",
          dueAt: dateOnly(dueKey),
          ownerId: client.accountManagerId,
        },
      });
    if (client.status === "onboarding")
      await tx.client.update({
        where: { id: client.id },
        data: { status: "active", onboardedAt: client.onboardedAt ?? now },
      });
    await writeAudit(tx, {
      actor,
      action: "project.client_acceptance",
      entityType: ENTITY,
      entityId: id,
      after: input,
    });
    return p;
  });
}

export async function confirmIssuesResolved(actor: Actor, id: string, now: Date = new Date()) {
  const { project } = await editable(actor, id, "project.issues_resolved");
  if (project.stage !== "support") throw new ValidationError("This confirmation belongs to the Support stage.");
  return prisma.$transaction(async (tx) => {
    const p = await tx.project.update({ where: { id }, data: { issuesResolvedAt: now, version: { increment: 1 } } });
    await writeAudit(tx, { actor, action: "project.issues_resolved", entityType: ENTITY, entityId: id });
    return p;
  });
}

export async function recordRenewalDecision(
  actor: Actor,
  id: string,
  decision: "renew" | "upsell" | "end",
  note: string,
  now: Date = new Date(),
) {
  const { project } = await editable(actor, id, "project.renewal_decision");
  if (project.stage !== "renewal") throw new ValidationError("The renewal decision belongs to the Renewal stage.");
  if (note.trim().length < 5)
    throw new ValidationError("Note the reasoning (at least 5 characters).", { note: "Required" });
  return prisma.$transaction(async (tx) => {
    const p = await tx.project.update({
      where: { id },
      data: {
        renewalDecision: `${decision}: ${note.trim()}`.slice(0, 500),
        renewalDecidedAt: now,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, {
      actor,
      action: "project.renewal_decision",
      entityType: ENTITY,
      entityId: id,
      after: { decision, note },
    });
    return p;
  });
}

export const handoverInput = z.object({
  documentationUrl: z.string().trim().url("Use a full link").optional().or(z.literal("")),
  trainingNotesUrl: z.string().trim().url("Use a full link").optional().or(z.literal("")),
  supportContacts: z.string().trim().max(1000).optional(),
  /** C-6: references to the vault — never the secret itself. */
  credentialReferences: z
    .array(
      z.object({
        system: z.string().trim().min(2).max(80),
        vaultReference: z.string().trim().min(2).max(160),
        holderUserId: z.string().optional(),
      }),
    )
    .max(30)
    .default([]),
  renewalDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
});

const SECRET_LIKE = /(password|passwd|pwd)\s*[:=]|-----BEGIN|sk_live_|AKIA[0-9A-Z]{12}/i;

/** OPS-05: the handover pack; go-live can't complete without every item. */
export async function saveHandover(actor: Actor, id: string, raw: z.input<typeof handoverInput>) {
  const { project } = await editable(actor, id, "project.handover");
  const p = handoverInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid handover pack");
  const h = p.data;
  if (
    h.credentialReferences.some((c) => SECRET_LIKE.test(c.vaultReference)) ||
    SECRET_LIKE.test(h.supportContacts ?? "")
  ) {
    throw new ValidationError(
      "That looks like a password or key. Store secrets in the vault and enter only where to find them (C-6).",
      { credentialReferences: "No secrets" },
    );
  }
  return prisma.$transaction(async (tx) => {
    const data = {
      documentationUrl: h.documentationUrl || null,
      trainingNotesUrl: h.trainingNotesUrl || null,
      supportContacts: h.supportContacts || null,
      credentialReferences: h.credentialReferences as Prisma.InputJsonValue,
      renewalDate: h.renewalDate ? dateOnly(h.renewalDate) : null,
    };
    const missing = handoverMissing({ ...data, credentialReferences: h.credentialReferences });
    const row = await tx.handoverPack.upsert({
      where: { projectId: id },
      create: { projectId: id, ...data, completedAt: missing.length ? null : new Date() },
      update: { ...data, completedAt: missing.length ? null : new Date() },
    });
    await writeAudit(tx, {
      actor,
      action: "project.handover",
      entityType: ENTITY,
      entityId: project.id,
      after: { missing, credentialCount: h.credentialReferences.length },
    });
    return { handover: row, missing };
  });
}

export async function addLesson(actor: Actor, id: string, text: string, sopId?: string) {
  const user = await viewer(actor, "project.lesson", id);
  const p = await prisma.project.findFirst({ where: { id, ...projectScope(user) } });
  if (!p) throw new NotFoundError("Project not found.");
  if (text.trim().length < 10)
    throw new ValidationError("Write the lesson in a sentence (at least 10 characters).", { text: "Required" });
  return prisma.$transaction(async (tx) => {
    const l = await tx.lessonLearned.create({
      data: { projectId: id, text: text.trim(), sopId: sopId || null, createdById: user.userId },
    });
    await writeAudit(tx, {
      actor,
      action: "project.lesson",
      entityType: ENTITY,
      entityId: id,
      after: { lessonId: l.id, sopId },
    });
    return l;
  });
}

export async function addMember(actor: Actor, id: string, userId: string, role = "member") {
  await editable(actor, id, "project.member");
  return prisma.$transaction(async (tx) => {
    const exists = await tx.projectMember.findFirst({ where: { projectId: id, userId } });
    if (exists) return exists;
    const m = await tx.projectMember.create({ data: { projectId: id, userId, role } });
    await writeAudit(tx, {
      actor,
      action: "project.member_add",
      entityType: ENTITY,
      entityId: id,
      after: { userId, role },
    });
    await notify(tx, {
      userId,
      type: "task.assigned",
      title: "Added to a project",
      body: "You were added to a project team.",
      link: `/ops/projects/${id}`,
    });
    return m;
  });
}

// ─── Milestones (OPS-04, OPS-S8) ─────────────────────────────────────────────

export const milestoneInput = z.object({
  name: z.string().trim().min(2).max(160),
  stage: z.enum(["planning", "execution", "go_live", "support", "renewal"]),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a due date"),
  billable: z.boolean().default(false),
  amount: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/)
    .optional()
    .or(z.literal("")),
  ownerId: z.string().min(1),
});

export async function addMilestone(actor: Actor, projectId: string, raw: z.input<typeof milestoneInput>) {
  await editable(actor, projectId, "milestone.create");
  const p = milestoneInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid milestone");
  if (p.data.billable && !p.data.amount)
    throw new ValidationError("A billable milestone needs its amount.", { amount: "Required" });
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const count = await tx.milestone.count({ where: { projectId } });
    const m = await tx.milestone.create({
      data: {
        projectId,
        name: p.data.name,
        stage: p.data.stage,
        dueDate: dateOnly(p.data.dueDate),
        billable: p.data.billable,
        amount: p.data.amount ? dec(p.data.amount) : null,
        ownerId: p.data.ownerId,
        nextAction: `Deliver: ${p.data.name}`,
        nextActionDueAt: endOfDay(p.data.dueDate, cal),
        sortOrder: count,
      },
    });
    await writeAudit(tx, { actor, action: "milestone.create", entityType: "Milestone", entityId: m.id, after: m });
    return m;
  });
}

export async function completeMilestone(actor: Actor, milestoneId: string, now: Date = new Date()) {
  const user = await viewer(actor, "milestone.complete", milestoneId);
  const m = await prisma.milestone.findUnique({ where: { id: milestoneId }, include: { project: true } });
  if (!m) throw new NotFoundError("Milestone not found.");
  if (user.access.projects !== "full" && m.ownerId !== user.userId && m.project.pmId !== user.userId)
    throw new ForbiddenError("Only the milestone owner or the PM can complete it.");
  if (!OPEN_MILESTONE.includes(m.status)) throw new ValidationError("This milestone is already done.");
  return prisma.$transaction(async (tx) => {
    const done = await tx.milestone.update({
      where: { id: milestoneId },
      data: { status: "done", completedAt: now, nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
    });
    await closeTasksFor(tx, "Milestone", milestoneId, "done", now);
    await writeAudit(tx, { actor, action: "milestone.complete", entityType: "Milestone", entityId: milestoneId });
    return done;
  });
}

export async function rescheduleMilestone(actor: Actor, milestoneId: string, dueDate: string, reason: string) {
  const m = await prisma.milestone.findUnique({ where: { id: milestoneId } });
  if (!m) throw new NotFoundError("Milestone not found.");
  await editable(actor, m.projectId, "milestone.reschedule");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new ValidationError("Pick the new date.", { dueDate: "Invalid" });
  if (reason.trim().length < 5)
    throw new ValidationError("Say why it moves (the client sees the status update).", { reason: "Required" });
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const u = await tx.milestone.update({
      where: { id: milestoneId },
      data: {
        dueDate: dateOnly(dueDate),
        nextActionDueAt: endOfDay(dueDate, cal),
        remindedAt: null,
        escalatedAt: null,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, {
      actor,
      action: "milestone.reschedule",
      entityType: "Milestone",
      entityId: milestoneId,
      before: { dueDate: keyOf(m.dueDate) },
      after: { dueDate },
      meta: { reason },
    });
    return u;
  });
}

/** OPS-S8: overdue milestone → reminder to the PM; +3 working days → escalate to the Owner. */
export async function runMilestoneJobs(now: Date = new Date()): Promise<{ reminded: number; escalated: number }> {
  const cal = await loadCalendar();
  const today = toDateKey(now, TIME_ZONE);
  // AUT-8: editable on the automation rule.
  const escalateAfter = await ruleNumber(prisma, "AUT-8", "escalateAfterWorkingDays", MILESTONE_ESCALATE_WORKING_DAYS);
  const late = await prisma.milestone.findMany({
    where: {
      status: { in: OPEN_MILESTONE },
      dueDate: { lt: dateOnly(today) },
      project: { stage: { notIn: ["closed", "cancelled"] }, deletedAt: null },
    },
    include: { project: true },
  });
  let reminded = 0;
  let escalated = 0;
  for (const m of late) {
    const dueEnd = endOfDay(keyOf(m.dueDate), cal);
    const lateBy = workingDaysBetween(dueEnd, now, cal);
    await prisma.$transaction(async (tx) => {
      if (!m.remindedAt) {
        await createSystemTask(tx, {
          sourceKey: `milestone:${m.id}:late:${keyOf(m.dueDate)}`,
          source: "projects",
          title: `Late milestone ${m.project.number}: ${m.name} — deliver or reschedule with a status update`,
          ownerId: m.project.pmId,
          dueAt: addWorkingDays(now, 0.5, cal),
          priority: "high",
          relatedEntityType: "Milestone",
          relatedEntityId: m.id,
          link: `/ops/projects/${m.projectId}`,
        });
        await tx.milestone.update({ where: { id: m.id }, data: { remindedAt: now } });
        reminded++;
      }
      if (lateBy >= escalateAfter && !m.escalatedAt) {
        const owners = await tx.user.findMany({
          where: { status: "active", roles: { some: { role: { key: "owner" } } } },
          select: { id: true },
        });
        for (const o of owners)
          await notify(tx, {
            userId: o.id,
            type: "task.escalated",
            title: "Milestone late 3+ working days",
            body: `${m.project.number} ${m.project.name}: "${m.name}" was due ${keyOf(m.dueDate)}.`,
            link: `/ops/projects/${m.projectId}`,
            priority: "high",
          });
        await tx.milestone.update({ where: { id: m.id }, data: { escalatedAt: now } });
        await writeAudit(tx, {
          actor: null,
          action: "milestone.escalated",
          entityType: "Milestone",
          entityId: m.id,
          meta: { lateBy },
        });
        escalated++;
      }
    });
  }
  return { reminded, escalated };
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export async function listProjects(actor: Actor, filter: { view?: "active" | "closed" | "all"; q?: string } = {}) {
  const user = await viewer(actor, "project.list");
  const view = filter.view ?? "active";
  const q = filter.q?.trim();
  return prisma.project.findMany({
    where: {
      ...projectScope(user),
      ...(view === "active"
        ? { stage: { notIn: ["closed", "cancelled"] } }
        : view === "closed"
          ? { stage: { in: ["closed", "cancelled"] } }
          : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { number: { contains: q, mode: "insensitive" } },
              { client: { company: { name: { contains: q, mode: "insensitive" } } } },
            ],
          }
        : {}),
    },
    include: {
      client: { include: { company: { select: { name: true } } } },
      pm: { select: { name: true } },
      milestones: { where: { status: { in: OPEN_MILESTONE } }, orderBy: { dueDate: "asc" }, take: 1 },
    },
    orderBy: [{ stage: "asc" }, { targetDate: "asc" }],
    take: 300,
  });
}

export async function getProject(actor: Actor, id: string) {
  const user = await viewer(actor, "project.view", id);
  const p = await prisma.project.findFirst({
    where: { id, ...projectScope(user) },
    include: {
      client: { include: { company: true } },
      pm: { select: { id: true, name: true } },
      members: { include: { user: { select: { id: true, name: true } } } },
      milestones: {
        orderBy: [{ dueDate: "asc" }, { sortOrder: "asc" }],
        include: { owner: { select: { name: true } } },
      },
      handover: true,
      lessons: { orderBy: { createdAt: "desc" } },
      tickets: { orderBy: { createdAt: "desc" }, take: 20 },
      template: { select: { name: true } },
      deal: { select: { id: true, number: true, opportunityId: true } },
    },
  });
  if (!p) throw new NotFoundError("Project not found.");
  const [missing, tasks, invoices] = await Promise.all([
    exitMissing(prisma, p),
    prisma.task.findMany({
      where: {
        relatedEntityType: ENTITY,
        relatedEntityId: id,
        status: { in: ["open", "in_progress"] },
        deletedAt: null,
      },
      orderBy: { dueAt: "asc" },
      include: { owner: { select: { name: true } } },
    }),
    hasArea(user, "finance", "full")
      ? prisma.invoice.findMany({
          where: { projectId: id },
          select: { id: true, number: true, status: true, total: true, currency: true, scheduleLabel: true },
        })
      : Promise.resolve([]),
  ]);
  const canEdit = user.access.projects === "full" || p.pmId === user.userId;
  return { project: p, missing, tasks, invoices, canEdit, handoverMissing: handoverMissing(p.handover) };
}

/** OPS-10: open tasks per person per week (next 4 weeks + overdue). */
export async function workload(actor: Actor, now: Date = new Date()) {
  const user = await viewer(actor, "project.workload");
  if (user.access.projects !== "full")
    throw new ForbiddenError("The team workload view is for Operations and the Owner.");
  const weeks = [periodContaining("week", now)];
  for (let i = 1; i < 4; i++) weeks.push(shiftPeriod(weeks[i - 1], 1));
  const tasks = await prisma.task.findMany({
    where: {
      deletedAt: null,
      status: { in: ["open", "in_progress"] },
      ownerId: { not: null },
      dueAt: { lt: weeks[3].to },
      isPrivate: false,
    },
    select: { ownerId: true, dueAt: true },
  });
  const users = await prisma.user.findMany({
    where: { status: "active" },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  return {
    weeks: weeks.map((w) => ({ key: w.key, label: w.fromKey })),
    rows: users
      .map((u) => {
        const mine = tasks.filter((t) => t.ownerId === u.id);
        return {
          id: u.id,
          name: u.name,
          overdue: mine.filter((t) => t.dueAt! < now).length,
          perWeek: weeks.map(
            (w) => mine.filter((t) => t.dueAt! >= w.from && t.dueAt! < w.to && t.dueAt! >= now).length,
          ),
        };
      })
      .filter((r) => r.overdue + r.perWeek.reduce((a, b) => a + b, 0) > 0),
  };
}

export async function projectFormOptions(actor: Actor) {
  await viewer(actor, "project.options");
  const [clients, templates, users, sops] = await Promise.all([
    prisma.client.findMany({ include: { company: { select: { name: true } } }, orderBy: { company: { name: "asc" } } }),
    prisma.projectTemplate.findMany({ where: { active: true }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    prisma.user.findMany({ where: { status: "active" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.sop.findMany({ select: { id: true, title: true }, orderBy: { title: "asc" } }),
  ]);
  return { clients: clients.map((c) => ({ id: c.id, name: c.company.name })), templates, users, sops };
}
