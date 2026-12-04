/**
 * Leads → opportunities → deals (Ch.03).
 *
 *  • CRM-10 capture (manual / website webhook / WhatsApp) with auto-assignment; P-3: one transaction creates
 *    or links company + contact + opportunity (NEW_LEAD) + the first-contact task.
 *  • CRM-S1/S2 speed standard: first contact within 1 working day; reminder at the deadline, +4 working hours escalate.
 *  • CRM-EXIT stage moves (server-side; skipping only when skipped criteria are met; backward logged).
 *  • CRM-03 activities carry the next action forward to the opportunity (P-2).
 *  • CRM-S7 Won needs contract + terms + value + lines; CRM-S8 Lost needs a reason; CRM-S9 reopen links the old one.
 *  • CRM-S11 a lead from an existing client links to it, type Upsell. CRM-S13 foreign currency with LKR equivalent.
 *  • E-73 a salesperson sees and changes only their own work (src/server/policies/crm-scope.ts).
 */
import type { ActivityType, Opportunity, OpportunityStage, OpportunityType, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Db, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import { systemActor, type Actor, type UserActor } from "@/server/policies/actor";
import {
  activityScope,
  assertAssignable,
  companyScope,
  contactScope,
  leadScope,
  opportunityScope,
  ownWorkOnly,
} from "@/server/policies/crm-scope";
import { loadCalendar } from "@/server/services/calendar";
import { assertOwnDuplicates, findDuplicates, type DuplicateHit } from "@/server/services/crm/companies";
import { saveUpload } from "@/server/services/files";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import {
  BOARD_STAGES,
  DEFAULT_PROBABILITY,
  OPEN_STAGES,
  STAGE_LABELS,
  boardStage,
  checkStageMove,
  isTwoWay,
  normalizeCompanyName,
  normalizeEmail,
  normalizePhone,
  type MissingItem,
  type StageFacts,
} from "@/lib/crm";
import { dec, isCurrencyCode, toBase } from "@/lib/money";
import { addBusinessMinutes, addWorkingDays, toDateKey } from "@/lib/workdays";

/** CRM-EXIT: a blocked move carries the list of missing items for the modal. */
export class StageBlockedError extends ValidationError {
  constructor(readonly missing: MissingItem[]) {
    super(
      `Not yet: ${missing.map((m) => m.message).join(" ")}`,
      Object.fromEntries(missing.map((m) => [m.key, m.message])),
    );
  }
}

const ENTITY = "Opportunity";

function canEditCrm(actor: Actor): actor is UserActor {
  return actor.kind === "user" && actor.access.crm === "full";
}

async function requireCrmEdit(actor: Actor, ctx: { action: string; entityId?: string }) {
  const user = await requireHuman(actor, { ...ctx, entityType: ENTITY });
  await requireArea(actor, "crm", "full", { ...ctx, entityType: ENTITY });
  return user;
}

// ─── Assignment (CRM-10) ─────────────────────────────────────────────────────

/** Round-robin: the active Sales user with the fewest leads in the last 30 days (by-source rules first). */
/** CRM-10 owner for a new lead: by source if mapped, else the least-loaded Sales user. Read-only — runs before the lead's transaction. */
export async function assignOwner(db: Db, sourceKey: string | null, now: Date): Promise<string> {
  const rules = await getSetting(prisma, "crm.assignment");
  if (rules.mode === "by_source" && sourceKey && rules.bySource[sourceKey]) {
    const u = await db.user.findFirst({
      where: { id: rules.bySource[sourceKey], status: "active" },
      select: { id: true },
    });
    if (u) return u.id;
  }
  const sales = await db.user.findMany({
    where: { status: "active", roles: { some: { role: { key: "sales" } } } },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  if (sales.length) {
    const counts = await db.lead.groupBy({
      by: ["ownerId"],
      where: { ownerId: { in: sales.map((s) => s.id) }, createdAt: { gte: new Date(now.getTime() - 30 * 86400_000) } },
      _count: { _all: true },
    });
    const load = new Map(counts.map((c) => [c.ownerId, c._count._all]));
    return [...sales].sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0))[0].id;
  }
  const owner = await db.user.findFirst({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    orderBy: { createdAt: "asc" },
  });
  if (!owner) throw new ValidationError("No active Sales user or Owner to assign the lead to.");
  return owner.id;
}

// ─── Leads ───────────────────────────────────────────────────────────────────

const unique = <T>(xs: T[]): T[] => [...new Set(xs)];

/** Every ticked business unit must exist and be active (P-6). */
async function assertUnits(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const n = await prisma.businessUnit.count({ where: { id: { in: ids }, active: true } });
  if (n !== new Set(ids).size)
    throw new ValidationError("Choose business units from the list.", { businessUnitId: "Unknown unit" });
}

export const leadInput = z
  .object({
    companyName: z.string().trim().min(2, "Company name").max(200),
    contactName: z.string().trim().min(2, "Contact person").max(160),
    position: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(40).optional(),
    email: z.string().trim().max(200).optional(),
    industry: z.string().trim().max(120).optional(),
    /** Primary source (auto-assignment, reports). */
    sourceKey: z.string().trim().max(60).optional(),
    /** Further sources ticked — stored and shown, not counted (E-54). */
    extraSourceKeys: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    /** v1.1 16B: who referred them. */
    referredBy: z.string().trim().max(200).optional(),
    requirement: z.string().trim().max(5000).optional(),
    ownerId: z.string().optional(),
    /** Primary business unit (revenue by unit). */
    businessUnitId: z.string().optional(),
    /** Further business units ticked — shown and matched by unit filters (E-54). */
    extraUnitIds: z.array(z.string().min(1)).max(20).optional(),
    /** Link to an existing record instead of creating one (CRM-S10). */
    linkCompanyId: z.string().optional(),
    linkContactId: z.string().optional(),
    /** E-95: taken while speaking with them (walk-in, their call, a meeting) — first contact is already made. */
    directContact: z.boolean().optional(),
  })
  .refine((v) => !!(v.phone?.trim() || v.email?.trim()), {
    message: "Give a phone number or an email (one is required).",
    path: ["phone"],
  });
export type LeadInput = z.input<typeof leadInput>;

export type CreateLeadResult =
  | { status: "created"; leadId: string; opportunityId: string; ownerId: string; linked: boolean }
  | { status: "duplicate"; duplicates: DuplicateHit[] };

/**
 * Create a lead. Manual entry stops at a possible duplicate and offers the
 * link (CRM-S10); webhooks link automatically to the matched contact.
 */
export async function createLead(
  actor: Actor,
  raw: LeadInput,
  opts: {
    channel?: "manual" | "webhook" | "whatsapp" | "csv";
    rawPayload?: unknown;
    now?: Date;
    importBatchId?: string;
  } = {},
): Promise<CreateLeadResult> {
  const channel = opts.channel ?? "manual";
  const now = opts.now ?? new Date();
  if (actor.kind === "user") await requireArea(actor, "crm", "full", { action: "lead.create", entityType: "Lead" });
  const p = leadInput.safeParse(raw);
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
    throw new ValidationError(p.error.issues[0]?.message ?? "Invalid lead", fieldErrors);
  }
  const input = p.data;
  if (channel === "manual" && (!input.position || !input.industry || !input.sourceKey)) {
    throw new ValidationError("Position, industry and source are required (CRM-01).", {
      ...(input.position ? {} : { position: "Required" }),
      ...(input.industry ? {} : { industry: "Required" }),
      ...(input.sourceKey ? {} : { sourceKey: "Required" }),
    });
  }
  const email = input.email ? normalizeEmail(input.email) : null;
  if (input.email && !email) throw new ValidationError("Check the email address.", { email: "Invalid" });
  const phone = normalizePhone(input.phone);

  let linkCompanyId = input.linkCompanyId ?? null;
  let linkContactId = input.linkContactId ?? null;
  // E-73: a salesperson links only to their own records, and the lead they add is theirs.
  if (
    linkContactId &&
    !(await prisma.contact.findFirst({ where: { id: linkContactId, AND: contactScope(actor) }, select: { id: true } }))
  )
    throw new NotFoundError("Contact not found.");
  if (
    linkCompanyId &&
    !(await prisma.company.findFirst({ where: { id: linkCompanyId, AND: companyScope(actor) }, select: { id: true } }))
  )
    throw new NotFoundError("Company not found.");
  if (input.ownerId) assertAssignable(actor, input.ownerId);
  if (!linkCompanyId && !linkContactId) {
    const dups = await findDuplicates(prisma, { companyName: input.companyName, email, phone });
    if (dups.length) {
      if (channel === "manual") await assertOwnDuplicates(actor, dups);
      if (channel === "manual") return { status: "duplicate", duplicates: dups };
      const contactHit = dups.find((d) => d.contactId);
      linkCompanyId = (contactHit ?? dups[0]).companyId;
      linkContactId = contactHit?.contactId ?? null;
    }
  }

  // E-54: several sources / units may be ticked; the first is the primary one.
  const extraKeys = unique(input.extraSourceKeys ?? []).filter((k) => k !== input.sourceKey);
  const unitIds = unique([input.businessUnitId, ...(input.extraUnitIds ?? [])].filter((x): x is string => !!x));
  // The owner is resolved with the other lookups, outside the transaction (each statement inside one is a round trip).
  const resolveOwner = async () => {
    if (!input.ownerId) return ownWorkOnly(actor) ? actor.userId : assignOwner(prisma, input.sourceKey ?? null, now);
    const u = await prisma.user.findUnique({ where: { id: input.ownerId }, select: { status: true } });
    if (u?.status !== "active")
      throw new ValidationError("The owner must be an active user.", { ownerId: "Not active" });
    return input.ownerId;
  };
  const [cal, rules, source, extraSources, , ownerId] = await Promise.all([
    loadCalendar(),
    getSetting(prisma, "crm.rules"),
    input.sourceKey ? prisma.leadSource.findUnique({ where: { key: input.sourceKey } }) : null,
    extraKeys.length
      ? prisma.leadSource.findMany({ where: { key: { in: extraKeys }, active: true }, select: { id: true, key: true } })
      : [],
    assertUnits(unitIds),
    resolveOwner(),
  ]);
  if (extraSources.length !== extraKeys.length)
    throw new ValidationError("Choose sources from the list.", { sourceKey: "Unknown source" });
  const extraSourceIds = extraKeys.map((k) => extraSources.find((x) => x.key === k)!.id);

  const result = await prisma.$transaction(async (tx) => {
    let companyId = linkCompanyId;
    if (linkContactId) {
      const c = await tx.contact.findUnique({ where: { id: linkContactId } });
      if (!c) throw new NotFoundError("Contact not found.");
      companyId = c.companyId;
    }
    const company = companyId
      ? await tx.company.findUniqueOrThrow({ where: { id: companyId } })
      : await tx.company.create({
          data: {
            name: input.companyName,
            normalizedName: normalizeCompanyName(input.companyName),
            industry: input.industry || null,
            phone,
            email,
            sourceId: source?.id ?? null,
            createdById: actor.kind === "user" ? actor.userId : null,
          },
        });
    const contact = linkContactId
      ? await tx.contact.findUniqueOrThrow({ where: { id: linkContactId } })
      : await tx.contact.create({
          data: {
            companyId: company.id,
            name: input.contactName,
            position: input.position || null,
            phone,
            email,
            whatsapp: channel === "whatsapp" ? phone : null,
          },
        });

    const firstContactDueAt = addWorkingDays(now, rules.leadFirstContactWorkingDays, cal);
    // CRM-S11: a lead from an existing client is an upsell.
    const type: OpportunityType = company.isClient ? "upsell" : "new_business";
    const linked = !!(linkCompanyId || linkContactId);
    const capturedBy = actor.kind === "user" ? actor.userId : null;
    // E-95: only a person can say they spoke with them; webhooks and imports keep the first-contact clock.
    const direct = !!input.directContact && !!capturedBy;
    const opp = await tx.opportunity.create({
      data: {
        number: await allocateNumber(tx, "OPP", now),
        companyId: company.id,
        primaryContactId: contact.id,
        title: `${company.name}${input.requirement ? ` — ${input.requirement.slice(0, 60)}` : ""}`.slice(0, 200),
        requirement: input.requirement || null,
        stage: "NEW_LEAD",
        probability: DEFAULT_PROBABILITY.NEW_LEAD,
        type,
        ownerId,
        nextAction: (direct
          ? `Qualify ${contact.name}: need, budget, decision-maker, timeline`
          : `First contact: ${contact.name}`
        ).slice(0, 200),
        nextActionDueAt: firstContactDueAt,
        sourceId: source?.id ?? null,
        businessUnitId: unitIds[0] ?? null,
        extraUnitIds: unitIds.slice(1),
        createdById: actor.kind === "user" ? actor.userId : null,
        stageChanges: {
          create: {
            toStage: "NEW_LEAD",
            actorId: actor.kind === "user" ? actor.userId : null,
            note: `Lead (${channel})${direct ? " · direct contact" : ""}`,
          },
        },
      },
    });
    const lead = await tx.lead.create({
      data: {
        extraSourceIds,
        number: await allocateNumber(tx, "LEAD", now),
        companyName: input.companyName,
        contactName: input.contactName,
        position: input.position || null,
        phone,
        email,
        industry: input.industry || null,
        sourceId: source?.id ?? null,
        referredBy: input.referredBy || null,
        channel,
        ownerId,
        status: linked ? "duplicate" : "converted",
        companyId: company.id,
        contactId: contact.id,
        opportunityId: opp.id,
        duplicateOfId: linked ? contact.id : null,
        firstContactDueAt,
        firstContactedAt: direct ? now : null,
        rawPayload: (opts.rawPayload ?? undefined) as Prisma.InputJsonValue | undefined,
        importBatchId: opts.importBatchId ?? null,
        createdById: actor.kind === "user" ? actor.userId : null,
        createdAt: now,
      },
    });
    if (direct && capturedBy) {
      // E-95: the conversation the lead was taken in is the two-way contact (CRM-07 met, CRM-EXIT Contacted met),
      // recorded here so nobody has to log it again — and there is no first-contact task to chase.
      const activity = await tx.activity.create({
        data: {
          type: "note",
          subject: "Direct contact — spoke with them when the lead was taken",
          occurredAt: now,
          twoWay: true,
          opportunityId: opp.id,
          companyId: company.id,
          contactId: contact.id,
          ownerId: capturedBy,
          createdById: capturedBy,
        },
      });
      await writeAudit(tx, {
        actor,
        action: "activity.create",
        entityType: "Activity",
        entityId: activity.id,
        after: activity,
      });
    } else {
      await createSystemTask(tx, {
        sourceKey: `lead:${lead.id}:first-contact`,
        source: "crm",
        title: `First contact: ${contact.name} (${company.name})`,
        notes: `Speed standard: respond within ${rules.leadFirstContactWorkingDays} working day. Log the conversation as an activity.`,
        ownerId,
        dueAt: firstContactDueAt,
        priority: "high",
        relatedEntityType: ENTITY,
        relatedEntityId: opp.id,
        link: `/crm/opportunities/${opp.id}`,
      });
    }
    await writeAudit(tx, {
      actor,
      action: "lead.create",
      entityType: "Lead",
      entityId: lead.id,
      after: { ...lead, rawPayload: undefined },
    });
    await emitEvent(tx, {
      type: "lead.created",
      entityType: "Lead",
      entityId: lead.id,
      actor,
      payload: { opportunityId: opp.id, ownerId, channel },
    });
    return { leadId: lead.id, opportunityId: opp.id, ownerId, linked };
  });
  return { status: "created", ...result };
}

/** The newest leads this person may see (E-73: a salesperson's own). */
export async function listLeads(actor: Actor) {
  await requireArea(actor, "crm", "limited", { action: "lead.list", entityType: "Lead" });
  return prisma.lead.findMany({
    where: leadScope(actor),
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { owner: { select: { name: true } } },
  });
}

/** CRM-S2 job: reminder at the deadline; +4 working hours → escalate to the Owners. */
export async function runLeadSpeedChecks(now: Date = new Date()): Promise<{ reminded: number; escalated: number }> {
  const [cal, rules] = await Promise.all([loadCalendar(), getSetting(prisma, "crm.rules")]);
  const late = await prisma.lead.findMany({
    where: { firstContactedAt: null, firstContactDueAt: { lte: now }, escalatedAt: null, opportunityId: { not: null } },
    include: { owner: { select: { name: true } } },
  });
  let reminded = 0;
  let escalated = 0;
  for (const lead of late) {
    const opp = lead.opportunityId ? await prisma.opportunity.findUnique({ where: { id: lead.opportunityId } }) : null;
    if (!opp || !OPEN_STAGES.includes(opp.stage)) continue;
    const escalateAt = addBusinessMinutes(lead.firstContactDueAt, rules.leadEscalateAfterWorkingHours * 60, cal);
    await prisma.$transaction(async (tx) => {
      const reminderKey = `lead:${lead.id}:first-contact-reminder`;
      const already = await tx.reminder.findUnique({ where: { sourceKey: reminderKey } });
      if (!already) {
        await tx.reminder.create({
          data: {
            userId: lead.ownerId,
            title: `Overdue: first contact with ${lead.contactName} (${lead.companyName})`,
            remindAt: now,
            sentAt: now,
            sourceKey: reminderKey,
            link: `/crm/opportunities/${lead.opportunityId}`,
          },
        });
        await notify(
          tx,
          {
            userId: lead.ownerId,
            type: "task.assigned",
            title: "First contact overdue",
            body: `${lead.contactName} (${lead.companyName}) has not been contacted yet.`,
            link: `/crm/opportunities/${lead.opportunityId}`,
            priority: "high",
          },
          now,
        );
        reminded++;
      }
      if (now >= escalateAt) {
        await tx.lead.update({ where: { id: lead.id }, data: { escalatedAt: now } });
        const owners = await tx.user.findMany({
          where: { status: "active", roles: { some: { role: { key: "owner" } } } },
          select: { id: true },
        });
        for (const o of owners) {
          await notify(
            tx,
            {
              userId: o.id,
              type: "task.escalated",
              title: "Lead not contacted in time",
              body: `${lead.companyName}: ${lead.owner.name} has not made first contact (speed standard: 1 working day).`,
              link: `/crm/opportunities/${lead.opportunityId}`,
              priority: "high",
            },
            now,
          );
        }
        await writeAudit(tx, {
          actor: systemActor("crm.speed"),
          action: "lead.escalate",
          entityType: "Lead",
          entityId: lead.id,
        });
        escalated++;
      }
    });
  }
  return { reminded, escalated };
}

// ─── Activities (CRM-03) ─────────────────────────────────────────────────────

export const ACTIVITY_TYPES = [
  "call",
  "meeting",
  "visit",
  "email",
  "whatsapp",
  "note",
] as const satisfies readonly ActivityType[];

export const activityInput = z.object({
  type: z.enum(ACTIVITY_TYPES),
  subject: z.string().trim().min(2, "What was it about?").max(200),
  occurredAt: z.coerce.date(),
  twoWay: z.boolean().default(false),
  outcome: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(10_000).optional(),
  nextAction: z.string().trim().max(200).optional(),
  nextFollowUpAt: z.coerce.date().optional(),
  opportunityId: z.string().optional(),
  companyId: z.string().min(1),
  contactId: z.string().optional(),
  durationMinutes: z.number().int().min(0).max(1440).optional(),
});
export type ActivityInput = z.input<typeof activityInput>;

export async function logActivity(actor: Actor, raw: ActivityInput, now: Date = new Date()) {
  const user = await requireCrmEdit(actor, { action: "activity.create" });
  const p = activityInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid activity");
  const input = p.data;
  const opp = input.opportunityId
    ? await prisma.opportunity.findFirst({
        where: { id: input.opportunityId, deletedAt: null, AND: opportunityScope(actor) },
      })
    : null;
  if (input.opportunityId && !opp) throw new NotFoundError("Project not found.");
  if (
    !opp &&
    ownWorkOnly(actor) &&
    !(await prisma.company.findFirst({
      where: { id: input.companyId, deletedAt: null, AND: companyScope(actor) },
      select: { id: true },
    }))
  )
    throw new NotFoundError("Company not found.");
  if (opp && opp.companyId !== input.companyId) throw new ValidationError("That project belongs to another company.");
  const openOpp = opp && OPEN_STAGES.includes(opp.stage);
  // CRM-03 / P-2: an activity on an open opportunity always sets the next action and follow-up date.
  if (openOpp && (!input.nextAction || !input.nextFollowUpAt)) {
    throw new ValidationError("Set the next action and the next follow-up date (CRM-03).", {
      ...(input.nextAction ? {} : { nextAction: "Required" }),
      ...(input.nextFollowUpAt ? {} : { nextFollowUpAt: "Required" }),
    });
  }
  const twoWay = isTwoWay(input.outcome, input.twoWay);
  return prisma.$transaction(async (tx) => {
    const activity = await tx.activity.create({
      data: {
        ...input,
        twoWay,
        ownerId: user.userId,
        createdById: user.userId,
        outcome: input.outcome || null,
        notes: input.notes || null,
        nextAction: input.nextAction || null,
      },
    });
    if (opp && openOpp) {
      await tx.opportunity.update({
        where: { id: opp.id },
        data: {
          nextAction: input.nextAction!.slice(0, 200),
          nextActionDueAt: input.nextFollowUpAt!,
          version: { increment: 1 },
        },
      });
    }
    if (opp && twoWay) {
      // Speed standard met: first two-way conversation logged.
      const lead = await tx.lead.findUnique({ where: { opportunityId: opp.id } });
      if (lead && !lead.firstContactedAt) {
        await tx.lead.update({
          where: { id: lead.id },
          data: { firstContactedAt: input.occurredAt <= now ? input.occurredAt : now },
        });
        await tx.task.updateMany({
          where: { sourceKey: `lead:${lead.id}:first-contact`, status: { in: ["open", "in_progress"] } },
          data: { status: "done", completedAt: now },
        });
      }
    }
    if (opp && input.type !== "note") {
      // A follow-up on a sent proposal counts as the follow-up (CRM-S5).
      await tx.task.updateMany({
        where: {
          relatedEntityType: "Proposal",
          source: "crm",
          status: { in: ["open", "in_progress"] },
          sourceKey: { contains: ":follow-up" },
          relatedEntityId: {
            in: (
              await tx.proposal.findMany({
                where: { opportunityId: opp.id, status: { in: ["sent", "viewed"] } },
                select: { id: true },
              })
            ).map((x) => x.id),
          },
        },
        data: { status: "done", completedAt: now },
      });
    }
    await writeAudit(tx, {
      actor,
      action: "activity.create",
      entityType: "Activity",
      entityId: activity.id,
      after: activity,
    });
    return activity;
  });
}

export async function listActivities(actor: Actor, filter: { mine?: boolean; type?: ActivityType; q?: string } = {}) {
  const user = await requireHuman(actor, { action: "activity.list", entityType: "Activity" });
  await requireArea(actor, "crm", "limited", { action: "activity.list", entityType: "Activity" });
  const q = filter.q?.trim();
  return prisma.activity.findMany({
    where: {
      ...(filter.mine ? { ownerId: user.userId } : {}),
      ...(filter.type ? { type: filter.type } : {}),
      ...(q
        ? {
            OR: [
              { subject: { contains: q, mode: "insensitive" } },
              { company: { name: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
      // Limited CRM (Admin/Ops, Finance): activities on won deals only (11.2).
      ...(user.access.crm === "full" ? {} : { opportunity: { stage: "WON" } }),
      AND: activityScope(user),
    },
    include: {
      company: { select: { id: true, name: true } },
      owner: { select: { name: true } },
      opportunity: { select: { id: true, title: true } },
    },
    orderBy: { occurredAt: "desc" },
    take: 300,
  });
}

// ─── Opportunities ───────────────────────────────────────────────────────────

/** Facts for the exit criteria, read from the database. */
export async function stageFacts(db: Tx | typeof prisma, opp: Opportunity): Promise<StageFacts> {
  const [twoWay, meeting, sentProposal] = await Promise.all([
    db.activity.count({ where: { opportunityId: opp.id, twoWay: true } }),
    db.activity.count({ where: { opportunityId: opp.id, type: { in: ["meeting", "visit"] } } }),
    db.proposal.count({ where: { opportunityId: opp.id, status: { in: ["sent", "viewed", "accepted"] } } }),
  ]);
  return {
    hasTwoWayActivity: twoWay > 0,
    needKnown: opp.needKnown,
    needText: opp.needText,
    budgetKnown: opp.budgetKnown,
    budgetText: opp.budgetText,
    decisionMakerKnown: opp.decisionMakerKnown,
    decisionMakerText: opp.decisionMakerText,
    timelineKnown: opp.timelineKnown,
    timelineText: opp.timelineText,
    hasMeeting: meeting > 0,
    requirement: opp.requirement,
    potentialValue: opp.potentialValue?.toString() ?? null,
    expectedCloseDate: opp.expectedCloseDate?.toISOString().slice(0, 10) ?? null,
    hasSentProposal: sentProposal > 0,
  };
}

export const opportunityUpdate = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  requirement: z.string().trim().max(10_000).optional(),
  potentialValue: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/)
    .optional()
    .or(z.literal("")),
  currency: z.string().optional(),
  fxRate: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .optional()
    .or(z.literal("")),
  expectedCloseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  type: z.enum(["new_business", "upsell", "renewal"]).optional(),
  ownerId: z.string().optional(),
  nextAction: z.string().trim().min(3).max(200).optional(),
  nextActionDueAt: z.coerce.date().optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  businessUnitId: z.string().optional(),
  /** Further business units (E-54); sent together with businessUnitId by the edit form. */
  extraUnitIds: z.array(z.string().min(1)).max(20).optional(),
  primaryContactId: z.string().optional(),
  needKnown: z.boolean().optional(),
  needText: z.string().trim().max(1000).optional(),
  budgetKnown: z.boolean().optional(),
  budgetText: z.string().trim().max(1000).optional(),
  decisionMakerKnown: z.boolean().optional(),
  decisionMakerText: z.string().trim().max(1000).optional(),
  timelineKnown: z.boolean().optional(),
  timelineText: z.string().trim().max(1000).optional(),
  version: z.number().int().min(1),
});

export async function updateOpportunity(actor: Actor, id: string, raw: z.input<typeof opportunityUpdate>) {
  const user = await requireCrmEdit(actor, { action: "opportunity.update", entityId: id });
  const p = opportunityUpdate.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid project");
  const { version, ...c } = p.data;
  const before = await prisma.opportunity.findFirst({ where: { id, deletedAt: null, AND: opportunityScope(user) } });
  if (!before) throw new NotFoundError("Project not found.");
  if (!OPEN_STAGES.includes(before.stage)) throw new ValidationError("This project is closed.");
  const currency = c.currency ?? before.currency;
  if (!isCurrencyCode(currency)) throw new ValidationError("Use a 3-letter currency code.");
  // A currency change needs a new rate; the stored one only carries over while the currency stays the same.
  const fxRate =
    currency === BASE_CURRENCY ? "1" : c.fxRate || (before.currency === currency ? before.fxRate.toString() : "");
  if (currency !== BASE_CURRENCY && (!fxRate || Number(fxRate) <= 0))
    throw new ValidationError("A foreign currency needs today's exchange rate (CRM-S13).", { fxRate: "Required" });
  if (c.ownerId && c.ownerId !== before.ownerId) {
    assertAssignable(user, c.ownerId);
    const u = await prisma.user.findUnique({ where: { id: c.ownerId }, select: { status: true } });
    if (u?.status !== "active") throw new ValidationError("The owner must be an active user.");
  }
  const primaryUnit = c.businessUnitId === undefined ? before.businessUnitId : c.businessUnitId || null;
  const extraUnits = c.extraUnitIds === undefined ? undefined : unique(c.extraUnitIds).filter((x) => x !== primaryUnit);
  if (c.businessUnitId || extraUnits?.length)
    await assertUnits([...(c.businessUnitId ? [c.businessUnitId] : []), ...(extraUnits ?? [])]);
  return prisma.$transaction(async (tx) => {
    const res = await tx.opportunity.updateMany({
      where: { id, version },
      data: {
        ...c,
        potentialValue: c.potentialValue === undefined ? undefined : c.potentialValue ? dec(c.potentialValue) : null,
        expectedCloseDate:
          c.expectedCloseDate === undefined
            ? undefined
            : c.expectedCloseDate
              ? new Date(`${c.expectedCloseDate}T00:00:00Z`)
              : null,
        currency,
        fxRate: dec(fxRate),
        businessUnitId: c.businessUnitId === undefined ? undefined : c.businessUnitId || null,
        extraUnitIds: extraUnits,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.opportunity.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, { actor, action: "opportunity.update", entityType: ENTITY, entityId: id, before, after });
    if (c.ownerId && c.ownerId !== before.ownerId && c.ownerId !== user.userId) {
      await notify(tx, {
        userId: c.ownerId,
        type: "task.assigned",
        title: "Project assigned to you",
        body: after.title,
        link: `/crm/opportunities/${id}`,
      });
    }
    return after;
  });
}

/** CRM-EXIT + CRM-S3: move a card; blocked moves return what is missing. */
export async function moveStage(
  actor: Actor,
  id: string,
  to: OpportunityStage,
  version: number,
  note?: string,
  now: Date = new Date(),
) {
  const user = await requireCrmEdit(actor, { action: "opportunity.stage", entityId: id });
  if (to === "WON" || to === "LOST")
    throw new ValidationError(`Use “Mark ${to === "WON" ? "won" : "lost"}” — it captures what that stage needs.`);
  const opp = await prisma.opportunity.findFirst({ where: { id, deletedAt: null, AND: opportunityScope(user) } });
  if (!opp) throw new NotFoundError("Project not found.");
  // E-79: Contacted, Meeting / visit and Requirement are off the board; nothing moves into them any more.
  if (!BOARD_STAGES.includes(to))
    throw new ValidationError(`${STAGE_LABELS[to]} is no longer a stage — use ${STAGE_LABELS[boardStage(to)]}.`);
  const facts = await stageFacts(prisma, opp);
  const check = checkStageMove(opp.stage, to, facts);
  if (!check.allowed) throw new StageBlockedError(check.missing);
  return prisma.$transaction(async (tx) => {
    const res = await tx.opportunity.updateMany({
      where: { id, version, stage: opp.stage },
      data: { stage: to, probability: DEFAULT_PROBABILITY[to], stageChangedAt: now, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.opportunityStageChange.create({
      data: {
        opportunityId: id,
        fromStage: opp.stage,
        toStage: to,
        actorId: user.userId,
        note: check.backward ? `Moved back${note ? `: ${note}` : ""}` : note,
      },
    });
    await writeAudit(tx, {
      actor,
      action: check.backward ? "opportunity.stage_back" : "opportunity.stage",
      entityType: ENTITY,
      entityId: id,
      before: { stage: opp.stage },
      after: { stage: to },
    });
    await emitEvent(tx, {
      type: "opportunity.stage_changed",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { from: opp.stage, to },
    });
    return tx.opportunity.findUniqueOrThrow({ where: { id } });
  });
}

/** One instalment of a deal's payment schedule — invoice drafts are created from these on deal.won (OPS-01). */
export type PaymentScheduleItem = {
  label: string;
  pct: number;
  trigger: "on_signing" | "on_golive" | "net_days";
  days?: number;
};

export const PAYMENT_TERMS: Record<string, { label: string; schedule: PaymentScheduleItem[] }> = {
  "100_advance": { label: "100% advance", schedule: [{ label: "100% advance", pct: 100, trigger: "on_signing" }] },
  "50_50": {
    label: "50% advance, 50% on go-live",
    schedule: [
      { label: "50% advance", pct: 50, trigger: "on_signing" },
      { label: "50% on go-live", pct: 50, trigger: "on_golive" },
    ],
  },
  "30_40_30": {
    label: "30% advance, 40% midway, 30% on go-live",
    schedule: [
      { label: "30% advance", pct: 30, trigger: "on_signing" },
      { label: "40% midway (net 30)", pct: 40, trigger: "net_days", days: 30 },
      { label: "30% on go-live", pct: 30, trigger: "on_golive" },
    ],
  },
  net_30: {
    label: "Net 30 days",
    schedule: [{ label: "Full amount, net 30", pct: 100, trigger: "net_days", days: 30 }],
  },
};

export const wonInput = z.object({
  finalValue: z.string().regex(/^\d+(\.\d{1,2})?$/, "Enter the final value"),
  currency: z.string().default(BASE_CURRENCY),
  fxRate: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .optional(),
  paymentTerms: z.string().refine((k) => k in PAYMENT_TERMS, "Select the payment terms"),
  contractUrl: z.string().url("Use a full https:// link").optional().or(z.literal("")),
  lines: z
    .array(
      z.object({
        catalogItemId: z.string().optional(),
        description: z.string().trim().min(2).max(300),
        quantity: z.string().regex(/^\d+(\.\d{1,2})?$/),
        unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/),
      }),
    )
    .min(1, "List the products / services sold"),
  version: z.number().int().min(1),
});

/** CRM-S7: WON needs payment terms + final value + lines, and a contract when there is one (E-82); emits deal.won (OPS-01, AUT-4). */
export async function markWon(
  actor: Actor,
  id: string,
  raw: z.input<typeof wonInput>,
  contract: { name: string; bytes: Buffer } | null,
  now: Date = new Date(),
) {
  const user = await requireCrmEdit(actor, { action: "opportunity.won", entityId: id });
  const p = wonInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid deal");
  const input = p.data;
  const opp = await prisma.opportunity.findFirst({ where: { id, deletedAt: null, AND: opportunityScope(user) } });
  if (!opp) throw new NotFoundError("Project not found.");
  const facts = await stageFacts(prisma, opp);
  // E-84: the win itself answers the value and the close date — its value is the final value, and it closes today
  // unless a date was set. The written requirement is optional.
  const expectedCloseDate = facts.expectedCloseDate ?? toDateKey(now, TIME_ZONE);
  const check = checkStageMove(opp.stage, "WON", {
    ...facts,
    potentialValue: input.finalValue,
    expectedCloseDate,
    paymentTermsCaptured: true,
    finalValueCaptured: Number(input.finalValue) > 0,
    linesCaptured: input.lines.length > 0,
  });
  if (!check.allowed) throw new StageBlockedError(check.missing);
  if (!isCurrencyCode(input.currency) || (input.currency !== BASE_CURRENCY && !input.fxRate))
    throw new ValidationError("Check the currency and exchange rate.");
  const catalog = await prisma.serviceCatalogItem.findMany({
    where: { id: { in: input.lines.map((l) => l.catalogItemId).filter((x): x is string => !!x) } },
  });
  return prisma.$transaction(async (tx) => {
    const res = await tx.opportunity.updateMany({
      where: { id, version: input.version, stage: opp.stage },
      data: {
        stage: "WON",
        probability: 100,
        closedAt: now,
        stageChangedAt: now,
        nextAction: null,
        nextActionDueAt: null,
        potentialValue: dec(input.finalValue),
        expectedCloseDate: new Date(`${expectedCloseDate}T00:00:00Z`),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const deal = await tx.deal.create({
      data: {
        number: await allocateNumber(tx, "DEAL", now),
        opportunityId: id,
        outcome: "won",
        finalValue: dec(input.finalValue),
        currency: input.currency,
        fxRate: dec(input.currency === BASE_CURRENCY ? "1" : input.fxRate!),
        paymentTerms: input.paymentTerms,
        paymentSchedule: PAYMENT_TERMS[input.paymentTerms].schedule,
        contractUrl: input.contractUrl || null,
        wonAt: now,
        createdById: user.userId,
        lines: {
          create: input.lines.map((l) => {
            const item = catalog.find((c) => c.id === l.catalogItemId);
            const total = dec(l.quantity).mul(l.unitPrice).toDecimalPlaces(2);
            return {
              catalogItemId: l.catalogItemId || null,
              description: l.description,
              quantity: dec(l.quantity),
              unitPrice: dec(l.unitPrice),
              lineTotal: total,
              isRecurring: item?.isRecurring ?? false,
              recurringKind: item?.recurringKind ?? null,
              billingCycle: item?.billingCycle ?? null,
            };
          }),
        },
      },
    });
    if (contract) {
      const fileId = await saveUpload(tx, user, contract, { entityType: "Opportunity", entityId: id });
      await tx.deal.update({ where: { id: deal.id }, data: { contractFileId: fileId } });
    }
    await tx.opportunityStageChange.create({
      data: { opportunityId: id, fromStage: opp.stage, toStage: "WON", actorId: user.userId },
    });
    await closeTasksFor(tx, ENTITY, id, "done", now);
    await writeAudit(tx, {
      actor,
      action: "opportunity.won",
      entityType: ENTITY,
      entityId: id,
      after: { dealId: deal.id, finalValue: input.finalValue, paymentTerms: input.paymentTerms },
    });
    await emitEvent(tx, {
      type: "deal.won",
      entityType: "Deal",
      entityId: deal.id,
      actor,
      payload: { opportunityId: id, companyId: opp.companyId, ownerId: opp.ownerId },
    });
    return deal;
  });
}

/** CRM-S8: lost needs a reason; an optional re-engage date creates a future task (CRM-13). */
export async function markLost(
  actor: Actor,
  id: string,
  input: { lostReasonId: string; lostNotes: string; reengageOn?: string; version: number },
  now: Date = new Date(),
) {
  const user = await requireCrmEdit(actor, { action: "opportunity.lost", entityId: id });
  const opp = await prisma.opportunity.findFirst({ where: { id, deletedAt: null, AND: opportunityScope(user) } });
  if (!opp) throw new NotFoundError("Project not found.");
  const reason = input.lostReasonId ? await prisma.lostReason.findUnique({ where: { id: input.lostReasonId } }) : null;
  const check = checkStageMove(opp.stage, "LOST", {
    ...(await stageFacts(prisma, opp)),
    lostReasonCaptured: !!reason && input.lostNotes.trim().length >= 3,
  });
  if (!check.allowed) throw new StageBlockedError(check.missing);
  if (input.reengageOn && !/^\d{4}-\d{2}-\d{2}$/.test(input.reengageOn))
    throw new ValidationError("Use YYYY-MM-DD for the re-engage date.");
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const res = await tx.opportunity.updateMany({
      where: { id, version: input.version, stage: opp.stage },
      data: {
        stage: "LOST",
        probability: 0,
        closedAt: now,
        stageChangedAt: now,
        lostReasonId: reason!.id,
        lostNotes: input.lostNotes.trim(),
        reengageAt: input.reengageOn ? new Date(`${input.reengageOn}T00:00:00Z`) : null,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.opportunityStageChange.create({
      data: { opportunityId: id, fromStage: opp.stage, toStage: "LOST", actorId: user.userId, note: reason!.label },
    });
    await closeTasksFor(tx, ENTITY, id, "cancelled", now);
    if (input.reengageOn) {
      await createSystemTask(tx, {
        sourceKey: `opportunity:${id}:reengage`,
        source: "crm",
        title: `Re-engage: ${opp.title}`,
        notes: `Lost (${reason!.label}) on ${toDateKey(now, TIME_ZONE)}. ${input.lostNotes}`,
        ownerId: opp.ownerId,
        dueAt: endOfDay(input.reengageOn, cal),
        relatedEntityType: ENTITY,
        relatedEntityId: id,
        link: `/crm/opportunities/${id}`,
        notifyOwner: false,
      });
    }
    await writeAudit(tx, {
      actor,
      action: "opportunity.lost",
      entityType: ENTITY,
      entityId: id,
      after: { reason: reason!.key, notes: input.lostNotes },
    });
    await emitEvent(tx, {
      type: "opportunity.lost",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { reason: reason!.key },
    });
  });
}

/** CRM-S9: a revived lost deal becomes a NEW opportunity linked to the old one; won/lost stats are not rewritten. */
export async function reopenOpportunity(actor: Actor, id: string, now: Date = new Date()) {
  const user = await requireCrmEdit(actor, { action: "opportunity.reopen", entityId: id });
  const old = await prisma.opportunity.findFirst({ where: { id, deletedAt: null, AND: opportunityScope(user) } });
  if (!old) throw new NotFoundError("Project not found.");
  if (old.stage !== "LOST") throw new ValidationError("Only a lost project can be reopened.");
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const opp = await tx.opportunity.create({
      data: {
        number: await allocateNumber(tx, "OPP", now),
        companyId: old.companyId,
        primaryContactId: old.primaryContactId,
        title: old.title,
        requirement: old.requirement,
        potentialValue: old.potentialValue,
        currency: old.currency,
        fxRate: old.fxRate,
        stage: "NEW_LEAD",
        probability: DEFAULT_PROBABILITY.NEW_LEAD,
        type: old.type,
        ownerId: old.ownerId,
        nextAction: "Re-qualify: confirm need, budget, decision-maker and timeline",
        nextActionDueAt: addWorkingDays(now, 1, cal),
        reopenedFromId: old.id,
        sourceId: old.sourceId,
        businessUnitId: old.businessUnitId,
        extraUnitIds: old.extraUnitIds,
        createdById: user.userId,
        stageChanges: { create: { toStage: "NEW_LEAD", actorId: user.userId, note: `Reopened from ${old.number}` } },
      },
    });
    await tx.task.updateMany({
      where: { sourceKey: `opportunity:${id}:reengage`, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: now },
    });
    await writeAudit(tx, {
      actor,
      action: "opportunity.reopen",
      entityType: ENTITY,
      entityId: opp.id,
      meta: { from: old.id },
    });
    return opp;
  });
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export interface PipelineFilter {
  ownerId?: string;
  businessUnitId?: string;
  sourceId?: string;
  minValue?: string;
  q?: string;
  includeClosed?: boolean;
}

function filterWhere(user: UserActor, f: PipelineFilter): Prisma.OpportunityWhereInput {
  return {
    deletedAt: null,
    AND: opportunityScope(user),
    // 11.2: limited CRM (Admin/Ops, Finance) sees won deals only — no pipeline.
    ...(user.access.crm === "full" ? (f.includeClosed ? {} : { stage: { in: OPEN_STAGES } }) : { stage: "WON" }),
    ...(f.ownerId ? { ownerId: f.ownerId } : {}),
    ...(f.businessUnitId ? { businessUnitId: f.businessUnitId } : {}),
    ...(f.sourceId ? { sourceId: f.sourceId } : {}),
    ...(f.minValue && /^\d+(\.\d+)?$/.test(f.minValue) ? { potentialValue: { gte: dec(f.minValue) } } : {}),
    ...(f.q?.trim()
      ? {
          OR: [
            { title: { contains: f.q.trim(), mode: "insensitive" } },
            { company: { name: { contains: f.q.trim(), mode: "insensitive" } } },
            { number: f.q.trim() },
          ],
        }
      : {}),
  };
}

export async function listOpportunities(actor: Actor, f: PipelineFilter = {}) {
  const user = await requireHuman(actor, { action: "opportunity.list", entityType: ENTITY });
  await requireArea(actor, "crm", "limited", { action: "opportunity.list", entityType: ENTITY });
  const rows = await prisma.opportunity.findMany({
    where: filterWhere(user, f),
    include: {
      company: { select: { id: true, name: true, isClient: true } },
      owner: { select: { id: true, name: true } },
      proposals: {
        where: { status: { in: ["sent", "viewed"] } },
        select: { id: true, followUpDueAt: true, sentAt: true },
      },
    },
    orderBy: [{ stageChangedAt: "desc" }],
    take: 1000,
  });
  const leads = await prisma.lead.findMany({
    where: { opportunityId: { in: rows.map((r) => r.id) } },
    select: { opportunityId: true, firstContactDueAt: true, firstContactedAt: true },
  });
  const leadMap = new Map(leads.map((l) => [l.opportunityId, l]));
  return rows.map((r) => ({
    ...r,
    baseValue: r.potentialValue
      ? toBase(r.potentialValue, r.currency, r.currency === BASE_CURRENCY ? 1 : r.fxRate)
      : null,
    lead: leadMap.get(r.id) ?? null,
  }));
}

/** Pipeline value: unweighted + weighted (7.9), LKR, open stages only. */
export function pipelineValue(
  rows: { stage: OpportunityStage; baseValue: Prisma.Decimal | null; probability: number | null }[],
) {
  let unweighted = dec(0);
  let weighted = dec(0);
  for (const r of rows) {
    if (!OPEN_STAGES.includes(r.stage) || !r.baseValue) continue;
    unweighted = unweighted.plus(r.baseValue);
    weighted = weighted.plus(r.baseValue.mul(r.probability ?? DEFAULT_PROBABILITY[r.stage]).div(100));
  }
  return { unweighted: unweighted.toDecimalPlaces(2), weighted: weighted.toDecimalPlaces(2) };
}

export async function getOpportunity(actor: Actor, id: string) {
  const user = await requireHuman(actor, { action: "opportunity.view", entityType: ENTITY, entityId: id });
  await requireArea(actor, "crm", "limited", { action: "opportunity.view", entityType: ENTITY, entityId: id });
  const opp = await prisma.opportunity.findFirst({
    where: {
      id,
      deletedAt: null,
      AND: opportunityScope(user),
      ...(user.access.crm === "full" ? {} : { stage: "WON" }),
    },
    include: {
      company: { include: { contacts: { where: { deletedAt: null }, orderBy: { name: "asc" } } } },
      owner: { select: { id: true, name: true } },
      activities: {
        orderBy: { occurredAt: "desc" },
        take: 100,
        include: { owner: { select: { name: true } }, contact: { select: { name: true } } },
      },
      // Lines too: Mark won starts from the proposal the client said yes to (E-83).
      proposals: {
        orderBy: [{ number: "desc" }, { revisionMajor: "desc" }, { revisionMinor: "desc" }],
        include: { lines: { orderBy: { sortOrder: "asc" } } },
      },
      deal: { include: { lines: true } },
      stageChanges: { orderBy: { at: "desc" }, take: 50 },
    },
  });
  if (!opp) throw new NotFoundError("Project not found.");
  const [facts, lead, reasons] = await Promise.all([
    stageFacts(prisma, opp),
    prisma.lead.findUnique({ where: { opportunityId: id } }),
    opp.lostReasonId ? prisma.lostReason.findUnique({ where: { id: opp.lostReasonId } }) : null,
  ]);
  return { opp, facts, lead, lostReason: reasons, canEdit: canEditCrm(user) };
}

export { STAGE_LABELS, OPEN_STAGES };
export type { MissingItem };
