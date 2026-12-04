"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActivityType, OpportunityStage } from "@prisma/client";
import { checked, int, localDateTime, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { fileFromForm } from "@/server/services/files";
import {
  createCompany,
  createContact,
  mergeCompanies,
  updateCompany,
  updateContact,
} from "@/server/services/crm/companies";
import {
  StageBlockedError,
  createLead,
  logActivity,
  markLost,
  markWon,
  moveStage,
  reopenOpportunity,
  updateOpportunity,
} from "@/server/services/crm/pipeline";
import {
  createProposal,
  decideProposal,
  requestDiscountApproval,
  reviseProposal,
  sendProposal,
  sendProposalToClient,
  updateDraft,
} from "@/server/services/crm/proposals";
import {
  attachPaymentSlip,
  createDealInvoicesNow,
  issueDealInvoice,
  planDealInvoiceIssue,
  sendInvoiceToClient,
} from "@/server/services/finance/invoices";
import { dispatchFor } from "@/server/events/dispatcher";
import type { ActionState } from "@/lib/action-state";

/** Every ticked value of a checkbox group, in the order the options appear on screen. */
function ticked(fd: FormData, key: string): string[] {
  return fd
    .getAll(key)
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map((v) => v.trim());
}

const ROUTE = { routeKey: "crm.pipeline" };

function refresh(...paths: string[]) {
  for (const p of ["/crm", "/crm/opportunities", "/crm/leads", ...paths]) revalidatePath(p);
}

export async function createLeadAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      const result = await createLead(actor, {
        companyName: str(fd, "companyName"),
        contactName: str(fd, "contactName"),
        position: opt(fd, "position"),
        phone: opt(fd, "phone"),
        email: opt(fd, "email"),
        industry: opt(fd, "industry"),
        // Several may be ticked (E-54): the first, in list order, is the primary one.
        sourceKey: ticked(fd, "sourceKey")[0],
        extraSourceKeys: ticked(fd, "sourceKey").slice(1),
        referredBy: opt(fd, "referredBy"),
        requirement: opt(fd, "requirement"),
        ownerId: opt(fd, "ownerId"),
        businessUnitId: ticked(fd, "businessUnitId")[0],
        extraUnitIds: ticked(fd, "businessUnitId").slice(1),
        linkCompanyId: opt(fd, "linkCompanyId"),
        linkContactId: opt(fd, "linkContactId"),
        directContact: checked(fd, "directContact"),
      });
      if (result.status === "duplicate") {
        // CRM-S10: offer to link instead of creating a duplicate.
        return { message: "Possible duplicate found.", data: { duplicates: result.duplicates } };
      }
      target = `/crm/opportunities/${result.opportunityId}?created=1`;
    },
    { routeKey: "crm.leads" },
  );
  if (!res.ok || !target) return res;
  refresh();
  redirect(target);
}

export async function moveStageAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      try {
        const opp = await moveStage(
          actor,
          id,
          str(fd, "stage") as OpportunityStage,
          int(fd, "version"),
          opt(fd, "note"),
        );
        return {
          message: `Moved to ${opp.stage.replace(/_/g, " ").toLowerCase()}.`,
          data: { stage: opp.stage, version: opp.version },
        };
      } catch (e) {
        if (e instanceof StageBlockedError) {
          // CRM-S3: tell the modal exactly what is missing.
          return { message: "", data: { blocked: true, missing: e.missing } };
        }
        throw e;
      }
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/opportunities/${id}`);
  return res;
}

export async function updateOpportunityAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const has = (k: string) => fd.has(k);
  const res = await runAction(
    fd,
    async (actor) => {
      await updateOpportunity(actor, id, {
        title: opt(fd, "title"),
        requirement: has("requirement") ? str(fd, "requirement") : undefined,
        potentialValue: has("potentialValue") ? str(fd, "potentialValue") : undefined,
        currency: opt(fd, "currency"),
        fxRate: has("fxRate") ? str(fd, "fxRate") : undefined,
        expectedCloseDate: has("expectedCloseDate") ? str(fd, "expectedCloseDate") : undefined,
        type: opt(fd, "type") as "upsell" | undefined,
        ownerId: opt(fd, "ownerId"),
        nextAction: opt(fd, "nextAction"),
        nextActionDueAt: localDateTime(fd, "nextActionDueAt"),
        priority: opt(fd, "priority") as "normal" | undefined,
        // The unit boxes post nothing when all are unticked, so the form marks that it sent them.
        ...(has("businessUnits")
          ? {
              businessUnitId: ticked(fd, "businessUnitId")[0] ?? "",
              extraUnitIds: ticked(fd, "businessUnitId").slice(1),
            }
          : {}),
        primaryContactId: opt(fd, "primaryContactId"),
        // Only the answers the form sent: the board's "what is missing" box sends just those (a checkbox that is
        // off sends nothing, so the text box marks that its pair was on the form).
        ...(has("qualification")
          ? {
              ...(has("needText") ? { needKnown: checked(fd, "needKnown"), needText: str(fd, "needText") } : {}),
              ...(has("budgetText")
                ? { budgetKnown: checked(fd, "budgetKnown"), budgetText: str(fd, "budgetText") }
                : {}),
              ...(has("decisionMakerText")
                ? {
                    decisionMakerKnown: checked(fd, "decisionMakerKnown"),
                    decisionMakerText: str(fd, "decisionMakerText"),
                  }
                : {}),
              ...(has("timelineText")
                ? { timelineKnown: checked(fd, "timelineKnown"), timelineText: str(fd, "timelineText") }
                : {}),
            }
          : {}),
        version: int(fd, "version"),
      });
      return "Saved.";
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/opportunities/${id}`);
  return res;
}

export async function logActivityAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const opportunityId = opt(fd, "opportunityId");
  const res = await runAction(
    fd,
    async (actor) => {
      const occurredAt = localDateTime(fd, "occurredAt");
      if (!occurredAt) throw new ValidationError("When did it happen?", { occurredAt: "Required" });
      await logActivity(actor, {
        type: str(fd, "type") as ActivityType,
        subject: str(fd, "subject"),
        occurredAt,
        twoWay: checked(fd, "twoWay"),
        outcome: opt(fd, "outcome"),
        notes: opt(fd, "notes"),
        nextAction: opt(fd, "nextAction"),
        nextFollowUpAt: localDateTime(fd, "nextFollowUpAt"),
        opportunityId,
        companyId: str(fd, "companyId"),
        contactId: opt(fd, "contactId"),
      });
      return "Activity logged. The next action is on the project.";
    },
    { routeKey: "crm.activities" },
  );
  if (res.ok)
    refresh(
      "/crm/activities",
      ...(opportunityId ? [`/crm/opportunities/${opportunityId}`] : []),
      `/crm/companies/${str(fd, "companyId")}`,
    );
  return res;
}

function wonLines(fd: FormData) {
  const descriptions = fd.getAll("lineDescription").map(String);
  const qty = fd.getAll("lineQuantity").map(String);
  const price = fd.getAll("lineUnitPrice").map(String);
  const cat = fd.getAll("lineCatalogItemId").map(String);
  return descriptions
    .map((description, i) => ({
      description: description.trim(),
      quantity: qty[i] || "1",
      unitPrice: price[i] || "0",
      catalogItemId: cat[i] || undefined,
    }))
    .filter((l) => l.description);
}

export async function markWonAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      let deal;
      try {
        deal = await markWon(
          actor,
          id,
          {
            finalValue: str(fd, "finalValue"),
            currency: str(fd, "currency") || "LKR",
            fxRate: opt(fd, "fxRate"),
            paymentTerms: str(fd, "paymentTerms"),
            contractUrl: str(fd, "contractUrl"),
            lines: wonLines(fd),
            version: int(fd, "version"),
          },
          await fileFromForm(fd.get("contract")),
        );
      } catch (e) {
        if (e instanceof StageBlockedError) throw new ValidationError(e.message, e.fieldErrors);
        throw e;
      }
      // E-85: make the client, project and invoices now rather than waiting for the worker.
      const { processed: done } = await dispatchFor("Deal", deal.id, ["deal.won"]);
      return done
        ? "Won! The client, delivery project and invoices are ready — see Invoices below."
        : "Won! The client, delivery project and invoice drafts are being created.";
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/opportunities/${id}`);
  return res;
}

/** E-93: send the proposal to the client by email or WhatsApp. */
export async function sendProposalToClientAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const channel = str(fd, "channel") === "whatsapp" ? "whatsapp" : "email";
      const r = await sendProposalToClient(actor, str(fd, "id"), {
        channel,
        to: channel === "email" ? str(fd, "email") : str(fd, "phone"),
        version: int(fd, "version"),
      });
      return channel === "email"
        ? { message: `Proposal emailed to ${r.to}.`, data: { waUrl: null } }
        : {
            message: "Ready — press the button to open WhatsApp with the message and the link, then send it.",
            data: { waUrl: r.waUrl },
          };
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/proposals/${str(fd, "id")}`, "/crm/proposals");
  return res;
}

/** E-93: send an issued invoice of a deal to the client by email or WhatsApp. */
export async function sendInvoiceToClientAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const channel = str(fd, "channel") === "whatsapp" ? "whatsapp" : "email";
      const r = await sendInvoiceToClient(actor, str(fd, "id"), {
        channel,
        to: channel === "email" ? str(fd, "email") : str(fd, "phone"),
      });
      return channel === "email"
        ? { message: `Invoice emailed to ${r.to}.`, data: { waUrl: null } }
        : {
            message: "Ready — press the button to open WhatsApp with the message and the link, then send it.",
            data: { waUrl: r.waUrl },
          };
    },
    ROUTE,
  );
  return res;
}

/** E-89: plan the day a deal's draft invoice is issued. */
export async function planInvoiceIssueAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const inv = await planDealInvoiceIssue(actor, str(fd, "invoiceId"), {
        issueOn: str(fd, "issueOn"),
        version: int(fd, "version"),
      });
      return `It will be ready to issue on ${str(fd, "issueOn")}; payment is then due ${inv.dueDate.toISOString().slice(0, 10)}. You'll get a task that day.`;
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/opportunities/${str(fd, "opportunityId")}`, "/finance/invoices");
  return res;
}

/** E-85: make a won deal's invoices now, when nothing has made them yet. */
export async function createDealInvoicesAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const n = await createDealInvoicesNow(actor, str(fd, "dealId"));
      return `${n} invoice${n === 1 ? "" : "s"} made from the payment terms. Issue each one when it is due.`;
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/opportunities/${str(fd, "opportunityId")}`, "/finance/invoices");
  return res;
}

/** E-85: file the client's payment slip (photo or PDF) against an issued invoice; Finance checks it and records the money. */
export async function uploadPaymentSlipAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const r = await attachPaymentSlip(
        actor,
        str(fd, "invoiceId"),
        await fileFromForm(fd.get("slip")),
        opt(fd, "note"),
      );
      return `Payment slip filed for ${r.number}. Finance has been told and will record the payment.`;
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/opportunities/${str(fd, "opportunityId")}`, "/finance/invoices");
  return res;
}

/** E-80: issue a won deal's invoice (INV number, PDF, email) — Finance is told and confirms the money. */
export async function issueInvoiceAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const r = await issueDealInvoice(actor, str(fd, "id"), int(fd, "version"));
      return `Invoice ${r.number} issued${r.emailed ? ` and emailed to ${r.recipient}` : r.recipient ? " (email is not set up — send the PDF yourself)" : " (no client email on file — send the PDF yourself)"}. Finance has been told.`;
    },
    ROUTE,
  );
  if (res.ok) refresh("/finance/invoices", `/crm/opportunities/${str(fd, "opportunityId")}`);
  return res;
}

export async function markLostAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      try {
        await markLost(actor, id, {
          lostReasonId: str(fd, "lostReasonId"),
          lostNotes: str(fd, "lostNotes"),
          reengageOn: opt(fd, "reengageOn"),
          version: int(fd, "version"),
        });
      } catch (e) {
        if (e instanceof StageBlockedError) throw new ValidationError(e.message, e.fieldErrors);
        throw e;
      }
      return "Marked lost.";
    },
    ROUTE,
  );
  if (res.ok) refresh(`/crm/opportunities/${id}`);
  return res;
}

export async function reopenAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      target = `/crm/opportunities/${(await reopenOpportunity(actor, str(fd, "id"))).id}`;
    },
    ROUTE,
  );
  if (!res.ok) return res;
  refresh();
  redirect(target);
}

// ─── Companies & contacts ────────────────────────────────────────────────────

function companyFields(fd: FormData) {
  return {
    name: str(fd, "name"),
    industry: opt(fd, "industry"),
    website: opt(fd, "website"),
    phone: opt(fd, "phone"),
    email: opt(fd, "email"),
    address: opt(fd, "address"),
    accountManagerId: opt(fd, "accountManagerId"),
    notes: opt(fd, "notes"),
  };
}

export async function createCompanyAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      target = `/crm/companies/${(await createCompany(actor, companyFields(fd), { allowDuplicate: checked(fd, "allowDuplicate") })).id}`;
    },
    { routeKey: "crm.companies" },
  );
  if (!res.ok) return res;
  revalidatePath("/crm/companies");
  redirect(target);
}

export async function updateCompanyAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      await updateCompany(actor, id, companyFields(fd), int(fd, "version"));
      return "Saved.";
    },
    { routeKey: "crm.companies" },
  );
  if (res.ok) revalidatePath(`/crm/companies/${id}`);
  return res;
}

export async function mergeCompanyAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      const moved = await mergeCompanies(actor, id, str(fd, "mergedId"));
      return `Merged: ${moved.contacts} contacts, ${moved.opportunities} projects, ${moved.activities} activities moved.`;
    },
    { routeKey: "crm.companies" },
  );
  if (res.ok) revalidatePath(`/crm/companies/${id}`);
  return res;
}

function contactFields(fd: FormData) {
  return {
    companyId: str(fd, "companyId"),
    name: str(fd, "name"),
    position: opt(fd, "position"),
    phone: opt(fd, "phone"),
    email: opt(fd, "email"),
    whatsapp: opt(fd, "whatsapp"),
    isDecisionMaker: checked(fd, "isDecisionMaker"),
    consentStatus: (str(fd, "consentStatus") || "unknown") as "unknown",
  };
}

export async function createContactAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      await createContact(actor, contactFields(fd));
      return "Contact added.";
    },
    { routeKey: "crm.contacts" },
  );
  if (res.ok) {
    revalidatePath("/crm/contacts");
    revalidatePath(`/crm/companies/${str(fd, "companyId")}`);
  }
  return res;
}

export async function updateContactAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      await updateContact(actor, str(fd, "id"), contactFields(fd), int(fd, "version"));
      return "Saved.";
    },
    { routeKey: "crm.contacts" },
  );
  if (res.ok) revalidatePath(`/crm/companies/${str(fd, "companyId")}`);
  return res;
}

// ─── Proposals ───────────────────────────────────────────────────────────────

function proposalFields(fd: FormData) {
  const d = fd.getAll("lineDescription").map(String);
  const q = fd.getAll("lineQuantity").map(String);
  const p = fd.getAll("lineUnitPrice").map(String);
  const t = fd.getAll("lineTaxRateId").map(String);
  const c = fd.getAll("lineCatalogItemId").map(String);
  return {
    lines: d
      .map((description, i) => ({
        description: description.trim(),
        quantity: q[i] || "1",
        unitPrice: p[i] || "0",
        taxRateId: t[i] || undefined,
        catalogItemId: c[i] || undefined,
      }))
      .filter((l) => l.description),
    discountPct: str(fd, "discountPct") || "0",
    validUntil: str(fd, "validUntil"),
    currency: str(fd, "currency") || "LKR",
    fxRate: opt(fd, "fxRate"),
    terms: opt(fd, "terms"),
    notes: opt(fd, "notes"),
    decisionMakerContactId: opt(fd, "decisionMakerContactId"),
  };
}

export async function createProposalAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      target = `/crm/proposals/${(await createProposal(actor, str(fd, "opportunityId"), proposalFields(fd))).id}`;
    },
    { routeKey: "crm.proposals" },
  );
  if (!res.ok) return res;
  revalidatePath("/crm/proposals");
  redirect(target);
}

export async function saveProposalAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      await updateDraft(actor, id, proposalFields(fd), int(fd, "version"));
      return "Draft saved.";
    },
    { routeKey: "crm.proposals" },
  );
  if (res.ok) revalidatePath(`/crm/proposals/${id}`);
  return res;
}

export async function proposalStepAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "approval":
          await requestDiscountApproval(actor, id);
          return "Sent to the Owner for discount approval.";
        case "send": {
          const r = await sendProposal(actor, id, int(fd, "version"));
          return `Marked sent — ${r.fileName} is filed in Documents. Follow-up scheduled.`;
        }
        case "accepted":
        case "rejected":
          await decideProposal(actor, id, step, int(fd, "version"));
          return step === "accepted" ? "Accepted — move the project to Negotiation or mark it won." : "Rejected.";
        case "minor":
        case "major":
          target = `/crm/proposals/${(await reviseProposal(actor, id, step)).id}`;
          return;
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "crm.proposals" },
  );
  if (!res.ok) return res;
  revalidatePath(`/crm/proposals/${id}`);
  revalidatePath("/crm/proposals");
  if (target) redirect(target);
  return res;
}
