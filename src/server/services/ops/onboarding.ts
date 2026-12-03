/**
 * Deal won → onboard (OPS-01, OPS-S1, OPS-S2) and deal cancelled (OPS-S9).
 *
 * Runs as the `deal.won` handler, in the dispatcher's single transaction:
 *  1. the company becomes a client (once — an existing client is reused)
 *  2. the client folder tree is queued for Drive (05 Clients/<Client>/…) and the contract linked
 *  3. an onboarding project from the template matching the services sold (default otherwise)
 *  4. invoice drafts from the payment schedule — the go-live part is tied to the go-live milestone
 *  5. client-billable renewal drafts for recurring lines (hosting, domain, SaaS, AMC)
 *  6. notifications to the PM, Finance and the Owner; a welcome email draft for the account manager
 * Nothing is sent and no invoice is approved here — people do that (P-4).
 */
import type { DomainEvent } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import { opportunityScope } from "@/server/policies/crm-scope";
import type { Actor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { loadCalendar } from "@/server/services/calendar";
import { notify } from "@/server/services/notifications";
import { getSetting } from "@/server/services/settings";
import { closeTasksFor, createSystemTask } from "@/server/services/tasks";
import { createInvoiceDraftTx } from "@/server/services/finance/invoices";
import { createProjectTx } from "@/server/services/ops/projects";
import type { PaymentScheduleItem } from "@/server/services/crm/pipeline";
import { BASE_CURRENCY, TIME_ZONE } from "@/config/brand";
import { instalmentKind } from "@/lib/command";
import { roundMoney } from "@/lib/money";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, addWorkingDays, toDateKey } from "@/lib/workdays";

const SYSTEM = { kind: "system", job: "onboarding" } as const;
export const CLIENT_SUBFOLDERS = ["Contracts", "Approvals", "Service history"] as const;
export const ONBOARDING_ITEMS = [
  { key: "welcome", label: "Welcome the client (email reviewed and sent by the account manager)" },
  { key: "requirements", label: "Collect requirements and materials" },
  { key: "access", label: "Access and setup — record credential references only, never passwords" },
  { key: "kickoff", label: "Hold the kickoff meeting" },
] as const;

const CYCLE_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, annual: 12, multi_year: 24 };

function addMonthsKey(key: string, months: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** DOC-01: the client folder tree, queued for the Drive sync (Drive itself is connected in M8). */
async function queueClientFolders(tx: Tx, companyId: string, companyName: string, ownerId: string) {
  const root = `05 Clients/${companyName}`;
  const existing = await tx.documentLink.findFirst({
    where: { linkedEntityType: "Company", linkedEntityId: companyId, docType: "folder", title: root },
  });
  if (existing) return false;
  for (const title of [root, ...CLIENT_SUBFOLDERS.map((s) => `${root}/${s}`)]) {
    await tx.documentLink.create({
      data: {
        title,
        category: 5,
        docType: "folder",
        ownerId,
        linkedEntityType: "Company",
        linkedEntityId: companyId,
        syncStatus: "queued",
      },
    });
  }
  return true;
}

export async function onboardDeal(tx: Tx, e: DomainEvent, now: Date = new Date()) {
  const deal = await tx.deal.findUnique({
    where: { id: e.entityId },
    include: { lines: true, opportunity: { include: { company: true } } },
  });
  if (!deal || deal.cancelledAt) return;
  // Idempotent: a retried event must not onboard twice.
  if (await tx.project.findFirst({ where: { dealId: deal.id } })) return;
  const opp = deal.opportunity;
  const company = opp.company;
  const cal = await loadCalendar(tx);
  const today = toDateKey(now, TIME_ZONE);

  // 1. Client (OPS-S2: an existing client is reused).
  let client = await tx.client.findUnique({ where: { companyId: company.id } });
  const newClient = !client;
  if (!client) {
    client = await tx.client.create({
      data: { companyId: company.id, status: "onboarding", accountManagerId: company.accountManagerId ?? opp.ownerId },
    });
    for (const [i, item] of ONBOARDING_ITEMS.entries())
      await tx.onboardingChecklistItem.create({
        data: { clientId: client.id, key: item.key, label: item.label, sortOrder: i },
      });
  }
  if (!company.isClient)
    await tx.company.update({
      where: { id: company.id },
      data: { isClient: true, accountManagerId: company.accountManagerId ?? client.accountManagerId },
    });

  // 2. Folders + contract link.
  const foldersQueued = await queueClientFolders(tx, company.id, company.name, client.accountManagerId);
  if (deal.contractFileId || deal.contractUrl) {
    await tx.documentLink.create({
      data: {
        title: `Contract ${deal.number}`,
        category: 5,
        docType: "Contract",
        url: deal.contractUrl,
        fileId: deal.contractFileId,
        ownerId: client.accountManagerId,
        linkedEntityType: "Deal",
        linkedEntityId: deal.id,
        syncStatus: "queued",
      },
    });
  }

  // 3. Project from the matching template.
  const serviceKeys = await tx.serviceCatalogItem.findMany({
    where: { id: { in: deal.lines.map((l) => l.catalogItemId).filter((x): x is string => !!x) } },
    select: { key: true, templateKey: true },
  });
  const templateKey = serviceKeys.find((s) => s.templateKey)?.templateKey;
  const template =
    (templateKey && (await tx.projectTemplate.findFirst({ where: { key: templateKey, active: true } }))) ||
    (await tx.projectTemplate.findFirst({ where: { isDefault: true, active: true } }));
  if (!template) throw new ValidationError("No active project template — add one in Operations.");
  const project = await createProjectTx(
    tx,
    SYSTEM,
    {
      clientId: client.id,
      name: `${company.name} — ${opp.title}`,
      pmId: client.accountManagerId,
      templateId: template.id,
      dealId: deal.id,
      startKey: today,
      businessUnitId: opp.businessUnitId,
    },
    now,
  );
  const goLive =
    project.milestones.find((m) => m.stage === "go_live") ?? project.milestones[project.milestones.length - 1];

  // 4. Invoice drafts from the payment schedule.
  const settings = await getSetting(tx, "finance.invoicing");
  const schedule = (deal.paymentSchedule as PaymentScheduleItem[]) ?? [];
  const invoiceIds: string[] = [];
  let allocated = roundMoney(0);
  for (const [i, s] of schedule.entries()) {
    const last = i === schedule.length - 1;
    // The last instalment takes the rounding remainder so the parts add up exactly.
    const amount = last
      ? roundMoney(deal.finalValue.minus(allocated))
      : roundMoney(deal.finalValue.times(s.pct).dividedBy(100));
    allocated = allocated.plus(amount);
    const dueKey =
      s.trigger === "on_golive" && goLive
        ? addDaysToKey(goLive.dueDate.toISOString().slice(0, 10), settings.defaultDueDays)
        : s.trigger === "net_days"
          ? addDaysToKey(today, s.days ?? 30)
          : addDaysToKey(today, settings.defaultDueDays);
    const inv = await createInvoiceDraftTx(
      tx,
      SYSTEM,
      {
        companyId: company.id,
        dealId: deal.id,
        projectId: project.id,
        milestoneId: s.trigger === "on_golive" && goLive ? goLive.id : undefined,
        scheduleLabel: s.label,
        kind: instalmentKind(i, schedule.length),
        dueDate: dueKey,
        currency: deal.currency,
        fxRate: deal.currency === BASE_CURRENCY ? undefined : deal.fxRate.toString(),
        lines: [{ description: `${opp.title} — ${s.label}`, quantity: "1", unitPrice: amount.toFixed(2) }],
        notes: `Deal ${deal.number}${s.trigger === "on_golive" ? " — billed when the client accepts go-live" : ""}.`,
        ownerId: client.accountManagerId,
      },
      now,
    );
    invoiceIds.push(inv.id);
    if (s.trigger === "on_golive" && goLive)
      await tx.milestone.update({
        where: { id: goLive.id },
        data: { invoiceId: inv.id, billable: true, amount, currency: deal.currency },
      });
  }

  // 5. Client-billable renewal drafts for recurring services.
  const renewalIds: string[] = [];
  for (const l of deal.lines.filter((x) => x.isRecurring && x.recurringKind)) {
    const months = CYCLE_MONTHS[l.billingCycle ?? "annual"] ?? 12;
    const r = await tx.renewalItem.create({
      data: {
        kind: l.recurringKind!,
        name: `${company.name} — ${l.description}`.slice(0, 160),
        provider: "To confirm",
        ownership: "client_billable",
        clientCompanyId: company.id,
        cost: l.unitPrice,
        currency: deal.currency,
        fxRate: deal.fxRate,
        billingCycle: l.billingCycle ?? "annual",
        renewalDate: dateOnly(addMonthsKey(today, months)),
        reminderOffsets: [90, 60, 30, 7],
        status: "draft",
        ownerId: client.accountManagerId,
        nextAction: "Confirm the provider, plan and cost, then activate",
        nextActionDueAt: addWorkingDays(now, 3, cal),
        notes: `From deal ${deal.number} (client price ${deal.currency} ${l.unitPrice.toFixed(2)}).`,
      },
    });
    renewalIds.push(r.id);
  }

  // 6. Notifications + welcome email draft.
  const finance = await tx.user.findMany({
    where: { status: "active", roles: { some: { role: { key: { in: ["finance", "owner"] } } } } },
    select: { id: true },
  });
  const people = new Set([project.pmId, ...finance.map((f) => f.id)]);
  for (const userId of people) {
    await notify(tx, {
      userId,
      type: "task.assigned",
      title: `Deal won: ${company.name}`,
      body: `${deal.number} — project ${project.number} started; ${invoiceIds.length} invoice draft${invoiceIds.length === 1 ? "" : "s"} to review.`,
      link: `/ops/projects/${project.id}`,
      priority: "high",
      eventId: e.id,
    });
  }
  const contact = opp.primaryContactId
    ? await tx.contact.findUnique({ where: { id: opp.primaryContactId } })
    : await tx.contact.findFirst({
        where: { companyId: company.id, deletedAt: null, email: { not: null } },
        orderBy: { isDecisionMaker: "desc" },
      });
  if (contact?.email) {
    await tx.emailDraft.create({
      data: {
        toEmail: contact.email,
        subject: `Welcome to BIZmaster Solutions — ${opp.title}`,
        body: `Dear ${contact.name},\n\nThank you for choosing BIZmaster Solutions. Your project ${project.number} has started and I am your account manager.\n\nNext we will confirm the requirements and agree a kickoff meeting.\n\nBIZmaster Solutions | More Scale. Less Complexity.`,
        ownerId: client.accountManagerId,
        relatedEntityType: "Client",
        relatedEntityId: client.id,
      },
    });
  }
  await createSystemTask(tx, {
    sourceKey: `client:${client.id}:welcome:${deal.id}`,
    source: "onboarding",
    title: `Review and send the welcome email to ${company.name}`,
    ownerId: client.accountManagerId,
    dueAt: addWorkingDays(now, 1, cal),
    relatedEntityType: "Client",
    relatedEntityId: client.id,
    link: `/ops/clients/${client.id}`,
    notifyOwner: false,
  });

  await writeAudit(tx, {
    actor: SYSTEM,
    action: "deal.onboarded",
    entityType: "Deal",
    entityId: deal.id,
    meta: {
      clientId: client.id,
      newClient,
      foldersQueued,
      projectId: project.id,
      invoiceIds,
      renewalIds,
      template: template.key,
    },
  });
}

/**
 * OPS-S9: a deal cancelled before delivery — project cancelled, renewal drafts
 * cancelled, never-approved invoice drafts discarded and issued unpaid ones sent
 * to the Owner for voiding (with approval). History is kept.
 */
export async function cancelDeal(actor: Actor, dealId: string, reason: string, now: Date = new Date()) {
  const ctx = { action: "deal.cancel", entityType: "Deal", entityId: dealId };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "crm", "full", ctx);
  if (!user.isOwner && !user.roleKeys.includes("sales"))
    throw new ForbiddenError("Only Sales or an Owner can cancel a deal.");
  if (reason.trim().length < 10)
    throw new ValidationError("Explain the cancellation (at least 10 characters).", { reason: "Required" });
  const deal = await prisma.deal.findFirst({
    where: { id: dealId, opportunity: opportunityScope(user) },
    include: { opportunity: { select: { companyId: true, title: true } } },
  });
  if (!deal) throw new NotFoundError("Deal not found.");
  if (deal.cancelledAt) throw new ValidationError("This deal is already cancelled.");
  const delivered = await prisma.project.findFirst({
    where: { dealId, stage: { in: ["support", "renewal", "closed"] } },
  });
  if (delivered)
    throw new ValidationError("This deal was already delivered — handle it with a credit note or a refund instead.");

  const issued = await prisma.$transaction(async (tx) => {
    await tx.deal.update({ where: { id: dealId }, data: { cancelledAt: now, cancelReason: reason.trim() } });
    const projects = await tx.project.findMany({ where: { dealId, stage: { notIn: ["closed", "cancelled"] } } });
    for (const p of projects) {
      await tx.project.update({
        where: { id: p.id },
        data: {
          stage: "cancelled",
          cancelledAt: now,
          cancelReason: reason.trim(),
          nextAction: null,
          nextActionDueAt: null,
          version: { increment: 1 },
        },
      });
      await tx.milestone.updateMany({
        where: { projectId: p.id, status: { in: ["planned", "in_progress"] } },
        data: { status: "done", nextAction: null, nextActionDueAt: null },
      });
      await closeTasksFor(tx, "Project", p.id, "cancelled", now);
    }
    const drafts = await tx.invoice.updateMany({
      where: { dealId, status: { in: ["draft", "ready"] } },
      data: {
        status: "void",
        voidReason: `Deal cancelled: ${reason.trim()}`.slice(0, 300),
        nextAction: null,
        nextActionDueAt: null,
      },
    });
    const renewals = await tx.renewalItem.updateMany({
      where: {
        clientCompanyId: deal.opportunity.companyId,
        notes: { contains: deal.number },
        status: { notIn: ["cancelled"] },
      },
      data: {
        status: "cancelled",
        cancelledAt: now,
        cancelledReason: `Deal ${deal.number} cancelled`,
        nextAction: null,
        nextActionDueAt: null,
      },
    });
    const issuedInvoices = await tx.invoice.findMany({
      where: { dealId, status: { in: ["approved", "sent", "overdue"] }, amountPaid: 0 },
    });
    await writeAudit(tx, {
      actor,
      action: "deal.cancel",
      entityType: "Deal",
      entityId: dealId,
      meta: {
        reason,
        projects: projects.length,
        draftsDiscarded: drafts.count,
        renewalsCancelled: renewals.count,
        issuedToVoid: issuedInvoices.length,
      },
    });
    await emitEvent(tx, {
      type: "deal.cancelled",
      entityType: "Deal",
      entityId: dealId,
      actor,
      payload: { companyId: deal.opportunity.companyId },
    });
    return issuedInvoices;
  });
  // Issued invoices need the Owner's approval to void (FIN-02).
  for (const inv of issued) {
    const approval = await requestApproval(
      actor,
      {
        type: "invoice_void",
        subjectType: "Invoice",
        subjectId: inv.id,
        title: `Void ${inv.number}: deal ${deal.number} cancelled`,
        reason: reason.trim(),
        amount: inv.total.toFixed(2),
        currency: inv.currency,
        fxRate: inv.fxRate.toString(),
      },
      now,
    );
    await prisma.invoice.update({
      where: { id: inv.id },
      data: { voidApprovalId: approval.id, voidReason: `Deal cancelled: ${reason.trim()}`.slice(0, 300) },
    });
  }
  return { voidRequests: issued.length };
}
