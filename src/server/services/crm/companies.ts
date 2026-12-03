/**
 * Companies & contacts (SOR-1, CRM-01, CRM-11, 5.10). One record per company;
 * everything else links to it (P-1). Duplicate checks on email, +94 phone and
 * name similarity; merge keeps history.
 */
import { z } from "zod";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import {
  activityScope,
  companyScope,
  contactScope,
  crmPeople,
  opportunityScope,
  proposalScope,
} from "@/server/policies/crm-scope";
import {
  SIMILAR_COMPANY_THRESHOLD,
  nameSimilarity,
  normalizeCompanyName,
  normalizeEmail,
  normalizePhone,
} from "@/lib/crm";

// ─── Duplicates ──────────────────────────────────────────────────────────────

export interface DuplicateHit {
  kind: "contact_email" | "contact_phone" | "company_name";
  companyId: string;
  companyName: string;
  contactId?: string;
  contactName?: string;
  score?: number;
}

/** CRM-11 / CRM-S10: find existing records a new lead/company/contact would duplicate. */
export async function findDuplicates(
  db: Tx | typeof prisma,
  input: { companyName?: string; email?: string | null; phone?: string | null },
): Promise<DuplicateHit[]> {
  const hits: DuplicateHit[] = [];
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  if (email || phone) {
    const contacts = await db.contact.findMany({
      where: {
        deletedAt: null,
        mergedIntoId: null,
        OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }, { whatsapp: phone }] : [])],
      },
      include: { company: { select: { id: true, name: true } } },
      take: 10,
    });
    for (const c of contacts) {
      hits.push({
        kind: email && c.email === email ? "contact_email" : "contact_phone",
        companyId: c.company.id,
        companyName: c.company.name,
        contactId: c.id,
        contactName: c.name,
      });
    }
  }
  if (input.companyName?.trim()) {
    const norm = normalizeCompanyName(input.companyName);
    const firstWord = norm.split(" ")[0] ?? "";
    if (firstWord.length >= 2) {
      const candidates = await db.company.findMany({
        where: { deletedAt: null, mergedIntoId: null, normalizedName: { contains: firstWord } },
        select: { id: true, name: true },
        take: 50,
      });
      for (const c of candidates) {
        const score = nameSimilarity(input.companyName, c.name);
        if (score >= SIMILAR_COMPANY_THRESHOLD && !hits.some((h) => h.companyId === c.id)) {
          hits.push({ kind: "company_name", companyId: c.id, companyName: c.name, score });
        }
      }
    }
  }
  return hits;
}

/**
 * E-73: a record that already belongs to another salesperson stops the new one (CRM-11) without showing whose it is,
 * the contact, or a link to it.
 */
export async function assertOwnDuplicates(actor: Actor, hits: DuplicateHit[]): Promise<void> {
  if (!crmPeople(actor) || !hits.length) return;
  const mine = await prisma.company.findMany({
    where: { id: { in: hits.map((h) => h.companyId) }, AND: companyScope(actor) },
    select: { id: true },
  });
  if (hits.some((h) => !mine.some((m) => m.id === h.companyId))) {
    throw new ValidationError(
      "This company or contact is already in the CRM with another salesperson. Ask the Owner to hand it over to you.",
      { companyName: "Already in the CRM" },
    );
  }
}

// ─── Companies ───────────────────────────────────────────────────────────────

export const companyInput = z.object({
  name: z.string().trim().min(2, "Company name").max(200),
  industry: z.string().trim().max(120).optional(),
  website: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().max(200).optional(),
  address: z.string().trim().max(500).optional(),
  sourceId: z.string().optional(),
  accountManagerId: z.string().optional(),
  notes: z.string().trim().max(5000).optional(),
});
export type CompanyInput = z.input<typeof companyInput>;

function companyData(v: z.output<typeof companyInput>) {
  const email = v.email ? normalizeEmail(v.email) : null;
  if (v.email && !email) throw new ValidationError("Check the company email.", { email: "Invalid" });
  return {
    name: v.name,
    normalizedName: normalizeCompanyName(v.name),
    industry: v.industry || null,
    website: v.website || null,
    phone: normalizePhone(v.phone),
    email,
    address: v.address || null,
    sourceId: v.sourceId || null,
    accountManagerId: v.accountManagerId || null,
    notes: v.notes || null,
  };
}

const CTX = { entityType: "Company" };

export async function createCompany(actor: Actor, raw: CompanyInput, opts: { allowDuplicate?: boolean } = {}) {
  const ctx = { ...CTX, action: "company.create" };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  const p = companyInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid company");
  const data = companyData(p.data);
  if (!opts.allowDuplicate) {
    const dups = await findDuplicates(prisma, { companyName: data.name, email: data.email, phone: data.phone });
    await assertOwnDuplicates(actor, dups);
    if (dups.length)
      throw new ValidationError(`Looks like ${dups[0].companyName} already exists — link to it instead.`, {
        name: "Possible duplicate",
      });
  }
  return prisma.$transaction(async (tx) => {
    const c = await tx.company.create({ data: { ...data, createdById: user.userId } });
    await writeAudit(tx, { actor, action: "company.create", entityType: "Company", entityId: c.id, after: c });
    return c;
  });
}

export async function updateCompany(actor: Actor, id: string, raw: CompanyInput, version: number) {
  const ctx = { ...CTX, action: "company.update", entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  const p = companyInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid company");
  const data = companyData(p.data);
  const before = await prisma.company.findFirst({ where: { id, deletedAt: null, AND: companyScope(actor) } });
  if (!before) throw new NotFoundError("Company not found.");
  return prisma.$transaction(async (tx) => {
    const res = await tx.company.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.company.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, { actor, action: "company.update", entityType: "Company", entityId: id, before, after });
    return after;
  });
}

/** CRM-11 merge: move contacts, opportunities, activities, leads, invoices … to the survivor; keep history. */
export async function mergeCompanies(actor: Actor, survivorId: string, mergedId: string) {
  const ctx = { ...CTX, action: "company.merge", entityId: survivorId };
  await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  if (survivorId === mergedId) throw new ValidationError("Pick two different companies.");
  const [a, b] = await Promise.all([
    prisma.company.findFirst({ where: { id: survivorId, deletedAt: null, AND: companyScope(actor) } }),
    prisma.company.findFirst({
      where: { id: mergedId, deletedAt: null, AND: companyScope(actor) },
      include: { client: true },
    }),
  ]);
  if (!a || !b) throw new NotFoundError("Company not found.");
  // E-73: a merge moves every opportunity of both companies, so none may be someone else's.
  const people = crmPeople(actor);
  if (
    people &&
    (await prisma.opportunity.count({
      where: { companyId: { in: [survivorId, mergedId] }, deletedAt: null, ownerId: { notIn: people } },
    })) > 0
  ) {
    throw new ForbiddenError(
      "Another salesperson also works with one of these companies. Ask the Owner to merge them.",
    );
  }
  const survivorClient = await prisma.client.findUnique({ where: { companyId: survivorId } });
  if (b.client && survivorClient)
    throw new ValidationError("Both companies are clients — merge their client records with Operations first.");
  return prisma.$transaction(async (tx) => {
    const moved = {
      contacts: (await tx.contact.updateMany({ where: { companyId: mergedId }, data: { companyId: survivorId } }))
        .count,
      opportunities: (
        await tx.opportunity.updateMany({ where: { companyId: mergedId }, data: { companyId: survivorId } })
      ).count,
      activities: (await tx.activity.updateMany({ where: { companyId: mergedId }, data: { companyId: survivorId } }))
        .count,
      leads: (await tx.lead.updateMany({ where: { companyId: mergedId }, data: { companyId: survivorId } })).count,
      invoices: (await tx.invoice.updateMany({ where: { companyId: mergedId }, data: { companyId: survivorId } }))
        .count,
      payments: (await tx.payment.updateMany({ where: { companyId: mergedId }, data: { companyId: survivorId } }))
        .count,
      renewals: (
        await tx.renewalItem.updateMany({ where: { clientCompanyId: mergedId }, data: { clientCompanyId: survivorId } })
      ).count,
    };
    if (b.client) await tx.client.update({ where: { id: b.client.id }, data: { companyId: survivorId } });
    await tx.company.update({
      where: { id: survivorId },
      data: {
        isClient: a.isClient || b.isClient,
        email: a.email ?? b.email,
        phone: a.phone ?? b.phone,
        website: a.website ?? b.website,
        industry: a.industry ?? b.industry,
        driveFolderId: a.driveFolderId ?? b.driveFolderId,
        version: { increment: 1 },
      },
    });
    await tx.company.update({
      where: { id: mergedId },
      data: { mergedIntoId: survivorId, deletedAt: new Date(), version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actor,
      action: "company.merge",
      entityType: "Company",
      entityId: survivorId,
      meta: { merged: mergedId, mergedName: b.name, moved },
    });
    return moved;
  });
}

/** Read access: Sales/Owner full; Admin/Ops and Finance limited (read companies, contacts, clients, won deals — 11.2). */
export async function listCompanies(actor: Actor, filter: { q?: string; clientsOnly?: boolean } = {}) {
  await requireArea(actor, "crm", "limited", { ...CTX, action: "company.list" });
  const q = filter.q?.trim();
  return prisma.company.findMany({
    where: {
      deletedAt: null,
      AND: companyScope(actor),
      ...(filter.clientsOnly ? { isClient: true } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { email: { contains: q, mode: "insensitive" } },
              { industry: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: {
      accountManager: { select: { name: true } },
      _count: {
        select: {
          contacts: { where: { deletedAt: null } },
          opportunities: {
            where: { deletedAt: null, stage: { notIn: ["WON", "LOST"] }, AND: opportunityScope(actor) },
          },
        },
      },
    },
    orderBy: { name: "asc" },
    take: 500,
  });
}

/** Companies to choose from in a form: the ones this person works with (E-73). */
export async function companyOptions(actor: Actor, exceptId?: string) {
  await requireArea(actor, "crm", "full", { ...CTX, action: "company.options" });
  return prisma.company.findMany({
    where: { deletedAt: null, AND: companyScope(actor), ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: 1000,
  });
}

/** 5.10 timeline: activities, opportunities, proposals, deals, invoices/payments (if permitted), tickets, renewals. */
export async function getCompany(actor: Actor, id: string) {
  const user = await requireHuman(actor, { ...CTX, action: "company.view", entityId: id });
  await requireArea(actor, "crm", "limited", { ...CTX, action: "company.view", entityId: id });
  const company = await prisma.company.findFirst({
    where: { id, deletedAt: null, AND: companyScope(user) },
    include: {
      contacts: { where: { deletedAt: null }, orderBy: [{ isDecisionMaker: "desc" }, { name: "asc" }] },
      accountManager: { select: { id: true, name: true } },
      client: { select: { id: true, status: true } },
      opportunities: {
        where: {
          deletedAt: null,
          AND: opportunityScope(user),
          ...(user.access.crm === "full" ? {} : { stage: "WON" as const }),
        },
        orderBy: { createdAt: "desc" },
        include: { owner: { select: { name: true } } },
      },
    },
  });
  if (!company) throw new NotFoundError("Company not found.");
  return { company, timeline: await timeline(user, id) };
}

export interface TimelineEntry {
  at: Date;
  kind: string;
  title: string;
  detail?: string;
  href?: string;
}

async function timeline(user: UserActor, companyId: string): Promise<TimelineEntry[]> {
  const fullCrm = user.access.crm === "full";
  const [activities, opps, proposals, invoices, payments, tickets, renewals] = await Promise.all([
    prisma.activity.findMany({
      where: { companyId, AND: activityScope(user) },
      orderBy: { occurredAt: "desc" },
      take: 100,
      include: { owner: { select: { name: true } } },
    }),
    prisma.opportunityStageChange.findMany({
      where: { opportunity: { companyId, AND: opportunityScope(user) } },
      orderBy: { at: "desc" },
      take: 100,
      include: { opportunity: { select: { id: true, title: true } } },
    }),
    fullCrm
      ? prisma.proposal.findMany({
          where: { opportunity: { companyId }, AND: proposalScope(user) },
          orderBy: { createdAt: "desc" },
          take: 50,
        })
      : [],
    hasArea(user, "finance", "limited")
      ? prisma.invoice.findMany({
          where: { companyId, status: { not: "draft" } },
          orderBy: { createdAt: "desc" },
          take: 50,
        })
      : [],
    hasArea(user, "finance", "limited")
      ? prisma.payment.findMany({ where: { companyId }, orderBy: { receivedOn: "desc" }, take: 50 })
      : [],
    hasArea(user, "projects", "limited")
      ? prisma.supportTicket.findMany({ where: { client: { companyId } }, orderBy: { createdAt: "desc" }, take: 50 })
      : [],
    hasArea(user, "renewals", "limited")
      ? prisma.renewalItem.findMany({ where: { clientCompanyId: companyId, deletedAt: null }, take: 50 })
      : [],
  ]);
  const out: TimelineEntry[] = [
    ...activities.map((a) => ({
      at: a.occurredAt,
      kind: a.type,
      title: `${a.type[0].toUpperCase()}${a.type.slice(1)}: ${a.subject}`,
      detail: [a.outcome, a.owner.name].filter(Boolean).join(" · "),
      href: a.opportunityId ? `/crm/opportunities/${a.opportunityId}` : undefined,
    })),
    ...opps.map((s) => ({
      at: s.at,
      kind: "stage",
      title: `${s.opportunity.title} → ${s.toStage.replace(/_/g, " ").toLowerCase()}`,
      href: `/crm/opportunities/${s.opportunity.id}`,
    })),
    ...proposals.map((p) => ({
      at: p.sentAt ?? p.createdAt,
      kind: "proposal",
      title: `Proposal ${p.number} v${p.revision} — ${p.status}`,
      href: `/crm/proposals/${p.id}`,
    })),
    ...invoices.map((i) => ({
      at: i.sentAt ?? i.approvedAt ?? i.createdAt,
      kind: "invoice",
      title: `Invoice ${i.number ?? "draft"} — ${i.status.replace(/_/g, " ")}`,
      href: `/finance/invoices/${i.id}`,
    })),
    ...payments.map((p) => ({
      at: p.receivedOn,
      kind: "payment",
      title: `Payment ${p.number} — ${p.currency} ${p.amount}`,
    })),
    ...tickets.map((t) => ({
      at: t.createdAt,
      kind: "ticket",
      title: `Ticket ${t.number}: ${t.title} — ${t.status}`,
      href: `/ops/support?focus=${t.id}`,
    })),
    ...renewals.map((r) => ({
      at: r.renewalDate,
      kind: "renewal",
      title: `Renewal: ${r.name} (${r.status})`,
      href: `/renewals/${r.id}`,
    })),
  ];
  return out.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 200);
}

// ─── Contacts ────────────────────────────────────────────────────────────────

export const contactInput = z.object({
  companyId: z.string().min(1),
  name: z.string().trim().min(2, "Contact name").max(160),
  position: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().max(200).optional(),
  whatsapp: z.string().trim().max(40).optional(),
  isDecisionMaker: z.boolean().default(false),
  consentStatus: z.enum(["unknown", "granted", "withdrawn"]).default("unknown"),
});
export type ContactInput = z.input<typeof contactInput>;

export async function createContact(actor: Actor, raw: ContactInput, tx?: Tx) {
  const ctx = { entityType: "Contact", action: "contact.create" };
  await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  const p = contactInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid contact");
  const email = p.data.email ? normalizeEmail(p.data.email) : null;
  if (p.data.email && !email) throw new ValidationError("Check the email address.", { email: "Invalid" });
  const phone = normalizePhone(p.data.phone);
  if (!email && !phone)
    throw new ValidationError("Give an email or a phone number (CRM-01).", { phone: "Email or phone required" });
  if (
    crmPeople(actor) &&
    !(await prisma.company.findFirst({
      where: { id: p.data.companyId, deletedAt: null, AND: companyScope(actor) },
      select: { id: true },
    }))
  )
    throw new NotFoundError("Company not found.");
  const run = async (db: Tx) => {
    const c = await db.contact.create({
      data: {
        ...p.data,
        email,
        phone,
        whatsapp: normalizePhone(p.data.whatsapp),
        consentAt: p.data.consentStatus === "granted" ? new Date() : null,
      },
    });
    await writeAudit(db, { actor, action: "contact.create", entityType: "Contact", entityId: c.id, after: c });
    return c;
  };
  return tx ? run(tx) : prisma.$transaction(run);
}

export async function updateContact(actor: Actor, id: string, raw: ContactInput, version: number) {
  const ctx = { entityType: "Contact", action: "contact.update", entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  const p = contactInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid contact");
  const before = await prisma.contact.findFirst({ where: { id, deletedAt: null, AND: contactScope(actor) } });
  if (!before) throw new NotFoundError("Contact not found.");
  // E-73: nor may an edit move the contact into a company that isn't theirs.
  if (
    p.data.companyId !== before.companyId &&
    crmPeople(actor) &&
    !(await prisma.company.findFirst({
      where: { id: p.data.companyId, deletedAt: null, AND: companyScope(actor) },
      select: { id: true },
    }))
  )
    throw new NotFoundError("Company not found.");
  const email = p.data.email ? normalizeEmail(p.data.email) : null;
  const phone = normalizePhone(p.data.phone);
  if (!email && !phone) throw new ValidationError("Give an email or a phone number (CRM-01).");
  return prisma.$transaction(async (tx) => {
    const res = await tx.contact.updateMany({
      where: { id, version },
      data: {
        ...p.data,
        email,
        phone,
        whatsapp: normalizePhone(p.data.whatsapp),
        consentAt: p.data.consentStatus !== before.consentStatus ? new Date() : before.consentAt,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    if (p.data.consentStatus !== before.consentStatus && email) {
      await tx.consentRecord.create({
        data: {
          contactId: id,
          email,
          purpose: "marketing",
          status: p.data.consentStatus === "granted" ? "granted" : "withdrawn",
          source: "crm",
        },
      });
    }
    const after = await tx.contact.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, { actor, action: "contact.update", entityType: "Contact", entityId: id, before, after });
    return after;
  });
}

export async function listContacts(actor: Actor, filter: { q?: string; companyId?: string } = {}) {
  await requireArea(actor, "crm", "limited", { entityType: "Contact", action: "contact.list" });
  const q = filter.q?.trim();
  return prisma.contact.findMany({
    where: {
      deletedAt: null,
      mergedIntoId: null,
      AND: contactScope(actor),
      ...(filter.companyId ? { companyId: filter.companyId } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { email: { contains: q.toLowerCase() } },
              { phone: { contains: q.replace(/\D/g, "") || q } },
              { company: { name: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    include: { company: { select: { id: true, name: true } } },
    orderBy: { name: "asc" },
    take: 500,
  });
}

export function assertCanEditCrm(user: UserActor) {
  if (user.access.crm !== "full") throw new ForbiddenError("You can view CRM records but not change them (CRM-S14).");
}
