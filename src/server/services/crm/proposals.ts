/**
 * Proposals (CRM-04/08/09, AUT-3, AUT-15).
 *
 *  • lines from the service catalog, discount, taxes, terms, validity → branded PDF named per DOC-02
 *  • versions v1.0 → v1.1 (minor) → v2.0 (major); a new version supersedes the old (CRM-S4)
 *  • discount above the configured % (default 10) needs Owner approval before sending (CRM-09)
 *  • "Generate PDF" only opens the draft's PDF to print or save (E-70); the user sends it, then "Mark as sent" files it (E-59)
 *  • sent → follow-up after 3 working days → +2 escalate (CRM-S5); validity passed → Expired + task (CRM-S6)
 */
import type { Proposal, ProposalStatus } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import { systemActor, type Actor } from "@/server/policies/actor";
import { opportunityScope, proposalScope } from "@/server/policies/crm-scope";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { renderProposalPdf } from "@/pdf/proposal";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { documentName } from "@/lib/naming";
import { dec, isCurrencyCode } from "@/lib/money";
import { normalizeEmail, proposalSeqs } from "@/lib/crm";
import { configuredMailer } from "@/server/integrations/email/mailer";
import { readStoredFile } from "@/server/services/files";
import { shareToken, shareUrl, whatsappDigits, whatsappLink } from "@/server/services/share-links";
import { addDaysToKey, addWorkingDays, toDateKey } from "@/lib/workdays";
import { storeGeneratedFile } from "@/server/services/generated-files";
import { fileGeneratedDocument } from "@/server/services/documents";
import { priceLines } from "@/server/services/finance/pricing";

const ENTITY = "Proposal";
export const OPEN_PROPOSAL: ProposalStatus[] = ["draft", "internal_review", "sent", "viewed"];

const lineInput = z.object({
  catalogItemId: z.string().optional(),
  description: z.string().trim().min(2, "Describe the line").max(300),
  quantity: z.string().regex(/^\d+(\.\d{1,2})?$/, "Quantity"),
  unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/, "Unit price"),
  taxRateId: z.string().optional(),
});

export const proposalInput = z.object({
  lines: z.array(lineInput).min(1, "Add at least one line").max(50),
  discountPct: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/)
    .default("0"),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  currency: z.string().default(BASE_CURRENCY),
  fxRate: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .optional(),
  terms: z.string().trim().max(5000).optional(),
  notes: z.string().trim().max(5000).optional(),
  decisionMakerContactId: z.string().optional(),
});
export type ProposalInput = z.input<typeof proposalInput>;

/** Line, discount and tax maths in Decimal (rule 17.3) — shared with invoices. */
export async function computeTotals(db: Tx | typeof prisma, input: z.output<typeof proposalInput>) {
  const t = await priceLines(db, input.lines, input.discountPct);
  return {
    lines: t.lines,
    subtotal: t.subtotal,
    discountPct: t.discountPct,
    discountAmount: t.discountAmount,
    taxTotal: t.taxTotal,
    amount: t.total,
  };
}

function parseInput(raw: unknown) {
  const p = proposalInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid proposal");
  if (!isCurrencyCode(p.data.currency) || (p.data.currency !== BASE_CURRENCY && !p.data.fxRate)) {
    throw new ValidationError("Check the currency and exchange rate.");
  }
  return p.data;
}

async function editableOpportunity(actor: Actor, opportunityId: string) {
  const ctx = { action: "proposal.edit", entityType: ENTITY };
  await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  const opp = await prisma.opportunity.findFirst({
    where: { id: opportunityId, deletedAt: null, AND: opportunityScope(actor) },
    include: { company: true },
  });
  if (!opp) throw new NotFoundError("Project not found.");
  if (opp.stage === "WON" || opp.stage === "LOST") throw new ValidationError("The project is closed.");
  return opp;
}

export async function createProposal(actor: Actor, opportunityId: string, raw: ProposalInput, now: Date = new Date()) {
  const opp = await editableOpportunity(actor, opportunityId);
  const input = parseInput(raw);
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const t = await computeTotals(tx, input);
    const p = await tx.proposal.create({
      data: {
        number: await allocateNumber(tx, "QUO", now),
        revision: "1.0",
        opportunityId,
        status: "draft",
        subtotal: t.subtotal,
        discountPct: t.discountPct,
        discountAmount: t.discountAmount,
        taxTotal: t.taxTotal,
        amount: t.amount,
        currency: input.currency,
        fxRate: dec(input.currency === BASE_CURRENCY ? "1" : input.fxRate!),
        validUntil: new Date(`${input.validUntil}T00:00:00Z`),
        terms: input.terms || null,
        notes: input.notes || null,
        decisionMakerContactId: input.decisionMakerContactId || null,
        ownerId: opp.ownerId,
        nextAction: "Review and send the proposal",
        nextActionDueAt: addWorkingDays(now, 1, cal),
        createdById: actor.kind === "user" ? actor.userId : null,
        lines: { create: t.lines },
      },
    });
    await writeAudit(tx, {
      actor,
      action: "proposal.create",
      entityType: ENTITY,
      entityId: p.id,
      after: { number: p.number, amount: p.amount.toString() },
    });
    return p;
  });
}

export async function updateDraft(actor: Actor, id: string, raw: ProposalInput, version: number) {
  const before = await prisma.proposal.findUnique({ where: { id } });
  if (!before) throw new NotFoundError("Proposal not found.");
  await editableOpportunity(actor, before.opportunityId);
  if (before.status !== "draft") throw new ValidationError("Only drafts can be edited — create a new version instead.");
  const input = parseInput(raw);
  return prisma.$transaction(async (tx) => {
    const t = await computeTotals(tx, input);
    const res = await tx.proposal.updateMany({
      where: { id, version, status: "draft" },
      data: {
        subtotal: t.subtotal,
        discountPct: t.discountPct,
        discountAmount: t.discountAmount,
        taxTotal: t.taxTotal,
        amount: t.amount,
        currency: input.currency,
        fxRate: dec(input.currency === BASE_CURRENCY ? "1" : input.fxRate!),
        validUntil: new Date(`${input.validUntil}T00:00:00Z`),
        terms: input.terms || null,
        notes: input.notes || null,
        decisionMakerContactId: input.decisionMakerContactId || null,
        // A changed discount needs a fresh approval.
        ...(before.discountPct.eq(t.discountPct) ? {} : { approvalRequestId: null }),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.proposalLine.deleteMany({ where: { proposalId: id } });
    await tx.proposalLine.createMany({ data: t.lines.map((l) => ({ ...l, proposalId: id })) });
    await writeAudit(tx, {
      actor,
      action: "proposal.update",
      entityType: ENTITY,
      entityId: id,
      after: { amount: t.amount.toString() },
    });
    return tx.proposal.findUniqueOrThrow({ where: { id } });
  });
}

/** CRM-S4: a new version copies the lines; the previous one becomes Superseded. */
export async function reviseProposal(actor: Actor, id: string, kind: "minor" | "major", now: Date = new Date()) {
  const prev = await prisma.proposal.findUnique({ where: { id }, include: { lines: true } });
  if (!prev) throw new NotFoundError("Proposal not found.");
  await editableOpportunity(actor, prev.opportunityId);
  if (prev.status === "superseded")
    throw new ValidationError("This version is already superseded — revise the latest one.");
  const latest = await prisma.proposal.findFirst({
    where: { number: prev.number },
    orderBy: [{ revisionMajor: "desc" }, { revisionMinor: "desc" }],
  });
  if (latest && latest.id !== prev.id) throw new ValidationError("Revise the latest version.");
  const major = kind === "major" ? prev.revisionMajor + 1 : prev.revisionMajor;
  const minor = kind === "major" ? 0 : prev.revisionMinor + 1;
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const next = await tx.proposal.create({
      data: {
        number: prev.number,
        revision: `${major}.${minor}`,
        revisionMajor: major,
        revisionMinor: minor,
        opportunityId: prev.opportunityId,
        status: "draft",
        subtotal: prev.subtotal,
        discountPct: prev.discountPct,
        discountAmount: prev.discountAmount,
        taxTotal: prev.taxTotal,
        amount: prev.amount,
        currency: prev.currency,
        fxRate: prev.fxRate,
        validUntil:
          prev.validUntil < new Date(`${toDateKey(now, TIME_ZONE)}T00:00:00Z`)
            ? new Date(`${addDaysToKey(toDateKey(now, TIME_ZONE), 30)}T00:00:00Z`)
            : prev.validUntil,
        terms: prev.terms,
        notes: prev.notes,
        decisionMakerContactId: prev.decisionMakerContactId,
        ownerId: prev.ownerId,
        nextAction: "Review and send the new version",
        nextActionDueAt: addWorkingDays(now, 1, cal),
        createdById: actor.kind === "user" ? actor.userId : null,
        lines: { create: prev.lines.map(({ id: _id, proposalId: _p, ...l }) => l) },
      },
    });
    await tx.proposal.update({
      where: { id: prev.id },
      data: {
        status: "superseded",
        supersededById: next.id,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    await closeTasksFor(tx, ENTITY, prev.id, "cancelled", now);
    await writeAudit(tx, {
      actor,
      action: "proposal.revise",
      entityType: ENTITY,
      entityId: next.id,
      meta: { from: `${prev.number} v${prev.revision}`, to: `v${next.revision}` },
    });
    return next;
  });
}

/** CRM-09: a discount above the threshold goes to the Owner before the proposal can be sent. */
export async function requestDiscountApproval(actor: Actor, id: string, now: Date = new Date()) {
  const p = await prisma.proposal.findUnique({
    where: { id },
    include: { opportunity: { include: { company: true } } },
  });
  if (!p) throw new NotFoundError("Proposal not found.");
  await editableOpportunity(actor, p.opportunityId);
  const rules = await getSetting(prisma, "crm.rules");
  if (p.discountPct.lte(rules.discountApprovalPct))
    throw new ValidationError(`Discounts up to ${rules.discountApprovalPct}% don't need approval.`);
  if (p.status !== "draft") throw new ValidationError("Only a draft can be sent for approval.");
  const approval = await requestApproval(
    actor,
    {
      type: "pricing_discount_exception",
      subjectType: ENTITY,
      subjectId: id,
      title: `${p.discountPct}% discount: ${p.opportunity.company.name} (${p.number} v${p.revision})`,
      reason: `Proposal total ${p.currency} ${p.amount} after a ${p.discountPct}% discount (threshold ${rules.discountApprovalPct}%).`,
      amount: p.discountAmount.toFixed(2),
      currency: p.currency,
      fxRate: p.fxRate.toString(),
    },
    now,
  );
  await prisma.proposal.update({
    where: { id },
    data: {
      status: "internal_review",
      approvalRequestId: approval.id,
      nextAction: "Wait for the Owner's discount approval",
      version: { increment: 1 },
    },
  });
  return approval;
}

/** Event handler: discount decision → back to draft (approved = may be sent). */
export async function applyDiscountDecision(tx: Tx, proposalId: string, approved: boolean) {
  await tx.proposal.updateMany({
    where: { id: proposalId, status: "internal_review" },
    data: {
      status: "draft",
      ...(approved
        ? { nextAction: "Discount approved — send the proposal" }
        : { nextAction: "Discount rejected — revise the price", approvalRequestId: null }),
      version: { increment: 1 },
    },
  });
}

async function discountCleared(p: Proposal, thresholdPct: number): Promise<boolean> {
  if (p.discountPct.lte(thresholdPct)) return true;
  if (!p.approvalRequestId) return false;
  const a = await prisma.approvalRequest.findUnique({ where: { id: p.approvalRequestId } });
  return a?.status === "approved";
}

/**
 * A draft that may go to the client: open opportunity, priced lines, validity not passed, and a discount over
 * the threshold already approved by the Owner (CRM-09) — the same gate for the PDF download and for sending,
 * so a client-facing PDF can never carry an unapproved discount.
 */
async function clientReadyDraft(actor: Actor, id: string, now: Date) {
  const p = await prisma.proposal.findUnique({
    where: { id },
    include: { lines: { orderBy: { sortOrder: "asc" } }, opportunity: { include: { company: true } } },
  });
  if (!p) throw new NotFoundError("Proposal not found.");
  await editableOpportunity(actor, p.opportunityId);
  if (p.status !== "draft") throw new ValidationError(`This proposal is ${p.status.replace("_", " ")}.`);
  const rules = await getSetting(prisma, "crm.rules");
  if (!(await discountCleared(p, rules.discountApprovalPct))) {
    throw new ValidationError(
      `A ${p.discountPct}% discount needs Owner approval before sending (over ${rules.discountApprovalPct}%).`,
    );
  }
  if (!p.lines.length || p.amount.lte(0)) throw new ValidationError("Add priced lines before sending.");
  const todayKey = toDateKey(now, TIME_ZONE);
  if (p.validUntil.toISOString().slice(0, 10) < todayKey)
    throw new ValidationError("The validity date is in the past — update it first.");
  const contact = p.decisionMakerContactId
    ? await prisma.contact.findUnique({ where: { id: p.decisionMakerContactId } })
    : null;
  return { p, rules, todayKey, contact };
}

/** The branded proposal PDF and its DOC-02 file name. */
async function proposalPdf({ p, todayKey, contact }: Awaited<ReturnType<typeof clientReadyDraft>>) {
  const pdf = await renderProposalPdf({
    number: p.number,
    revision: p.revision,
    date: todayKey,
    validUntil: p.validUntil.toISOString().slice(0, 10),
    clientName: p.opportunity.company.name,
    contactName: contact?.name,
    title: p.opportunity.title,
    currency: p.currency,
    lines: p.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity.toString(),
      unitPrice: l.unitPrice.toString(),
      lineTotal: l.lineTotal.toString(),
      recurring: l.isRecurring,
    })),
    subtotal: p.subtotal.toString(),
    discountPct: p.discountPct.toString(),
    discountAmount: p.discountAmount.toString(),
    taxTotal: p.taxTotal.toString(),
    total: p.amount.toString(),
    terms: p.terms,
    notes: p.notes,
  });
  const fileName = documentName({
    date: todayKey,
    party: p.opportunity.company.name,
    docType: "Proposal",
    version: p.revision,
    extension: "pdf",
  });
  return { pdf, fileName };
}

/**
 * Generate PDF (E-59): the draft's PDF to print or save (E-70) — nothing is stored, emailed or changed, and the
 * proposal stays a draft. The user sends it to the client themselves, then marks it sent.
 */
export async function generateProposalPdf(
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<{ fileName: string; bytes: Buffer }> {
  const { pdf, fileName } = await proposalPdf(await clientReadyDraft(actor, id, now));
  return { fileName, bytes: pdf };
}

/**
 * Mark as sent (E-59: the user sent the PDF themselves — nothing is emailed). The PDF as sent is filed with its
 * DOC-02 name (DOC-S1) and the follow-up is scheduled 3 working days out (CRM-07).
 */
export async function sendProposal(actor: Actor, id: string, version: number, now: Date = new Date()) {
  const draft = await clientReadyDraft(actor, id, now);
  const { p, rules, contact } = draft;
  const { pdf, fileName } = await proposalPdf(draft);
  const cal = await loadCalendar();
  const followUpDueAt = addWorkingDays(now, rules.proposalFollowUpWorkingDays, cal);
  const user = actor.kind === "user" ? actor : null;
  return prisma.$transaction(async (tx) => {
    const fileId = await storeGeneratedFile(
      tx,
      user,
      { name: fileName, bytes: pdf, contentType: "application/pdf" },
      { entityType: ENTITY, entityId: id },
    );
    // DOC-S1: filed in 04 Sales/Proposals with a shortcut in the client's folder.
    await fileGeneratedDocument(
      tx,
      {
        title: fileName,
        category: 4,
        docType: "Proposal",
        fileId,
        ownerId: user?.userId ?? p.ownerId,
        revision: p.revision,
        linkedEntityType: ENTITY,
        linkedEntityId: id,
      },
      { companyId: p.opportunity.companyId },
    );
    const res = await tx.proposal.updateMany({
      where: { id, version, status: "draft" },
      data: {
        status: "sent",
        sentAt: now,
        fileId,
        fileName,
        followUpDueAt,
        nextAction: `Follow up the proposal with ${contact?.name ?? p.opportunity.company.name}`,
        nextActionDueAt: followUpDueAt,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.opportunity.update({
      where: { id: p.opportunityId },
      data: {
        nextAction: `Follow up proposal ${p.number} v${p.revision}`,
        nextActionDueAt: followUpDueAt,
        version: { increment: 1 },
      },
    });
    await writeAudit(tx, {
      actor,
      action: "proposal.send",
      entityType: ENTITY,
      entityId: id,
      after: { fileName, followUpDueAt },
    });
    await emitEvent(tx, {
      type: "proposal.sent",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { opportunityId: p.opportunityId },
    });
    return { fileId, fileName };
  });
}

/** E-93: which way a document goes to the client. */
export type SendChannel = "email" | "whatsapp";

/**
 * E-93: check the address before anything changes, so a failed send never leaves a half-sent proposal. Email needs
 * a mail server (SMTP_URL); WhatsApp needs a number we can dial.
 */
export function clientAddress(channel: SendChannel, to: string): string {
  if (channel === "email") {
    const email = normalizeEmail(to);
    if (!email) throw new ValidationError("Enter the client's email address.", { email: "Check the address" });
    if (!configuredMailer())
      throw new ValidationError(
        "Email isn't set up on this system yet (an admin sets SMTP_URL). Send it on WhatsApp, or print / save the PDF and send it yourself.",
        { email: "Email not set up" },
      );
    return email;
  }
  const digits = whatsappDigits(to);
  if (!digits)
    throw new ValidationError("Enter the client's WhatsApp number, e.g. 077 123 4567.", { phone: "Check the number" });
  return digits;
}

/**
 * E-93 (owner's request, 2026-12-02; changes E-59): send the proposal to the client from its page. A draft is first
 * sent the way "Mark as sent" does it (the PDF filed, status Sent, follow-up scheduled); one already sent goes again
 * as it was. Email attaches the PDF. WhatsApp gives back a click-to-chat link with a private, expiring link to the
 * PDF, which the salesperson sends from WhatsApp. Who it went to is audited.
 */
export async function sendProposalToClient(
  actor: Actor,
  id: string,
  input: { channel: SendChannel; to: string; version: number },
  now: Date = new Date(),
) {
  const ctx = { action: "proposal.send_to_client", entityType: ENTITY, entityId: id };
  await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  const found = await prisma.proposal.findFirst({ where: { id, AND: proposalScope(actor) }, select: { status: true } });
  if (!found) throw new NotFoundError("Proposal not found.");
  if (!["draft", "sent", "viewed", "accepted"].includes(found.status))
    throw new ValidationError("This proposal was replaced, rejected or has expired — send the latest one.");
  const to = clientAddress(input.channel, input.to);
  const sentNow = found.status === "draft";
  if (sentNow) await sendProposal(actor, id, input.version, now);
  const p = await prisma.proposal.findUniqueOrThrow({
    where: { id },
    include: { opportunity: { include: { company: { select: { name: true } } } } },
  });
  const contact = p.decisionMakerContactId
    ? await prisma.contact.findUnique({ where: { id: p.decisionMakerContactId }, select: { name: true } })
    : null;
  const dear = contact?.name ?? p.opportunity.company.name;
  const until = p.validUntil.toISOString().slice(0, 10);
  let waUrl: string | null = null;
  if (input.channel === "email") {
    const file = await readStoredFile(actor, p.fileId!);
    await configuredMailer()!.send({
      to,
      subject: `Proposal ${p.number} from BIZmaster Solutions`,
      text: `Dear ${dear},

Please find our proposal ${p.number} attached. It is valid until ${until}.

BIZmaster Solutions | More Scale. Less Complexity.`,
      attachments: [{ filename: file.name, content: file.bytes, contentType: file.type }],
    });
  } else {
    const { token, expires } = shareToken(p.fileId!, now);
    waUrl = whatsappLink(
      to,
      `Dear ${dear}, please find our proposal ${p.number} from BIZmaster Solutions here: ${shareUrl(token)} (the link works until ${expires.toISOString().slice(0, 10)}).`,
    );
  }
  await writeAudit(prisma, {
    actor,
    action: `proposal.send_${input.channel}`,
    entityType: ENTITY,
    entityId: id,
    after: { to, markedSent: sentNow },
  });
  return { channel: input.channel, to, waUrl, sentNow };
}

export async function decideProposal(
  actor: Actor,
  id: string,
  outcome: "accepted" | "rejected",
  version: number,
  now: Date = new Date(),
) {
  const p = await prisma.proposal.findUnique({ where: { id } });
  if (!p) throw new NotFoundError("Proposal not found.");
  await editableOpportunity(actor, p.opportunityId);
  if (p.status !== "sent" && p.status !== "viewed")
    throw new ValidationError("Only a sent proposal can be accepted or rejected.");
  return prisma.$transaction(async (tx) => {
    const res = await tx.proposal.updateMany({
      where: { id, version },
      data: { status: outcome, decidedAt: now, nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
    });
    if (res.count === 0) throw new ConflictError();
    await closeTasksFor(tx, ENTITY, id, "done", now);
    await writeAudit(tx, { actor, action: `proposal.${outcome}`, entityType: ENTITY, entityId: id });
    await emitEvent(tx, {
      type: "proposal.decided",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { outcome, opportunityId: p.opportunityId },
    });
  });
}

export async function listProposals(actor: Actor, filter: { status?: ProposalStatus; q?: string } = {}) {
  await requireArea(actor, "crm", "full", { action: "proposal.list", entityType: ENTITY });
  const q = filter.q?.trim();
  return prisma.proposal
    .findMany({
      where: {
        AND: proposalScope(actor),
        ...(filter.status ? { status: filter.status } : { status: { not: "superseded" } }),
        ...(q
          ? {
              OR: [
                { number: { contains: q } },
                { opportunity: { company: { name: { contains: q, mode: "insensitive" } } } },
              ],
            }
          : {}),
      },
      include: {
        opportunity: { select: { id: true, title: true, company: { select: { name: true } } } },
        owner: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }],
      take: 300,
    })
    .then(async (rows) => {
      // E-92: each row's place among the revisions of its number ("New proposal 2").
      const all = await prisma.proposal.findMany({
        where: { number: { in: [...new Set(rows.map((r) => r.number))] } },
        select: { id: true, number: true, revisionMajor: true, revisionMinor: true },
      });
      const seq = proposalSeqs(all);
      return rows.map((r) => ({ ...r, seq: seq.get(r.id) ?? 1 }));
    });
}

export async function getProposal(actor: Actor, id: string) {
  await requireArea(actor, "crm", "full", { action: "proposal.view", entityType: ENTITY, entityId: id });
  const p = await prisma.proposal.findFirst({
    where: { id, AND: proposalScope(actor) },
    include: {
      lines: { orderBy: { sortOrder: "asc" } },
      opportunity: { include: { company: { include: { contacts: { where: { deletedAt: null } } } } } },
      owner: { select: { name: true } },
    },
  });
  if (!p) throw new NotFoundError("Proposal not found.");
  const versions = await prisma.proposal.findMany({
    where: { number: p.number },
    select: { id: true, revision: true, status: true, amount: true, currency: true },
    orderBy: [{ revisionMajor: "asc" }, { revisionMinor: "asc" }],
  });
  const rules = await getSetting(prisma, "crm.rules");
  const approval = p.approvalRequestId
    ? await prisma.approvalRequest.findUnique({ where: { id: p.approvalRequestId } })
    : null;
  return { proposal: p, versions, rules, approval };
}

// ─── Jobs (AUT-3, AUT-15) ────────────────────────────────────────────────────

/** CRM-S5 follow-up after 3 working days, +2 escalate; CRM-S6 expiry. */
export async function runProposalJobs(
  now: Date = new Date(),
  opts: { followUps?: boolean; expiry?: boolean } = {},
): Promise<{ followUps: number; escalated: number; expired: number }> {
  const doFollowUps = opts.followUps ?? true;
  const doExpiry = opts.expiry ?? true;
  const [cal, rules] = await Promise.all([loadCalendar(), getSetting(prisma, "crm.rules")]);
  const todayKey = toDateKey(now, TIME_ZONE);
  const sent = await prisma.proposal.findMany({
    where: { status: { in: ["sent", "viewed"] } },
    include: { opportunity: { select: { title: true, ownerId: true } } },
  });
  const report = { followUps: 0, escalated: 0, expired: 0 };
  const sys = systemActor("crm.proposals");
  for (const p of sent) {
    await prisma.$transaction(async (tx) => {
      if (p.validUntil.toISOString().slice(0, 10) < todayKey) {
        if (!doExpiry) return;
        await tx.proposal.update({
          where: { id: p.id },
          data: { status: "expired", nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
        });
        await createSystemTask(tx, {
          sourceKey: `proposal:${p.id}:expired`,
          source: "crm",
          title: `Proposal ${p.number} v${p.revision} expired — renew or close: ${p.opportunity.title}`,
          ownerId: p.ownerId,
          dueAt: addWorkingDays(now, 1, cal),
          priority: "high",
          relatedEntityType: ENTITY,
          relatedEntityId: p.id,
          link: `/crm/proposals/${p.id}`,
        });
        await writeAudit(tx, { actor: sys, action: "proposal.expire", entityType: ENTITY, entityId: p.id });
        report.expired++;
        return;
      }
      if (!doFollowUps || !p.sentAt || !p.followUpDueAt || now < p.followUpDueAt) return;
      const followedUp = await tx.activity.count({
        where: { opportunityId: p.opportunityId, occurredAt: { gt: p.sentAt }, type: { not: "note" } },
      });
      if (followedUp) return;
      const task = await createSystemTask(tx, {
        sourceKey: `proposal:${p.id}:follow-up`,
        source: "crm",
        title: `Follow up proposal ${p.number} v${p.revision}: ${p.opportunity.title}`,
        ownerId: p.ownerId,
        dueAt: endOfDay(todayKey, cal),
        priority: "high",
        relatedEntityType: ENTITY,
        relatedEntityId: p.id,
        link: `/crm/proposals/${p.id}`,
      });
      if (task) report.followUps++;
      const escalateAt = addWorkingDays(p.followUpDueAt, rules.proposalEscalateAfterWorkingDays, cal);
      if (now >= escalateAt && !p.followUpEscalatedAt) {
        await tx.proposal.update({ where: { id: p.id }, data: { followUpEscalatedAt: now } });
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
              title: "Proposal not followed up",
              body: `${p.number} v${p.revision} — ${p.opportunity.title}: no response or follow-up in ${rules.proposalFollowUpWorkingDays + rules.proposalEscalateAfterWorkingDays} working days.`,
              link: `/crm/proposals/${p.id}`,
              priority: "high",
            },
            now,
          );
        }
        report.escalated++;
      }
    });
  }
  return report;
}
