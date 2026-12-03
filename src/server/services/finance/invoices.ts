/**
 * Invoices — the invoice-to-cash cycle (FIN-01..04, FIN-06, FIN-S1/S2/S6, REN-06/S11).
 *
 *  draft → approved (gap-free INV number, issue date, FX rate) → sent (branded
 *  PDF, DOC-02 name, email) → partly_paid / paid / overdue; void and write-off
 *  only with the Owner's approval. An approved invoice never changes —
 *  corrections are credit notes plus a new invoice (FIN-S6).
 *
 *  Reminders (FIN-04): −3, 0, +7, +14, +30 days around the due date become
 *  collection tasks for the account owner; +30 escalates to the Owner. The first
 *  reminder is emailed automatically only when Settings allow it.
 */
import { z } from "zod";
import type { Invoice, InvoiceStatus, Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman, requireStepUp } from "@/server/policies/access";
import { dispatchFor } from "@/server/events/dispatcher";
import { readStoredFile, saveUpload } from "@/server/services/files";
import { clientAddress, type SendChannel } from "@/server/services/crm/proposals";
import { shareToken, shareUrl, whatsappLink } from "@/server/services/share-links";
import type { Actor, UserActor } from "@/server/policies/actor";
import { opportunityScope } from "@/server/policies/crm-scope";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { storeGeneratedFile } from "@/server/services/generated-files";
import { notify } from "@/server/services/notifications";
import { allocateNumber } from "@/server/services/numbering";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask, endOfDay } from "@/server/services/tasks";
import { assertPeriodOpen } from "@/server/services/finance/period";
import { priceLines } from "@/server/services/finance/pricing";
import { configuredMailer } from "@/server/integrations/email/mailer";
import { renderInvoicePdf } from "@/pdf/invoice";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { documentName } from "@/lib/naming";
import { dec, isCurrencyCode, roundMoney } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, addWorkingDays, toDateKey } from "@/lib/workdays";

const ENTITY = "Invoice";
/** FIN-04: days relative to the due date. */
export const REMINDER_STEPS = [-3, 0, 7, 14, 30] as const;
export const COLLECTIBLE: InvoiceStatus[] = ["sent", "partly_paid", "overdue"];
/** Statuses the client has been asked to pay (or will be, once sent). */
export const ISSUED: InvoiceStatus[] = ["approved", "sent", "partly_paid", "paid", "overdue"];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const daysBetween = (fromKey: string, toKey: string) =>
  Math.round((dateOnly(toKey).getTime() - dateOnly(fromKey).getTime()) / 86400_000);

export function outstandingOf(i: Pick<Invoice, "total" | "amountPaid" | "creditApplied">): Prisma.Decimal {
  return roundMoney(i.total.minus(i.amountPaid).minus(i.creditApplied));
}

const lineInput = z.object({
  description: z.string().trim().min(2, "Describe the line").max(300),
  quantity: z.string().regex(AMOUNT, "Quantity"),
  unitPrice: z.string().regex(AMOUNT, "Unit price"),
  taxRateId: z.string().optional(),
  catalogItemId: z.string().optional(),
});

export const invoiceInput = z.object({
  companyId: z.string().min(1, "Choose the client"),
  dealId: z.string().optional(),
  projectId: z.string().optional(),
  milestoneId: z.string().optional(),
  renewalId: z.string().optional(),
  scheduleLabel: z.string().trim().max(80).optional(),
  /** v1.1 16I; by default a renewal invoice is recurring and any other one is final. */
  kind: z.enum(["advance", "interim", "final", "recurring"]).optional(),
  dueDate: z.string().regex(DATE, "Pick the due date"),
  currency: z.string().default(BASE_CURRENCY),
  fxRate: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/, "Rate to LKR")
    .optional(),
  discountPct: z.string().regex(AMOUNT).default("0"),
  lines: z.array(lineInput).min(1, "Add at least one line").max(50),
  paymentInstructions: z.string().trim().max(1000).optional(),
  notes: z.string().trim().max(2000).optional(),
  ownerId: z.string().optional(),
  /** Created as "ready" when its milestone was accepted (OPS-S5). */
  ready: z.boolean().optional(),
});
export type InvoiceInput = z.input<typeof invoiceInput>;

function parseInvoice(raw: InvoiceInput) {
  const p = invoiceInput.safeParse(raw);
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[i.path.join(".") || "_"] = i.message;
    throw new ValidationError(p.error.issues[0]?.message ?? "Invalid invoice", fieldErrors);
  }
  const input = p.data;
  input.currency = input.currency.toUpperCase();
  if (!isCurrencyCode(input.currency))
    throw new ValidationError("Use a 3-letter currency code.", { currency: "Invalid" });
  if (input.currency !== BASE_CURRENCY && !input.fxRate)
    throw new ValidationError(`Enter the ${input.currency} → LKR rate (FIN-03).`, { fxRate: "Required" });
  return input;
}

async function requireFinance(actor: Actor, action: string, entityId?: string): Promise<UserActor> {
  const ctx = { action, entityType: ENTITY, entityId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "finance", "full", ctx);
  return user;
}

async function defaultOwner(tx: Tx, companyId: string, fallback: string | null): Promise<string> {
  const company = await tx.company.findUnique({
    where: { id: companyId },
    select: { accountManagerId: true, client: { select: { accountManagerId: true } } },
  });
  const candidate = company?.client?.accountManagerId ?? company?.accountManagerId ?? fallback;
  if (candidate) return candidate;
  const owner = await tx.user.findFirst({
    where: { status: "active", roles: { some: { role: { key: "owner" } } } },
    orderBy: { createdAt: "asc" },
  });
  if (!owner) throw new ValidationError("No account owner for this invoice.");
  return owner.id;
}

/**
 * Create a draft inside the caller's transaction — used by Finance and by the
 * system (deal won → schedule drafts, milestone accepted, client-billable renewal).
 */
export async function createInvoiceDraftTx(
  tx: Tx,
  actor: Actor,
  raw: InvoiceInput,
  now: Date = new Date(),
): Promise<Invoice> {
  const input = parseInvoice(raw);
  const company = await tx.company.findFirst({ where: { id: input.companyId, deletedAt: null } });
  if (!company) throw new ValidationError("Client not found.", { companyId: "Not found" });
  const t = await priceLines(tx, input.lines, input.discountPct);
  if (t.total.lte(0)) throw new ValidationError("The invoice total must be above zero.");
  const settings = await getSetting(tx, "finance.invoicing");
  const ownerId = input.ownerId ?? (await defaultOwner(tx, company.id, actor.kind === "user" ? actor.userId : null));
  const cal = await loadCalendar(tx);
  const inv = await tx.invoice.create({
    data: {
      companyId: company.id,
      dealId: input.dealId ?? null,
      projectId: input.projectId ?? null,
      milestoneId: input.milestoneId ?? null,
      renewalId: input.renewalId ?? null,
      scheduleLabel: input.scheduleLabel ?? null,
      kind: input.kind ?? (input.renewalId ? "recurring" : "final"),
      dueDate: dateOnly(input.dueDate),
      currency: input.currency,
      fxRate: dec(input.currency === BASE_CURRENCY ? "1" : input.fxRate!),
      subtotal: t.subtotal,
      discountTotal: t.discountAmount,
      taxTotal: t.taxTotal,
      total: t.total,
      status: input.ready ? "ready" : "draft",
      paymentInstructions: input.paymentInstructions || settings.paymentInstructions || null,
      notes: input.notes ?? null,
      ownerId,
      nextAction: "Review and approve the invoice",
      nextActionDueAt: addWorkingDays(now, 1, cal),
      createdById: actor.kind === "user" ? actor.userId : null,
      lines: {
        create: t.lines.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          taxRateId: l.taxRateId,
          taxAmount: l.taxAmount,
          lineTotal: l.lineTotal,
          sortOrder: l.sortOrder,
        })),
      },
    },
  });
  await writeAudit(tx, {
    actor,
    action: "invoice.draft",
    entityType: ENTITY,
    entityId: inv.id,
    after: {
      companyId: inv.companyId,
      total: inv.total.toString(),
      currency: inv.currency,
      dealId: inv.dealId,
      renewalId: inv.renewalId,
    },
  });
  await emitEvent(tx, {
    type: "invoice.created",
    entityType: ENTITY,
    entityId: inv.id,
    actor,
    payload: { companyId: inv.companyId, dealId: inv.dealId, ownerId },
  });
  return inv;
}

export async function createInvoiceDraft(actor: Actor, raw: InvoiceInput, now: Date = new Date()) {
  await requireFinance(actor, "invoice.draft");
  return prisma.$transaction((tx) => createInvoiceDraftTx(tx, actor, raw, now));
}

function immutable(status: InvoiceStatus): string | null {
  if (status === "draft" || status === "ready") return null;
  if (status === "void" || status === "written_off") return `This invoice is ${status.replace("_", " ")}.`;
  return "An approved invoice can't be edited — issue a credit note and a corrected invoice instead (FIN-S6).";
}

export async function updateInvoiceDraft(
  actor: Actor,
  id: string,
  raw: InvoiceInput,
  version: number,
  now: Date = new Date(),
) {
  await requireFinance(actor, "invoice.update", id);
  const before = await prisma.invoice.findUnique({ where: { id }, include: { lines: true } });
  if (!before) throw new NotFoundError("Invoice not found.");
  const blocked = immutable(before.status);
  if (blocked) throw new ValidationError(blocked);
  const input = parseInvoice({ ...raw, companyId: before.companyId });
  return prisma.$transaction(async (tx) => {
    const t = await priceLines(tx, input.lines, input.discountPct);
    if (t.total.lte(0)) throw new ValidationError("The invoice total must be above zero.");
    const res = await tx.invoice.updateMany({
      where: { id, version, status: { in: ["draft", "ready"] } },
      data: {
        dueDate: dateOnly(input.dueDate),
        currency: input.currency,
        fxRate: dec(input.currency === BASE_CURRENCY ? "1" : input.fxRate!),
        subtotal: t.subtotal,
        discountTotal: t.discountAmount,
        taxTotal: t.taxTotal,
        total: t.total,
        scheduleLabel: input.scheduleLabel ?? before.scheduleLabel,
        paymentInstructions: input.paymentInstructions ?? before.paymentInstructions,
        notes: input.notes ?? null,
        ...(input.ownerId ? { ownerId: input.ownerId } : {}),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
    await tx.invoiceLine.createMany({
      data: t.lines.map((l) => ({
        invoiceId: id,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxRateId: l.taxRateId,
        taxAmount: l.taxAmount,
        lineTotal: l.lineTotal,
        sortOrder: l.sortOrder,
      })),
    });
    const after = await tx.invoice.findUniqueOrThrow({ where: { id } });
    await writeAudit(tx, {
      actor,
      action: "invoice.update",
      entityType: ENTITY,
      entityId: id,
      before: { total: before.total.toString(), dueDate: keyOf(before.dueDate) },
      after: { total: after.total.toString(), dueDate: keyOf(after.dueDate) },
      meta: { at: now },
    });
    return after;
  });
}

/** FIN-S1: Finance approves — the gap-free number, issue date and rate are fixed now. */
export async function approveInvoice(actor: Actor, id: string, version: number, now: Date = new Date()) {
  const user = await requireFinance(actor, "invoice.approve", id);
  requireStepUp(user, now);
  const inv = await prisma.invoice.findUnique({ where: { id } });
  if (!inv) throw new NotFoundError("Invoice not found.");
  if (inv.status !== "draft" && inv.status !== "ready")
    throw new ValidationError(`This invoice is already ${inv.status.replace("_", " ")}.`);
  return numberInvoice(actor, user, inv, version, now);
}

/** The gap-free number, issue date and rate — for Finance's approval and a salesperson's issue (E-80). */
async function numberInvoice(
  actor: Actor,
  user: UserActor,
  inv: Invoice,
  version: number,
  now: Date,
): Promise<Invoice> {
  const id = inv.id;
  const issueKey = toDateKey(now, TIME_ZONE);
  if (keyOf(inv.dueDate) < issueKey)
    throw new ValidationError("The due date is before today — change it first.", { dueDate: "Today or later" });
  await assertPeriodOpen(prisma, dateOnly(issueKey));
  const cal = await loadCalendar();
  return prisma.$transaction(async (tx) => {
    const number = await allocateNumber(tx, "INV", now);
    const res = await tx.invoice.updateMany({
      where: { id, version, status: { in: ["draft", "ready"] } },
      data: {
        number,
        issueDate: dateOnly(issueKey),
        status: "approved",
        approvedAt: now,
        approvedById: user.userId,
        nextAction: `Send invoice ${number}`,
        nextActionDueAt: endOfDay(issueKey, cal),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    const after = await tx.invoice.findUniqueOrThrow({ where: { id } });
    // E-89: the "issue it on …" reminder is done once it is issued.
    await tx.task.updateMany({
      where: { sourceKey: `invoice:${id}:issue-on`, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: now },
    });
    await writeAudit(tx, {
      actor,
      action: "invoice.approve",
      entityType: ENTITY,
      entityId: id,
      after: {
        number,
        issueDate: issueKey,
        total: after.total.toString(),
        currency: after.currency,
        fxRate: after.fxRate.toString(),
      },
    });
    await emitEvent(tx, {
      type: "invoice.approved",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { number, companyId: after.companyId },
    });
    return after;
  });
}

async function recipientFor(inv: { companyId: string; dealId: string | null }) {
  if (inv.dealId) {
    const deal = await prisma.deal.findUnique({
      where: { id: inv.dealId },
      select: { opportunity: { select: { primaryContactId: true } } },
    });
    const cid = deal?.opportunity.primaryContactId;
    if (cid) {
      const c = await prisma.contact.findUnique({ where: { id: cid } });
      if (c?.email) return { name: c.name, email: c.email };
    }
  }
  const contacts = await prisma.contact.findMany({
    where: { companyId: inv.companyId, deletedAt: null, email: { not: null } },
    orderBy: [{ isDecisionMaker: "desc" }, { createdAt: "asc" }],
    take: 1,
  });
  if (contacts[0]?.email) return { name: contacts[0].name, email: contacts[0].email };
  const company = await prisma.company.findUnique({
    where: { id: inv.companyId },
    select: { name: true, email: true },
  });
  return company?.email ? { name: company.name, email: company.email } : null;
}

async function pdfFor(
  inv: Invoice & {
    lines: {
      description: string;
      quantity: Prisma.Decimal;
      unitPrice: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      lineTotal: Prisma.Decimal;
    }[];
  },
  company: { name: string; address: string | null; email: string | null },
  docTitle = "Invoice",
) {
  return renderInvoicePdf({
    docTitle,
    number: inv.number!,
    issueDate: keyOf(inv.issueDate!),
    dueDate: keyOf(inv.dueDate),
    billTo: company.name,
    billToLines: [company.address, company.email].filter((x): x is string => !!x),
    reference: inv.scheduleLabel,
    currency: inv.currency,
    fxNote:
      inv.currency === BASE_CURRENCY
        ? null
        : `Rate on the issue date: 1 ${inv.currency} = LKR ${inv.fxRate.toString()}`,
    lines: inv.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity.toString(),
      unitPrice: l.unitPrice.toString(),
      tax: l.taxAmount.toString(),
      lineTotal: l.lineTotal.toString(),
    })),
    subtotal: inv.subtotal.toString(),
    discountAmount: inv.discountTotal.toString(),
    taxTotal: inv.taxTotal.toString(),
    total: inv.total.toString(),
    paymentInstructions: inv.paymentInstructions,
    notes: inv.notes,
  });
}

/** FIN-S1: send — branded PDF named per DOC-02, emailed when a transport is configured; collection clock starts. */
export async function sendInvoice(actor: Actor, id: string, version: number, now: Date = new Date()) {
  const user = await requireFinance(actor, "invoice.send", id);
  return deliverInvoice(actor, user, id, version, now);
}

/** The PDF, the email to the client and the collection clock — for Finance and for a salesperson's issue (E-80). */
async function deliverInvoice(actor: Actor, user: UserActor, id: string, version: number, now: Date) {
  const inv = await prisma.invoice.findUnique({
    where: { id },
    include: { lines: { orderBy: { sortOrder: "asc" } }, company: true },
  });
  if (!inv) throw new NotFoundError("Invoice not found.");
  if (inv.status !== "approved")
    throw new ValidationError(
      inv.status === "draft" || inv.status === "ready"
        ? "Approve the invoice first."
        : `This invoice is already ${inv.status.replace("_", " ")}.`,
    );
  const pdf = await pdfFor(inv, inv.company);
  const fileName = documentName({
    date: keyOf(inv.issueDate!),
    party: inv.company.name,
    docType: `Invoice ${inv.number}`,
    version: "1.0",
    extension: "pdf",
  });
  const to = await recipientFor(inv);
  const cal = await loadCalendar();
  const result = await prisma.$transaction(async (tx) => {
    const fileId = await storeGeneratedFile(
      tx,
      user,
      { name: fileName, bytes: pdf, contentType: "application/pdf" },
      { entityType: ENTITY, entityId: id },
    );
    const res = await tx.invoice.updateMany({
      where: { id, version, status: "approved" },
      data: {
        status: "sent",
        sentAt: now,
        fileId,
        nextAction: `Collect payment of ${inv.number}`,
        nextActionDueAt: endOfDay(keyOf(inv.dueDate), cal),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    await writeAudit(tx, {
      actor,
      action: "invoice.send",
      entityType: ENTITY,
      entityId: id,
      after: { fileName, to: to?.email ?? null },
    });
    await emitEvent(tx, {
      type: "invoice.sent",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { number: inv.number, companyId: inv.companyId, dealId: inv.dealId },
    });
    return { fileId, fileName };
  });
  let emailed = false;
  const mailer = configuredMailer();
  if (mailer && to) {
    await mailer.send({
      to: to.email,
      subject: `Invoice ${inv.number} from BIZmaster Solutions`,
      text: `Dear ${to.name},\n\nPlease find invoice ${inv.number} attached, due on ${keyOf(inv.dueDate)}.\n\n${inv.paymentInstructions ?? ""}\n\nBIZmaster Solutions | More Scale. Less Complexity.`,
      attachments: [{ filename: fileName, content: pdf, contentType: "application/pdf" }],
    });
    emailed = true;
  }
  return { ...result, emailed, recipient: to?.email ?? null };
}

// ─── The salesperson issues the deal's invoices (E-80) ───────────────────────

const ISSUABLE: InvoiceStatus[] = ["draft", "ready"];
/** E-89: a draft's next action when its salesperson has planned the day it is issued. */
const ISSUE_ON = "Issue on ";
type Plannable = {
  status: InvoiceStatus;
  milestoneId: string | null;
  nextAction: string | null;
  nextActionDueAt: Date | null;
};
/** The day a draft is planned to be issued (YYYY-MM-DD), or null. */
const plannedIssue = (i: Plannable): string | null =>
  ISSUABLE.includes(i.status) && i.nextAction?.startsWith(ISSUE_ON) && i.nextActionDueAt
    ? toDateKey(i.nextActionDueAt, TIME_ZONE)
    : null;
/**
 * A draft tied to a milestone (the go-live part) waits until the milestone is accepted and it turns "ready" —
 * or, E-89, until the issue date its salesperson planned for it has come.
 */
const waitsForGoLive = (i: Plannable, today: string) => {
  if (i.status !== "draft" || !i.milestoneId) return false;
  const planned = plannedIssue(i);
  return !planned || planned > today;
};

/** A won deal this person may work on (E-73: a salesperson's own, a team lead's team, the Owner's all). */
async function ownDeal(user: UserActor, dealId: string | null) {
  if (!dealId) return null;
  return prisma.deal.findFirst({
    where: { id: dealId, cancelledAt: null, opportunity: { deletedAt: null, ...opportunityScope(user) } },
    select: { id: true, number: true, opportunityId: true },
  });
}

/** The instalment invoices of a won deal, for its opportunity page. */
export async function dealInvoices(actor: Actor, dealId: string, now: Date = new Date()) {
  const ctx = { action: "invoice.list", entityType: ENTITY, entityId: dealId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "limited", ctx);
  const deal = await ownDeal(user, dealId);
  if (!deal) return { canIssue: false, invoices: [], recipient: { name: null, email: null, phone: null } };
  const rows = await prisma.invoice.findMany({
    where: { dealId, kind: { not: "recurring" } },
    orderBy: [{ createdAt: "asc" }],
    select: {
      id: true,
      number: true,
      kind: true,
      scheduleLabel: true,
      status: true,
      total: true,
      currency: true,
      dueDate: true,
      version: true,
      fileId: true,
      milestoneId: true,
      nextAction: true,
      nextActionDueAt: true,
    },
  });
  const today = toDateKey(now, TIME_ZONE);
  const slips = await prisma.storedFile.findMany({
    where: { relatedEntityType: SLIP, relatedEntityId: { in: rows.map((r) => r.id) } },
    orderBy: { createdAt: "asc" },
    select: { id: true, fileName: true, createdAt: true, relatedEntityId: true },
  });
  const company = await prisma.opportunity.findUnique({
    where: { id: deal.opportunityId },
    select: { companyId: true },
  });
  return {
    canIssue: user.access.crm === "full",
    /** E-93: who the invoices go to by default. */
    recipient: company
      ? await clientContactFor(company.companyId, deal.opportunityId)
      : { name: null, email: null, phone: null },
    invoices: rows.map((r) => ({
      ...r,
      dueDate: keyOf(r.dueDate),
      issuable: ISSUABLE.includes(r.status) && !waitsForGoLive(r, today),
      /** E-89: a draft's issue date can be planned here. */
      plannable: ISSUABLE.includes(r.status),
      plannedIssue: plannedIssue(r),
      /** The go-live instalment is billed once the client accepts go-live (OPS-S5), or on its planned issue date. */
      waitsForGoLive: waitsForGoLive(r, today),
      takesSlip: SLIP_STATUSES.includes(r.status),
      slips: slips
        .filter((s) => s.relatedEntityId === r.id)
        .map((s) => ({ id: s.id, name: s.fileName, on: toDateKey(s.createdAt, TIME_ZONE) })),
    })),
  };
}

// ─── Payment slips and invoices made now (E-85) ──────────────────────────────

/** A payment slip (photo or PDF of the client's transfer) is filed against its invoice as this file type. */
export const SLIP = "InvoiceSlip";
/** An invoice the client has been asked to pay. */
const SLIP_STATUSES: InvoiceStatus[] = ["approved", "sent", "partly_paid", "overdue", "paid"];

/**
 * E-85: Mark won's invoices are made by the deal.won handler. When nothing has made them yet (no worker running),
 * the salesperson makes them here — the same handler, once; a deal that already has its invoices is left as it is.
 */
export async function createDealInvoicesNow(actor: Actor, dealId: string): Promise<number> {
  const ctx = { action: "invoice.create_from_deal", entityType: "Deal", entityId: dealId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  if (!(await ownDeal(user, dealId))) throw new NotFoundError("Deal not found.");
  const run = await dispatchFor("Deal", dealId, ["deal.won"]);
  const made = await prisma.invoice.count({ where: { dealId, kind: { not: "recurring" } } });
  if (!made) {
    // Say exactly why, so nobody presses the button again and again in the dark.
    const event = await prisma.domainEvent.findFirst({
      where: { type: "deal.won", entityId: dealId },
      select: { processedAt: true, deadAt: true, lastError: true },
    });
    const why = run.error ?? event?.lastError;
    if (why)
      throw new ValidationError(
        `The invoices could not be made: ${why}${event?.deadAt ? " Ask an admin to replay it in Admin > Automations." : ""}`,
      );
    if (!event)
      throw new ValidationError(
        "This deal has no record of being won, so there is nothing to make its invoices from. Ask Finance to create them.",
      );
    if (event.processedAt)
      throw new ValidationError(
        "The deal-won step has run but made no invoices. Check that automation AUT-4 (Deal won) is on in Admin > Automations, or ask Finance to create them.",
      );
    throw new ValidationError("Another process is making the invoices right now. Refresh in a minute.");
  }
  return made;
}

/**
 * E-85: the salesperson (or Finance) files the client's payment slip — a photo or PDF of the transfer — against an
 * issued invoice. Finance is told, with a task to check it and record the payment; the slip itself records no money
 * (P-4: only Finance does that).
 */
export async function attachPaymentSlip(
  actor: Actor,
  invoiceId: string,
  file: { name: string; bytes: Buffer } | null,
  note?: string,
  now: Date = new Date(),
) {
  const ctx = { action: "invoice.payment_slip", entityType: ENTITY, entityId: invoiceId };
  const user = await requireHuman(actor, ctx);
  if (!file) throw new ValidationError("Choose the payment slip (photo or PDF).", { slip: "Required" });
  const inv = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { company: { select: { name: true } } },
  });
  const finance = hasArea(user, "finance", "full");
  const mine = inv && (finance || (hasArea(user, "crm", "full") && (await ownDeal(user, inv.dealId))));
  if (!inv || !mine) throw new NotFoundError("Invoice not found.");
  if (!SLIP_STATUSES.includes(inv.status))
    throw new ValidationError(
      inv.status === "draft" || inv.status === "ready"
        ? "Issue the invoice first."
        : `This invoice is ${inv.status.replace("_", " ")}.`,
    );
  const text = note?.trim().slice(0, 300) || null;
  return prisma.$transaction(async (tx) => {
    const fileId = await saveUpload(tx, user, file, { entityType: SLIP, entityId: inv.id });
    const people = await tx.user.findMany({
      where: { status: "active", id: { not: user.userId }, roles: { some: { role: { key: "finance" } } } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    const told = people.length
      ? people
      : await tx.user.findMany({
          where: { status: "active", id: { not: user.userId }, roles: { some: { role: { key: "owner" } } } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
    for (const p of told) {
      await notify(
        tx,
        {
          userId: p.id,
          type: "task.assigned",
          title: `Payment slip for ${inv.number}`,
          body: `${inv.company.name}: ${user.name} filed the client's payment slip${text ? ` — ${text}` : ""}. Check it and record the payment.`,
          link: `/finance/invoices/${inv.id}`,
        },
        now,
      );
    }
    if (told[0]) {
      const cal = await loadCalendar(tx);
      await createSystemTask(tx, {
        sourceKey: `invoice:${inv.id}:slip:${fileId}`,
        source: "finance",
        title: `Check the payment slip for ${inv.number} and record the payment`,
        ownerId: told[0].id,
        dueAt: endOfDay(toDateKey(addWorkingDays(now, 1, cal), TIME_ZONE), cal),
        priority: "high",
        relatedEntityType: ENTITY,
        relatedEntityId: inv.id,
        link: `/finance/invoices/${inv.id}`,
      });
    }
    await writeAudit(tx, {
      actor,
      action: "invoice.payment_slip",
      entityType: ENTITY,
      entityId: inv.id,
      after: { fileId, note: text, financeTold: told.length },
    });
    return { fileId, number: inv.number };
  });
}

/**
 * E-85: an invoice to print or save — the issued PDF exactly as the client got it, or for a draft a preview marked
 * "Draft invoice" with no number. Nothing is stored or changed. Finance, and the salesperson of the deal.
 */
export async function invoicePrintPdf(
  actor: Actor,
  id: string,
  now: Date = new Date(),
): Promise<{ fileName: string; bytes: Buffer }> {
  const ctx = { action: "invoice.print", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  const inv = await prisma.invoice.findUnique({
    where: { id },
    include: { lines: { orderBy: { sortOrder: "asc" } }, company: true },
  });
  const allowed =
    inv &&
    (hasArea(user, "finance", "limited") || (hasArea(user, "crm", "limited") && (await ownDeal(user, inv.dealId))));
  if (!inv || !allowed) throw new NotFoundError("Invoice not found.");
  if (inv.status === "void") throw new ValidationError("This invoice is void.");
  if (inv.fileId) {
    const file = await readStoredFile(actor, inv.fileId);
    return { fileName: file.name, bytes: file.bytes };
  }
  const today = toDateKey(now, TIME_ZONE);
  const bytes = await pdfFor(
    { ...inv, number: inv.number ?? "DRAFT", issueDate: inv.issueDate ?? dateOnly(today) },
    inv.company,
    inv.number ? "Invoice" : "Draft invoice",
  );
  return {
    fileName: documentName({
      date: today,
      party: inv.company.name,
      docType: inv.number ? `Invoice ${inv.number}` : "Draft invoice",
      version: "0.1",
      extension: "pdf",
    }),
    bytes,
  };
}

/** The slips filed against an invoice, for Finance's invoice page. */
export async function paymentSlips(actor: Actor, invoiceId: string) {
  await requireFinance(actor, "invoice.payment_slips", invoiceId);
  return prisma.storedFile.findMany({
    where: { relatedEntityType: SLIP, relatedEntityId: invoiceId },
    orderBy: { createdAt: "asc" },
    select: { id: true, fileName: true, createdAt: true, uploadedBy: { select: { name: true } } },
  });
}

/**
 * E-80 (owner's choice, 2026-12-02): the salesperson who won the deal issues its instalment invoices — the INV
 * number, the PDF and the email to the client — exactly as the draft was made from the payment terms. Changing a
 * draft stays with Finance. Finance is told at once and confirms the money when it arrives: only Finance
 * records payments (P-4). Like Finance's approval, it needs a session signed in with two-factor (E-87).
 */
export async function issueDealInvoice(actor: Actor, id: string, version: number, now: Date = new Date()) {
  const ctx = { action: "invoice.issue", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  requireStepUp(user, now);
  const inv = await prisma.invoice.findUnique({ where: { id } });
  const deal = inv && inv.kind !== "recurring" ? await ownDeal(user, inv.dealId) : null;
  if (!inv || !deal) throw new NotFoundError("Invoice not found.");
  if (!ISSUABLE.includes(inv.status))
    throw new ValidationError(`This invoice is already ${inv.status.replace("_", " ")}.`);
  if (waitsForGoLive(inv, toDateKey(now, TIME_ZONE)))
    throw new ValidationError(
      plannedIssue(inv)
        ? `This instalment is planned to be issued on ${plannedIssue(inv)}.`
        : "This instalment is billed when the client accepts go-live. Set its issue date to bill it on a day of your choosing.",
    );
  if (keyOf(inv.dueDate) < toDateKey(now, TIME_ZONE))
    throw new ValidationError("The due date is before today — ask Finance to change it first.", {
      dueDate: "Today or later",
    });
  const numbered = await numberInvoice(actor, user, inv, version, now);
  const sent = await deliverInvoice(actor, user, id, numbered.version, now);
  // "Sent to the finance department": every Finance person is told, and one of them gets the task to confirm the money.
  await prisma.$transaction(async (tx) => {
    const finance = await tx.user.findMany({
      where: { status: "active", id: { not: user.userId }, roles: { some: { role: { key: "finance" } } } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    const people = finance.length
      ? finance
      : await tx.user.findMany({
          where: { status: "active", id: { not: user.userId }, roles: { some: { role: { key: "owner" } } } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
    const company = await tx.company.findUnique({ where: { id: inv.companyId }, select: { name: true } });
    const what = `${numbered.number} · ${company?.name ?? ""} · ${numbered.currency} ${numbered.total.toFixed(2)}`;
    for (const p of people) {
      await notify(
        tx,
        {
          userId: p.id,
          type: "task.assigned",
          title: `Invoice issued by ${user.name}`,
          body: `${what} (${deal.number}). Record the payment when it arrives.`,
          link: `/finance/invoices/${id}`,
        },
        now,
      );
    }
    if (people[0]) {
      const cal = await loadCalendar(tx);
      await createSystemTask(tx, {
        sourceKey: `invoice:${id}:confirm-payment`,
        source: "finance",
        title: `Confirm the payment of invoice ${numbered.number} when it arrives`,
        ownerId: people[0].id,
        dueAt: endOfDay(keyOf(numbered.dueDate), cal),
        relatedEntityType: ENTITY,
        relatedEntityId: id,
        link: `/finance/invoices/${id}`,
      });
    }
    await writeAudit(tx, {
      actor,
      action: "invoice.issue",
      entityType: ENTITY,
      entityId: id,
      after: { number: numbered.number, dealId: deal.id, financeTold: people.length },
    });
  });
  return { number: numbered.number!, ...sent };
}

/**
 * E-89 (owner's request, 2026-12-02): the salesperson of a deal plans the day one of its draft instalment invoices is
 * issued — typically the go-live half, on the day the project ends. The issue date itself is still the day it is
 * issued (the gap-free numbers stay in date order); this plans it. On that day the invoice can be issued even if
 * go-live has not been accepted in the system, the salesperson gets a task for it, and the due date follows: the
 * planned day plus the usual payment days (Settings > Invoice terms). Amounts and lines stay with Finance (E-80).
 */
export async function planDealInvoiceIssue(
  actor: Actor,
  id: string,
  input: { issueOn: string; version: number },
  now: Date = new Date(),
) {
  const ctx = { action: "invoice.plan_issue", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  const inv = await prisma.invoice.findUnique({ where: { id } });
  const deal = inv && inv.kind !== "recurring" ? await ownDeal(user, inv.dealId) : null;
  if (!inv || !deal) throw new NotFoundError("Invoice not found.");
  if (!ISSUABLE.includes(inv.status)) throw new ValidationError("This invoice has already been issued.");
  if (!DATE.test(input.issueOn) || Number.isNaN(dateOnly(input.issueOn).getTime()))
    throw new ValidationError("Pick the day to issue it.", { issueOn: "Required" });
  if (input.issueOn < toDateKey(now, TIME_ZONE))
    throw new ValidationError("The issue date can't be in the past.", { issueOn: "Today or later" });
  const [settings, cal, opp] = await Promise.all([
    getSetting(prisma, "finance.invoicing"),
    loadCalendar(),
    prisma.opportunity.findUnique({ where: { id: deal.opportunityId }, select: { ownerId: true } }),
  ]);
  const dueKey = addDaysToKey(input.issueOn, settings.defaultDueDays);
  const before = { issueOn: plannedIssue(inv), dueDate: keyOf(inv.dueDate) };
  return prisma.$transaction(async (tx) => {
    const res = await tx.invoice.updateMany({
      where: { id, version: input.version, status: { in: ISSUABLE } },
      data: {
        dueDate: dateOnly(dueKey),
        nextAction: `${ISSUE_ON}${input.issueOn}`,
        nextActionDueAt: endOfDay(input.issueOn, cal),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError();
    // One reminder per invoice, moved with the plan.
    const sourceKey = `invoice:${id}:issue-on`;
    const title = `Issue invoice ${inv.scheduleLabel ?? ""} of ${deal.number} today`.replace(/s+/g, " ");
    const moved = await tx.task.updateMany({
      where: { sourceKey, status: { in: ["open", "in_progress"] } },
      data: { dueAt: endOfDay(input.issueOn, cal), title },
    });
    if (!moved.count)
      await createSystemTask(tx, {
        sourceKey,
        source: "crm",
        title,
        ownerId: opp?.ownerId ?? user.userId,
        dueAt: endOfDay(input.issueOn, cal),
        relatedEntityType: ENTITY,
        relatedEntityId: id,
        link: `/crm/opportunities/${deal.opportunityId}`,
        notifyOwner: false,
      });
    await writeAudit(tx, {
      actor,
      action: "invoice.plan_issue",
      entityType: ENTITY,
      entityId: id,
      before,
      after: { issueOn: input.issueOn, dueDate: dueKey },
      meta: { dealId: deal.id },
    });
    await emitEvent(tx, {
      type: "invoice.issue_planned",
      entityType: ENTITY,
      entityId: id,
      actor,
      payload: { dealId: deal.id, issueOn: input.issueOn, dueDate: dueKey },
    });
    return tx.invoice.findUniqueOrThrow({ where: { id } });
  });
}

/**
 * E-93: who a client document goes to by default — the project's primary contact, else the company's decision-maker
 * or first contact, else the company itself. The salesperson can change it before sending.
 */
export async function clientContactFor(
  companyId: string,
  opportunityId?: string | null,
): Promise<{ name: string | null; email: string | null; phone: string | null }> {
  const opp = opportunityId
    ? await prisma.opportunity.findUnique({ where: { id: opportunityId }, select: { primaryContactId: true } })
    : null;
  const pick = { name: true, email: true, whatsapp: true, phone: true } as const;
  const contact =
    (opp?.primaryContactId
      ? await prisma.contact.findFirst({ where: { id: opp.primaryContactId, deletedAt: null }, select: pick })
      : null) ??
    (await prisma.contact.findFirst({
      where: { companyId, deletedAt: null },
      orderBy: [{ isDecisionMaker: "desc" }, { createdAt: "asc" }],
      select: pick,
    }));
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { email: true, phone: true } });
  return {
    name: contact?.name ?? null,
    email: contact?.email ?? company?.email ?? null,
    phone: contact?.whatsapp ?? contact?.phone ?? company?.phone ?? null,
  };
}

/**
 * E-93 (owner's request, 2026-12-02): send an issued invoice to the client — by email with the PDF attached, or on
 * WhatsApp with a private, expiring link to it. Finance, or the salesperson of the deal. Who it went to is audited.
 */
export async function sendInvoiceToClient(
  actor: Actor,
  id: string,
  input: { channel: SendChannel; to: string },
  now: Date = new Date(),
) {
  const ctx = { action: "invoice.send_to_client", entityType: ENTITY, entityId: id };
  const user = await requireHuman(actor, ctx);
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { company: { select: { name: true } } } });
  const allowed =
    inv && (hasArea(user, "finance", "full") || (hasArea(user, "crm", "full") && (await ownDeal(user, inv.dealId))));
  if (!inv || !allowed) throw new NotFoundError("Invoice not found.");
  if (!inv.fileId || !inv.number) throw new ValidationError("Issue the invoice first — then it can be sent.");
  if (inv.status === "void") throw new ValidationError("This invoice is void.");
  const to = clientAddress(input.channel, input.to);
  const deal = inv.dealId
    ? await prisma.deal.findUnique({ where: { id: inv.dealId }, select: { opportunityId: true } })
    : null;
  const dear = (await clientContactFor(inv.companyId, deal?.opportunityId)).name ?? inv.company.name;
  const amount = `${inv.currency} ${inv.total.toFixed(2)}`;
  const due = keyOf(inv.dueDate);
  let waUrl: string | null = null;
  if (input.channel === "email") {
    const file = await readStoredFile(actor, inv.fileId);
    await configuredMailer()!.send({
      to,
      subject: `Invoice ${inv.number} from BIZmaster Solutions`,
      text: `Dear ${dear},

Please find invoice ${inv.number} for ${amount} attached, due on ${due}.

${inv.paymentInstructions ?? ""}

BIZmaster Solutions | More Scale. Less Complexity.`,
      attachments: [{ filename: file.name, content: file.bytes, contentType: file.type }],
    });
  } else {
    const { token, expires } = shareToken(inv.fileId, now);
    waUrl = whatsappLink(
      to,
      `Dear ${dear}, please find invoice ${inv.number} for ${amount} from BIZmaster Solutions, due on ${due}: ${shareUrl(token)} (the link works until ${expires.toISOString().slice(0, 10)}).`,
    );
  }
  await writeAudit(prisma, {
    actor,
    action: `invoice.send_${input.channel}`,
    entityType: ENTITY,
    entityId: id,
    after: { to },
  });
  return { channel: input.channel, to, waUrl, number: inv.number };
}

/** Discard a draft that was never approved (no number was used). */
export async function discardDraft(actor: Actor, id: string, reason: string, version: number) {
  await requireFinance(actor, "invoice.discard", id);
  if (reason.trim().length < 3) throw new ValidationError("Give a reason.", { reason: "Required" });
  return prisma.$transaction(async (tx) => {
    const res = await tx.invoice.updateMany({
      where: { id, version, status: { in: ["draft", "ready"] } },
      data: {
        status: "void",
        voidReason: reason.trim(),
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ConflictError("This draft changed or is no longer a draft.");
    await closeTasksFor(tx, ENTITY, id, "cancelled", new Date());
    await writeAudit(tx, { actor, action: "invoice.discard", entityType: ENTITY, entityId: id, meta: { reason } });
    return tx.invoice.findUniqueOrThrow({ where: { id } });
  });
}

/** Settle the invoice's status from its balance after a payment, credit or reversal. */
export async function settleStatus(tx: Tx, invoiceId: string, now: Date): Promise<Invoice> {
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  if (!["sent", "partly_paid", "overdue", "paid", "approved"].includes(inv.status)) return inv;
  const out = outstandingOf(inv);
  let status: InvoiceStatus;
  if (out.lte(0)) status = inv.amountPaid.gt(0) ? "paid" : "void";
  else if (keyOf(inv.dueDate) < toDateKey(now, TIME_ZONE)) status = "overdue";
  else if (inv.amountPaid.gt(0)) status = "partly_paid";
  else status = inv.status === "approved" ? "approved" : "sent";
  const settled = out.lte(0);
  const collectBy = inv.nextActionDueAt ?? endOfDay(keyOf(inv.dueDate), await loadCalendar(tx));
  const updated = await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      status,
      ...(settled
        ? { nextAction: null, nextActionDueAt: null }
        : {
            nextAction: `Collect the balance of ${inv.number} (${inv.currency} ${out.toFixed(2)})`,
            nextActionDueAt: collectBy,
          }),
      ...(status === "void" && inv.status !== "void" ? { voidReason: "Fully credited" } : {}),
      version: { increment: 1 },
    },
  });
  if (settled) await closeTasksFor(tx, ENTITY, invoiceId, "done", now);
  return updated;
}

/** FIN-S6: credit note against an issued invoice (gap-free CN number); a corrected invoice is a new draft. */
export async function createCreditNote(
  actor: Actor,
  invoiceId: string,
  input: { amount: string; reason: string },
  now: Date = new Date(),
) {
  const user = await requireFinance(actor, "invoice.credit_note", invoiceId);
  requireStepUp(user, now);
  if (!AMOUNT.test(input.amount) || dec(input.amount).lte(0))
    throw new ValidationError("Enter the credit amount.", { amount: "Above zero" });
  if (input.reason.trim().length < 5)
    throw new ValidationError("Explain why (at least 5 characters).", { reason: "Required" });
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: { company: true } });
  if (!inv) throw new NotFoundError("Invoice not found.");
  if (!["sent", "partly_paid", "overdue"].includes(inv.status))
    throw new ValidationError("Credit notes are issued against sent, unpaid invoices.");
  const out = outstandingOf(inv);
  if (dec(input.amount).gt(out))
    throw new ValidationError(`The credit can't exceed the balance of ${inv.currency} ${out.toFixed(2)}.`, {
      amount: "Too high",
    });
  await assertPeriodOpen(prisma, dateOnly(toDateKey(now, TIME_ZONE)));
  return prisma.$transaction(async (tx) => {
    const number = await allocateNumber(tx, "CN", now);
    // Rendered inside the transaction: the gap-free number exists only once it commits.
    const pdf = await renderInvoicePdf({
      docTitle: "Credit note",
      number,
      issueDate: toDateKey(now, TIME_ZONE),
      billTo: inv.company.name,
      billToLines: [inv.company.address, inv.company.email].filter((x): x is string => !!x),
      reference: `Against invoice ${inv.number}`,
      currency: inv.currency,
      lines: [
        { description: input.reason.trim(), quantity: "1", unitPrice: input.amount, tax: "0", lineTotal: input.amount },
      ],
      subtotal: input.amount,
      discountAmount: "0",
      taxTotal: "0",
      total: input.amount,
    });
    const cn = await tx.creditNote.create({
      data: {
        number,
        invoiceId,
        amount: dec(input.amount),
        currency: inv.currency,
        reason: input.reason.trim(),
        status: "approved",
        approvedById: user.userId,
        approvedAt: now,
        createdById: user.userId,
      },
    });
    await storeGeneratedFile(
      tx,
      user,
      {
        name: documentName({
          date: toDateKey(now, TIME_ZONE),
          party: inv.company.name,
          docType: `CreditNote ${number}`,
          version: "1.0",
          extension: "pdf",
        }),
        bytes: pdf,
        contentType: "application/pdf",
      },
      { entityType: "CreditNote", entityId: cn.id },
    );
    await tx.invoice.update({ where: { id: invoiceId }, data: { creditApplied: { increment: dec(input.amount) } } });
    const after = await settleStatus(tx, invoiceId, now);
    await writeAudit(tx, {
      actor,
      action: "invoice.credit_note",
      entityType: ENTITY,
      entityId: invoiceId,
      after: { creditNote: number, amount: input.amount, status: after.status },
      meta: { reason: input.reason },
    });
    return { creditNote: cn, invoice: after };
  });
}

/** FIN-S6: a corrected invoice starts as a copy of the original's lines. */
export async function duplicateInvoice(actor: Actor, id: string, now: Date = new Date()) {
  await requireFinance(actor, "invoice.duplicate", id);
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
  if (!inv) throw new NotFoundError("Invoice not found.");
  const settings = await getSetting(prisma, "finance.invoicing");
  const dueKey = addDaysToKey(toDateKey(now, TIME_ZONE), settings.defaultDueDays);
  return prisma.$transaction((tx) =>
    createInvoiceDraftTx(
      tx,
      actor,
      {
        companyId: inv.companyId,
        dealId: inv.dealId ?? undefined,
        projectId: inv.projectId ?? undefined,
        scheduleLabel: inv.scheduleLabel ?? undefined,
        // A corrected copy stays the same instalment.
        kind: inv.kind,
        dueDate: keyOf(inv.dueDate) < dueKey ? dueKey : keyOf(inv.dueDate),
        currency: inv.currency,
        fxRate: inv.currency === BASE_CURRENCY ? undefined : inv.fxRate.toString(),
        lines: inv.lines.map((l) => ({
          description: l.description,
          quantity: l.quantity.toString(),
          unitPrice: l.unitPrice.toString(),
          taxRateId: l.taxRateId ?? undefined,
        })),
        paymentInstructions: inv.paymentInstructions ?? undefined,
        notes: inv.number ? `Replaces invoice ${inv.number}.` : (inv.notes ?? undefined),
        ownerId: inv.ownerId,
      },
      now,
    ),
  );
}

/** FIN-02/06: voiding an issued, unpaid invoice and writing off a bad debt go to the Owner. */
export async function requestVoid(actor: Actor, id: string, reason: string, now: Date = new Date()) {
  await requireFinance(actor, "invoice.request_void", id);
  if (reason.trim().length < 5)
    throw new ValidationError("Explain why (at least 5 characters).", { reason: "Required" });
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { company: true } });
  if (!inv) throw new NotFoundError("Invoice not found.");
  if (!["approved", "sent", "overdue"].includes(inv.status) || inv.amountPaid.gt(0) || inv.creditApplied.gt(0)) {
    throw new ValidationError(
      "Only an issued invoice with no payments or credits can be voided — otherwise use a credit note.",
    );
  }
  if (inv.voidApprovalId) {
    const open = await prisma.approvalRequest.findUnique({ where: { id: inv.voidApprovalId } });
    if (open?.status === "pending") throw new ValidationError("A void request is already waiting for the Owner.");
  }
  const approval = await requestApproval(
    actor,
    {
      type: "invoice_void",
      subjectType: ENTITY,
      subjectId: id,
      title: `Void ${inv.number}: ${inv.company.name}`,
      reason: reason.trim(),
      amount: inv.total.toFixed(2),
      currency: inv.currency,
      fxRate: inv.fxRate.toString(),
    },
    now,
  );
  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({
      where: { id },
      data: { voidApprovalId: approval.id, voidReason: reason.trim(), version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actor,
      action: "invoice.request_void",
      entityType: ENTITY,
      entityId: id,
      meta: { approvalId: approval.id, reason },
    });
  });
  return approval;
}

export async function requestWriteOff(actor: Actor, id: string, reason: string, now: Date = new Date()) {
  await requireFinance(actor, "invoice.request_write_off", id);
  if (reason.trim().length < 5)
    throw new ValidationError("Explain why (at least 5 characters).", { reason: "Required" });
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { company: true } });
  if (!inv) throw new NotFoundError("Invoice not found.");
  if (!COLLECTIBLE.includes(inv.status)) throw new ValidationError("Only an unpaid, sent invoice can be written off.");
  const out = outstandingOf(inv);
  const approval = await requestApproval(
    actor,
    {
      type: "write_off",
      subjectType: ENTITY,
      subjectId: id,
      title: `Write off ${inv.number}: ${inv.company.name}`,
      reason: reason.trim(),
      amount: out.toFixed(2),
      currency: inv.currency,
      fxRate: inv.fxRate.toString(),
    },
    now,
  );
  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({
      where: { id },
      data: { voidApprovalId: approval.id, voidReason: reason.trim(), version: { increment: 1 } },
    });
    await writeAudit(tx, {
      actor,
      action: "invoice.request_write_off",
      entityType: ENTITY,
      entityId: id,
      meta: { approvalId: approval.id, outstanding: out.toString(), reason },
    });
  });
  return approval;
}

/** Approval outcome (subject-decision registry): void or write-off is applied only when the Owner approves. */
export async function applyInvoiceDecision(
  tx: Tx,
  invoiceId: string,
  approved: boolean,
  approvalId: string,
  now: Date,
) {
  const approval = await tx.approvalRequest.findUnique({ where: { id: approvalId } });
  const inv = await tx.invoice.findUnique({ where: { id: invoiceId } });
  if (!approval || !inv || inv.voidApprovalId !== approvalId) return;
  if (!approved) {
    await tx.invoice.update({
      where: { id: invoiceId },
      data: { voidApprovalId: null, voidReason: null, version: { increment: 1 } },
    });
    return;
  }
  if (
    approval.type === "invoice_void" &&
    ["approved", "sent", "overdue"].includes(inv.status) &&
    inv.amountPaid.isZero()
  ) {
    await tx.invoice.update({
      where: { id: invoiceId },
      data: { status: "void", nextAction: null, nextActionDueAt: null, version: { increment: 1 } },
    });
  } else if (approval.type === "write_off" && COLLECTIBLE.includes(inv.status)) {
    await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        status: "written_off",
        writtenOffAt: now,
        nextAction: null,
        nextActionDueAt: null,
        version: { increment: 1 },
      },
    });
  } else {
    return;
  }
  await closeTasksFor(tx, ENTITY, invoiceId, "cancelled", now);
  await writeAudit(tx, {
    actor: null,
    action: approval.type === "write_off" ? "invoice.written_off" : "invoice.void",
    entityType: ENTITY,
    entityId: invoiceId,
    meta: { approvalId },
  });
}

// ─── Reminders (FIN-04, FIN-S2) ──────────────────────────────────────────────

function reminderText(step: number, number: string, client: string, days: number) {
  if (step < 0) return `Remind ${client}: invoice ${number} is due in ${-step} days`;
  if (step === 0) return `Invoice ${number} (${client}) is due today — confirm payment`;
  return `Chase ${client}: invoice ${number} is ${days} days overdue`;
}

export async function runInvoiceReminders(
  now: Date = new Date(),
): Promise<{ overdue: number; tasks: number; escalated: number; emailed: number }> {
  const today = toDateKey(now, TIME_ZONE);
  const cal = await loadCalendar();
  const settings = await getSetting(prisma, "finance.reminders");
  const mailer = configuredMailer();
  const invoices = await prisma.invoice.findMany({
    where: { status: { in: COLLECTIBLE } },
    include: { company: { select: { name: true } } },
  });
  let overdue = 0;
  let tasks = 0;
  let escalated = 0;
  let emailed = 0;
  for (const inv of invoices) {
    const out = outstandingOf(inv);
    if (out.lte(0)) continue;
    const days = daysBetween(keyOf(inv.dueDate), today);
    const reached = REMINDER_STEPS.filter(
      (s) => days >= s && (inv.lastReminderStep === null || s > inv.lastReminderStep),
    );
    const becomesOverdue = days > 0 && inv.status !== "overdue";
    if (!reached.length && !becomesOverdue) continue;
    const step = reached.length ? reached[reached.length - 1] : null;
    await prisma.$transaction(async (tx) => {
      if (becomesOverdue) {
        await tx.invoice.update({ where: { id: inv.id }, data: { status: "overdue" } });
        await emitEvent(tx, {
          type: "invoice.overdue",
          entityType: ENTITY,
          entityId: inv.id,
          actor: null,
          payload: { number: inv.number, companyId: inv.companyId, days },
        });
        overdue++;
      }
      if (step === null) return;
      const dueAt = addWorkingDays(now, step < 0 ? 1 : 0.5, cal);
      const title = reminderText(step, inv.number!, inv.company.name, days);
      const autoEmail = step === REMINDER_STEPS[0] && settings.autoSendFirstReminder && !!mailer;
      const task = await createSystemTask(tx, {
        sourceKey: `invoice:${inv.id}:reminder:${step}`,
        source: "finance",
        title: autoEmail ? `${title} (reminder emailed)` : title,
        ownerId: inv.ownerId,
        dueAt,
        priority: step >= 14 ? "high" : "normal",
        type: "follow_up",
        relatedEntityType: ENTITY,
        relatedEntityId: inv.id,
        link: `/finance/invoices/${inv.id}`,
        notes: `Balance ${inv.currency} ${out.toFixed(2)}`,
      });
      if (task) tasks++;
      if (step === 30) {
        const owners = await tx.user.findMany({
          where: { status: "active", roles: { some: { role: { key: "owner" } } } },
          select: { id: true },
        });
        for (const o of owners) {
          await createSystemTask(tx, {
            sourceKey: `invoice:${inv.id}:escalate:${o.id}`,
            source: "finance",
            title: `Escalated: ${inv.number} (${inv.company.name}) is 30 days overdue`,
            ownerId: o.id,
            dueAt,
            priority: "urgent",
            relatedEntityType: ENTITY,
            relatedEntityId: inv.id,
            link: `/finance/invoices/${inv.id}`,
            notifyOwner: false,
          });
          await notify(tx, {
            userId: o.id,
            type: "task.escalated",
            title: "Invoice 30 days overdue",
            body: `${inv.number} — ${inv.company.name}, ${inv.currency} ${out.toFixed(2)} outstanding.`,
            link: `/finance/invoices/${inv.id}`,
            priority: "high",
          });
        }
        escalated++;
      }
      await tx.invoice.update({
        where: { id: inv.id },
        data: {
          lastReminderStep: step,
          remindersSent: { increment: 1 },
          nextAction: title.slice(0, 200),
          nextActionDueAt: dueAt,
        },
      });
      await writeAudit(tx, {
        actor: null,
        action: "invoice.reminder",
        entityType: ENTITY,
        entityId: inv.id,
        meta: { step, days, autoEmail },
      });
    });
    if (step === REMINDER_STEPS[0] && settings.autoSendFirstReminder && mailer) {
      const to = await recipientFor(inv);
      if (to) {
        await mailer.send({
          to: to.email,
          subject: `Reminder: invoice ${inv.number} is due on ${keyOf(inv.dueDate)}`,
          text: `Dear ${to.name},\n\nA friendly reminder that invoice ${inv.number} (${inv.currency} ${out.toFixed(2)}) is due on ${keyOf(inv.dueDate)}.\n\n${inv.paymentInstructions ?? ""}\n\nBIZmaster Solutions`,
        });
        emailed++;
      }
    }
  }
  return { overdue, tasks, escalated, emailed };
}

// ─── Client-billable renewals (REN-06, REN-S11) ──────────────────────────────

/** At 60 days: an invoice draft to the client; at 7 days still unpaid: escalate (pay on behalf or suspend?). */
export async function runClientRenewalBilling(
  now: Date = new Date(),
): Promise<{ drafts: number; escalations: number }> {
  const today = toDateKey(now, TIME_ZONE);
  const items = await prisma.renewalItem.findMany({
    where: {
      deletedAt: null,
      ownership: "client_billable",
      clientCompanyId: { not: null },
      status: { notIn: ["cancelled", "draft"] },
      renewalDate: { lte: dateOnly(addDaysToKey(today, 60)) },
    },
  });
  let drafts = 0;
  let escalations = 0;
  const system = { kind: "system", job: "renewals-client-billing" } as const;
  for (const r of items) {
    const cycleKey = keyOf(r.renewalDate);
    const existing = await prisma.invoice.findFirst({
      where: { renewalId: r.id, scheduleLabel: { endsWith: cycleKey } },
    });
    if (!existing) {
      // Two weeks before the provider renews, but give the client at least a week — never after the renewal date.
      let dueKey = addDaysToKey(cycleKey, -14);
      if (dueKey < addDaysToKey(today, 7)) dueKey = addDaysToKey(today, 7);
      if (dueKey > cycleKey) dueKey = cycleKey < today ? today : cycleKey;
      await prisma.$transaction(async (tx) => {
        await createInvoiceDraftTx(
          tx,
          system,
          {
            companyId: r.clientCompanyId!,
            renewalId: r.id,
            scheduleLabel: `Renewal ${cycleKey}`,
            dueDate: dueKey,
            currency: r.currency,
            fxRate: r.currency === BASE_CURRENCY ? undefined : r.fxRate.toString(),
            lines: [
              {
                description: `${r.name} — ${r.provider} renewal (${r.billingCycle.replace("_", " ")}, from ${cycleKey})`,
                quantity: "1",
                unitPrice: r.cost.toFixed(2),
              },
            ],
            notes: "The renewal is paid to the provider only after this invoice is settled.",
            ownerId: r.ownerId ?? undefined,
          },
          now,
        );
      });
      drafts++;
      continue;
    }
    const unpaid = !["paid", "void", "written_off"].includes(existing.status);
    if (unpaid && cycleKey <= addDaysToKey(today, 7)) {
      const client = await prisma.company.findUnique({
        where: { id: r.clientCompanyId! },
        select: { name: true, accountManagerId: true },
      });
      const owners = await prisma.user.findMany({
        where: { status: "active", roles: { some: { role: { key: "owner" } } } },
        select: { id: true },
      });
      const people = [
        ...new Set([client?.accountManagerId, r.ownerId, ...owners.map((o) => o.id)].filter((x): x is string => !!x)),
      ];
      const cal = await loadCalendar();
      let created = false;
      await prisma.$transaction(async (tx) => {
        for (const userId of people) {
          const t = await createSystemTask(tx, {
            sourceKey: `renewal:${r.id}:${cycleKey}:client-unpaid:${userId}`,
            source: "renewals",
            title: `Decide: ${client?.name ?? "client"} hasn't paid for ${r.name} — pay on their behalf or suspend? (renews ${cycleKey})`,
            ownerId: userId,
            dueAt: addWorkingDays(now, 0.5, cal),
            priority: "urgent",
            relatedEntityType: "RenewalItem",
            relatedEntityId: r.id,
            link: `/renewals/${r.id}`,
          });
          created ||= !!t;
        }
        if (created)
          await writeAudit(tx, {
            actor: null,
            action: "renewal.client_unpaid_escalation",
            entityType: "RenewalItem",
            entityId: r.id,
            meta: { invoiceId: existing.id, cycle: cycleKey },
          });
      });
      if (created) escalations++;
    }
  }
  return { drafts, escalations };
}

// ─── Queries ─────────────────────────────────────────────────────────────────

export type InvoiceView = "all" | "draft" | "outstanding" | "overdue" | "paid" | "closed";

export async function listInvoices(actor: Actor, filter: { view?: InvoiceView; q?: string; companyId?: string } = {}) {
  await requireFinance(actor, "invoice.list");
  const q = filter.q?.trim();
  const byView: Record<InvoiceView, Prisma.InvoiceWhereInput> = {
    all: {},
    draft: { status: { in: ["draft", "ready"] } },
    outstanding: { status: { in: ["approved", ...COLLECTIBLE] } },
    overdue: { status: "overdue" },
    paid: { status: "paid" },
    closed: { status: { in: ["void", "written_off"] } },
  };
  return prisma.invoice.findMany({
    where: {
      ...byView[filter.view ?? "all"],
      ...(filter.companyId ? { companyId: filter.companyId } : {}),
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" } },
              { company: { name: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    include: { company: { select: { id: true, name: true } }, owner: { select: { name: true } } },
    orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
    take: 500,
  });
}

export async function getInvoice(actor: Actor, id: string) {
  await requireFinance(actor, "invoice.view", id);
  const inv = await prisma.invoice.findUnique({
    where: { id },
    include: {
      company: { include: { contacts: { where: { deletedAt: null }, orderBy: { isDecisionMaker: "desc" } } } },
      owner: { select: { id: true, name: true } },
      lines: { orderBy: { sortOrder: "asc" } },
      allocations: { include: { payment: true }, orderBy: { createdAt: "asc" } },
      creditNotes: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!inv) throw new NotFoundError("Invoice not found.");
  const [approval, tasks, creditFiles] = await Promise.all([
    inv.voidApprovalId ? prisma.approvalRequest.findUnique({ where: { id: inv.voidApprovalId } }) : null,
    prisma.task.findMany({
      where: { relatedEntityType: ENTITY, relatedEntityId: id },
      orderBy: { createdAt: "desc" },
      include: { owner: { select: { name: true } } },
    }),
    prisma.storedFile.findMany({
      where: { relatedEntityType: "CreditNote", relatedEntityId: { in: inv.creditNotes.map((c) => c.id) } },
      select: { id: true, relatedEntityId: true, fileName: true },
    }),
  ]);
  return { invoice: inv, outstanding: outstandingOf(inv), approval, tasks, creditFiles };
}

/** FIN-01 aging buckets (days past due) and customer balances, in LKR. */
export async function receivables(actor: Actor, now: Date = new Date()) {
  await requireFinance(actor, "invoice.aging");
  const today = toDateKey(now, TIME_ZONE);
  const open = await prisma.invoice.findMany({
    where: { status: { in: ["approved", ...COLLECTIBLE] } },
    include: { company: { select: { id: true, name: true } } },
  });
  const buckets = { notDue: dec(0), d0_30: dec(0), d31_60: dec(0), d61_90: dec(0), d90: dec(0) };
  const byCompany = new Map<
    string,
    {
      id: string;
      name: string;
      outstanding: Prisma.Decimal;
      overdue: Prisma.Decimal;
      credit: Prisma.Decimal;
      invoices: number;
    }
  >();
  for (const i of open) {
    const lkr = outstandingOf(i).times(i.fxRate);
    const days = daysBetween(keyOf(i.dueDate), today);
    if (days <= 0) buckets.notDue = buckets.notDue.plus(lkr);
    else if (days <= 30) buckets.d0_30 = buckets.d0_30.plus(lkr);
    else if (days <= 60) buckets.d31_60 = buckets.d31_60.plus(lkr);
    else if (days <= 90) buckets.d61_90 = buckets.d61_90.plus(lkr);
    else buckets.d90 = buckets.d90.plus(lkr);
    const c = byCompany.get(i.companyId) ?? {
      id: i.companyId,
      name: i.company.name,
      outstanding: dec(0),
      overdue: dec(0),
      credit: dec(0),
      invoices: 0,
    };
    c.outstanding = c.outstanding.plus(lkr);
    if (days > 0) c.overdue = c.overdue.plus(lkr);
    c.invoices++;
    byCompany.set(i.companyId, c);
  }
  const credits = await prisma.payment.groupBy({
    by: ["companyId"],
    where: { unallocated: { gt: 0 }, status: { not: "bounced" } },
    _sum: { unallocated: true },
  });
  for (const cr of credits) {
    const c = byCompany.get(cr.companyId);
    if (c) c.credit = cr._sum.unallocated ?? dec(0);
  }
  const fmt = (d: Prisma.Decimal) => roundMoney(d).toFixed(2);
  return {
    buckets: {
      notDue: fmt(buckets.notDue),
      d0_30: fmt(buckets.d0_30),
      d31_60: fmt(buckets.d31_60),
      d61_90: fmt(buckets.d61_90),
      d90: fmt(buckets.d90),
    },
    customers: [...byCompany.values()]
      .sort((a, b) => b.overdue.comparedTo(a.overdue) || b.outstanding.comparedTo(a.outstanding))
      .map((c) => ({ ...c, outstanding: fmt(c.outstanding), overdue: fmt(c.overdue), credit: fmt(c.credit) })),
  };
}

export async function invoiceFormOptions(actor: Actor) {
  await requireFinance(actor, "invoice.options");
  const [companies, taxRates, catalog, settings] = await Promise.all([
    prisma.company.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, isClient: true },
      orderBy: [{ isClient: "desc" }, { name: "asc" }],
      take: 1000,
    }),
    prisma.taxRate.findMany({ where: { active: true, appliesTo: "sales" }, orderBy: { name: "asc" } }),
    prisma.serviceCatalogItem.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
    getSetting(prisma, "finance.invoicing"),
  ]);
  return { companies, taxRates, catalog, settings };
}

export function assertFinanceRole(user: UserActor) {
  if (!user.isOwner && !user.roleKeys.includes("finance"))
    throw new ForbiddenError("Only Finance or an Owner can do this (P-4).");
}
