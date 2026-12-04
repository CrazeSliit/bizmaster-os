/** Ch.03 CRM scenarios CRM-S1..S11, S13, S14 + CRM-09 + DOC-02 naming of the proposal PDF. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { decideApproval } from "@/server/services/approvals";
import { createCompany, findDuplicates, mergeCompanies } from "@/server/services/crm/companies";
import {
  StageBlockedError,
  createLead,
  listOpportunities,
  logActivity,
  markLost,
  markWon,
  moveStage,
  pipelineValue,
  reopenOpportunity,
  runLeadSpeedChecks,
  updateOpportunity,
} from "@/server/services/crm/pipeline";
import {
  createProposal,
  generateProposalPdf,
  requestDiscountApproval,
  reviseProposal,
  runProposalJobs,
  sendProposal,
} from "@/server/services/crm/proposals";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const PDF = { name: "contract.pdf", bytes: Buffer.from("%PDF-1.4\n% signed\n") };

async function team() {
  const owner = await userWithActor(["owner"]);
  const sales = await userWithActor(["sales"]);
  return { owner, sales };
}

async function newLead(
  actor: Parameters<typeof createLead>[0],
  over: Partial<Parameters<typeof createLead>[1]> = {},
  now = at("2026-11-23T10:00:00"),
) {
  const res = await createLead(
    actor,
    {
      companyName: "Lanka Tiles (Pvt) Ltd",
      contactName: "Nimal Perera",
      position: "Director",
      phone: "077 123 4567",
      email: "nimal@lankatiles.lk",
      industry: "Manufacturing",
      sourceKey: "website",
      ...over,
    },
    { now },
  );
  if (res.status !== "created") throw new Error("expected created");
  return res;
}

async function qualify(oppId: string, actor: Parameters<typeof logActivity>[0]) {
  const o = await prisma.opportunity.findUniqueOrThrow({ where: { id: oppId } });
  await logActivity(actor, {
    type: "call",
    subject: "Intro call",
    occurredAt: at("2026-11-23T11:00:00"),
    twoWay: true,
    outcome: "Interested",
    companyId: o.companyId,
    opportunityId: oppId,
    nextAction: "Send requirements form",
    nextFollowUpAt: at("2026-11-24T10:00:00"),
  });
  const v = (await prisma.opportunity.findUniqueOrThrow({ where: { id: oppId } })).version;
  await updateOpportunity(actor, oppId, {
    needKnown: true,
    needText: "New e-commerce site",
    budgetKnown: true,
    budgetText: "LKR 800k",
    decisionMakerKnown: true,
    decisionMakerText: "Nimal",
    timelineKnown: true,
    timelineText: "Q1",
    requirement: "An e-commerce website with payment gateway, 200 products and a delivery tracker.",
    potentialValue: "800000",
    expectedCloseDate: "2027-01-31",
    version: v,
  });
}

describe("CRM-S1 a website lead on Friday 16:00 → owner + first-contact task due next working day 16:00", () => {
  it("auto-assigns and schedules the first contact", async () => {
    const { sales } = await team();
    const sys = { kind: "system", job: "webhook" } as const;
    const res = await createLead(
      sys,
      { companyName: "Ceylon Teas", contactName: "Kamala", email: "kamala@ceylonteas.lk", sourceKey: "website" },
      { channel: "webhook", now: at("2026-11-27T16:00:00") },
    );
    if (res.status !== "created") throw new Error("not created");
    expect(res.ownerId).toBe(sales.user.id);
    const task = await prisma.task.findFirstOrThrow({ where: { sourceKey: `lead:${res.leadId}:first-contact` } });
    expect(task.dueAt!.toISOString()).toBe(at("2026-11-30T16:00:00").toISOString());
    const opp = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    expect(opp).toMatchObject({ stage: "NEW_LEAD", ownerId: sales.user.id });
    expect(opp.number).toMatch(/^OPP-2026-/);
  });
});

describe("CRM-S2 no first activity by the deadline → reminder, +4 working hours escalate", () => {
  it("reminds at the deadline and escalates 4 working hours later", async () => {
    const { owner, sales } = await team();
    const res = await newLead(sales.actor, {}, at("2026-11-23T10:00:00")); // due Tue 24 is Poya → Wed 25 10:00
    expect(await runLeadSpeedChecks(at("2026-11-25T09:00:00"))).toEqual({ reminded: 0, escalated: 0 });
    expect(await runLeadSpeedChecks(at("2026-11-25T10:30:00"))).toEqual({ reminded: 1, escalated: 0 });
    expect(await runLeadSpeedChecks(at("2026-11-25T14:30:00"))).toEqual({ reminded: 0, escalated: 1 });
    expect(
      await prisma.notification.count({ where: { userId: owner.user.id, title: "Lead not contacted in time" } }),
    ).toBe(1);
    expect(res.ownerId).toBe(sales.user.id);
  });

  it("a two-way conversation closes the first-contact task and stops the clock", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    const o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    await logActivity(sales.actor, {
      type: "call",
      subject: "First call",
      occurredAt: at("2026-11-23T11:00:00"),
      twoWay: true,
      outcome: "no answer",
      companyId: o.companyId,
      opportunityId: o.id,
      nextAction: "Call again",
      nextFollowUpAt: at("2026-11-25T10:00:00"),
    });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: res.leadId } })).firstContactedAt).toBeNull();
    await logActivity(sales.actor, {
      type: "call",
      subject: "Second call",
      occurredAt: at("2026-11-23T15:00:00"),
      twoWay: true,
      outcome: "Spoke — wants a demo",
      companyId: o.companyId,
      opportunityId: o.id,
      nextAction: "Book the demo",
      nextFollowUpAt: at("2026-11-25T10:00:00"),
    });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: res.leadId } })).firstContactedAt).not.toBeNull();
    expect(
      (await prisma.task.findFirstOrThrow({ where: { sourceKey: `lead:${res.leadId}:first-contact` } })).status,
    ).toBe("done");
    expect((await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } })).nextAction).toBe("Book the demo");
    expect(await runLeadSpeedChecks(at("2026-11-26T10:00:00"))).toEqual({ reminded: 0, escalated: 0 });
  });

  it("CRM-03: an activity on an open opportunity must set the next action and follow-up date", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    const o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    await expect(
      logActivity(sales.actor, {
        type: "call",
        subject: "Call",
        occurredAt: at("2026-11-23T11:00:00"),
        companyId: o.companyId,
        opportunityId: o.id,
      }),
    ).rejects.toThrow(/next action/);
  });

  it("E-95 a direct-contact lead needs no activity logged: contacted at once, no clock, and it qualifies", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor, { directContact: true });
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: res.leadId } });
    expect(lead.firstContactedAt?.toISOString()).toBe(at("2026-11-23T10:00:00").toISOString());
    expect(await prisma.task.count({ where: { sourceKey: `lead:${res.leadId}:first-contact` } })).toBe(0);
    expect(await runLeadSpeedChecks(at("2026-11-30T10:00:00"))).toEqual({ reminded: 0, escalated: 0 });
    // The conversation is on the record as the two-way contact, with the person and on the project.
    expect(await prisma.activity.findMany({ where: { opportunityId: res.opportunityId } })).toMatchObject([
      { type: "note", twoWay: true, ownerId: sales.user.id, contactId: lead.contactId },
    ]);
    let o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    expect(o.nextAction).toMatch(/^Qualify Nimal Perera/);
    o = await updateOpportunity(sales.actor, o.id, {
      needKnown: true,
      needText: "New e-commerce site",
      budgetKnown: true,
      budgetText: "LKR 800k",
      decisionMakerKnown: true,
      decisionMakerText: "Nimal",
      timelineKnown: true,
      timelineText: "Q1",
      potentialValue: "800000",
      expectedCloseDate: "2027-01-31",
      version: o.version,
    });
    expect((await moveStage(sales.actor, o.id, "QUALIFIED", o.version)).stage).toBe("QUALIFIED");
  });

  it("E-95 a webhook lead cannot claim direct contact — the first-contact clock still runs", async () => {
    await team();
    const res = await createLead(
      { kind: "system", job: "webhook" },
      { companyName: "Ceylon Teas", contactName: "Kamala", email: "kamala@ceylonteas.lk", directContact: true },
      { channel: "webhook", now: at("2026-11-23T10:00:00") },
    );
    if (res.status !== "created") throw new Error("not created");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: res.leadId } })).firstContactedAt).toBeNull();
    expect(await prisma.task.count({ where: { sourceKey: `lead:${res.leadId}:first-contact` } })).toBe(1);
  });
});

describe("CRM-S3 / CRM-EXIT stage moves are checked on the server", () => {
  it("E-79 blocks QUALIFIED without budget, value or close date and lists what is missing (E-84: no written requirement needed)", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    const o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    await logActivity(sales.actor, {
      type: "call",
      subject: "Intro",
      occurredAt: at("2026-11-23T11:00:00"),
      twoWay: true,
      outcome: "Interested",
      companyId: o.companyId,
      opportunityId: o.id,
      nextAction: "Qualify",
      nextFollowUpAt: at("2026-11-24T10:00:00"),
    });
    const v = (await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } })).version;
    await updateOpportunity(sales.actor, o.id, {
      needKnown: true,
      needText: "Website",
      decisionMakerKnown: true,
      decisionMakerText: "Nimal",
      timelineKnown: true,
      timelineText: "Q1",
      version: v,
    });
    const v2 = (await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } })).version;
    const err = await moveStage(sales.actor, o.id, "QUALIFIED", v2).catch((e) => e);
    expect(err).toBeInstanceOf(StageBlockedError);
    // Qualified takes in the value and the close date (the owner's pipeline).
    expect((err as StageBlockedError).missing.map((m) => m.key)).toEqual([
      "budget",
      "potentialValue",
      "expectedCloseDate",
    ]);
  });

  it("E-79 moves to Qualified with no meeting, refuses the stages that left the board, and moves back freely (logged)", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    await qualify(res.opportunityId, sales.actor);
    let o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    for (const gone of ["CONTACTED", "MEETING_VISIT", "REQUIREMENT"] as const)
      await expect(moveStage(sales.actor, o.id, gone, o.version)).rejects.toThrow(/no longer a stage/);
    o = await moveStage(sales.actor, o.id, "QUALIFIED", o.version);
    expect(o.stage).toBe("QUALIFIED");
    // Proposal still needs a sent proposal.
    const err = await moveStage(sales.actor, o.id, "PROPOSAL_QUOTATION", o.version).catch((e) => e);
    expect((err as StageBlockedError).missing.map((m) => m.key)).toEqual(["proposal"]);
    o = await moveStage(sales.actor, o.id, "NEW_LEAD", o.version, "Scope changed");
    const changes = await prisma.opportunityStageChange.findMany({
      where: { opportunityId: o.id },
      orderBy: { at: "asc" },
    });
    expect(changes.at(-1)).toMatchObject({
      fromStage: "QUALIFIED",
      toStage: "NEW_LEAD",
      note: "Moved back: Scope changed",
    });
  });

  it("E-79 a record saved in a stage that left the board keeps its stage and moves on from its column", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    await qualify(res.opportunityId, sales.actor);
    let o = await prisma.opportunity.update({ where: { id: res.opportunityId }, data: { stage: "MEETING_VISIT" } });
    // Already in the Qualified column.
    await expect(moveStage(sales.actor, o.id, "QUALIFIED", o.version)).rejects.toThrow(StageBlockedError);
    o = await moveStage(sales.actor, o.id, "NEW_LEAD", o.version);
    expect(o.stage).toBe("NEW_LEAD");
  });
});

describe("CRM-S4 / CRM-09 proposals: versions, discount approval, sending", () => {
  it("v2 supersedes v1; only the latest counts", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    const p1 = await createProposal(
      sales.actor,
      res.opportunityId,
      { lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "800000" }], validUntil: "2026-12-31" },
      at("2026-11-23T12:00:00"),
    );
    expect(p1.number).toMatch(/^QUO-2026-\d{4}$/);
    const p2 = await reviseProposal(sales.actor, p1.id, "major");
    expect(p2.revision).toBe("2.0");
    expect((await prisma.proposal.findUniqueOrThrow({ where: { id: p1.id } })).status).toBe("superseded");
    await expect(reviseProposal(sales.actor, p1.id, "minor")).rejects.toThrow(/superseded/);
    const p21 = await reviseProposal(sales.actor, p2.id, "minor");
    expect(p21.revision).toBe("2.1");
  });

  it("a 15% discount needs the Owner before it can be sent; the PDF is named per DOC-02 and filed per DOC-S1", async () => {
    const { owner, sales } = await team();
    const res = await newLead(sales.actor);
    const p = await createProposal(
      sales.actor,
      res.opportunityId,
      {
        lines: [{ description: "AI WhatsApp Chatbot", quantity: "1", unitPrice: "200000" }],
        discountPct: "15",
        validUntil: "2026-12-31",
      },
      at("2026-11-23T12:00:00"),
    );
    expect(p.amount.toString()).toBe("170000");
    await expect(sendProposal(sales.actor, p.id, p.version)).rejects.toThrow(/needs Owner approval/);
    const approval = await requestDiscountApproval(sales.actor, p.id);
    expect(approval).toMatchObject({ type: "pricing_discount_exception", ownerId: owner.user.id });
    await decideApproval(owner.actor, approval.id, { decision: "approve", version: approval.version });
    await dispatchPendingEvents();
    const ready = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } });
    expect(ready.status).toBe("draft");
    const now = at("2026-12-04T10:00:00"); // a Friday
    const sent = await sendProposal(sales.actor, p.id, ready.version, now);
    expect(sent.fileName).toBe("2026-12-04_LankaTiles_Proposal_v1.0.pdf");
    const after = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } });
    expect(after.status).toBe("sent");
    // DOC-S1: in 04 Sales/Proposals, with a shortcut in the client's folder (05), both queued for Drive.
    const filed = await prisma.documentLink.findMany({
      where: { fileId: after.fileId! },
      orderBy: { category: "asc" },
    });
    expect(
      filed.map((d) => ({ category: d.category, docType: d.docType, title: d.title, syncStatus: d.syncStatus })),
    ).toEqual([
      { category: 4, docType: "Proposal", title: "2026-12-04_LankaTiles_Proposal_v1.0.pdf", syncStatus: "queued" },
      { category: 5, docType: "Shortcut", title: "2026-12-04_LankaTiles_Proposal_v1.0.pdf", syncStatus: "queued" },
    ]);
    const opp = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    expect(filed[1]).toMatchObject({
      linkedEntityType: "Company",
      linkedEntityId: opp.companyId,
      namingCompliant: true,
    });
    expect(after.followUpDueAt!.toISOString()).toBe(at("2026-12-09T10:00:00").toISOString()); // 3 working days
  });

  it("CRM-09 Generate PDF only downloads (E-59): nothing is stored, emailed or changed; an unapproved discount blocks it", async () => {
    const { owner, sales } = await team();
    const res = await newLead(sales.actor);
    const p = await createProposal(
      sales.actor,
      res.opportunityId,
      {
        lines: [{ description: "AI WhatsApp Chatbot", quantity: "1", unitPrice: "200000" }],
        discountPct: "15",
        validUntil: "2026-12-31",
      },
      at("2026-11-23T12:00:00"),
    );
    const now = at("2026-12-04T10:00:00");
    await expect(generateProposalPdf(sales.actor, p.id, now)).rejects.toThrow(/needs Owner approval/);
    const approval = await requestDiscountApproval(sales.actor, p.id);
    await decideApproval(owner.actor, approval.id, { decision: "approve", version: approval.version });
    await dispatchPendingEvents();
    const before = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } });

    const pdf = await generateProposalPdf(sales.actor, p.id, now);
    expect(pdf.fileName).toBe("2026-12-04_LankaTiles_Proposal_v1.0.pdf");
    expect(pdf.bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const after = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } });
    expect({ status: after.status, version: after.version, fileId: after.fileId }).toEqual({
      status: "draft",
      version: before.version,
      fileId: null,
    });
    expect(await prisma.storedFile.count()).toBe(0);
    expect(await prisma.documentLink.count()).toBe(0);
    expect(await prisma.domainEvent.count({ where: { type: "proposal.sent" } })).toBe(0);
  });
});

describe("CRM-S5 / CRM-S6 follow-up, escalation and expiry", () => {
  it("creates the follow-up task, escalates +2 working days, expires after validity", async () => {
    const { owner, sales } = await team();
    const res = await newLead(sales.actor);
    const p = await createProposal(
      sales.actor,
      res.opportunityId,
      { lines: [{ description: "Website", quantity: "1", unitPrice: "300000" }], validUntil: "2026-12-31" },
      at("2026-11-26T10:00:00"),
    );
    await sendProposal(sales.actor, p.id, p.version, at("2026-11-26T10:00:00")); // follow-up due Tue 1 Dec 10:00
    expect((await runProposalJobs(at("2026-11-30T10:00:00"))).followUps).toBe(0);
    expect((await runProposalJobs(at("2026-12-01T11:00:00"))).followUps).toBe(1);
    expect((await runProposalJobs(at("2026-12-03T11:00:00"))).escalated).toBe(1);
    expect(
      await prisma.notification.count({ where: { userId: owner.user.id, title: "Proposal not followed up" } }),
    ).toBe(1);
    expect((await runProposalJobs(at("2027-01-01T08:00:00"))).expired).toBe(1);
    expect((await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("expired");
    expect(await prisma.task.count({ where: { sourceKey: `proposal:${p.id}:expired` } })).toBe(1);
  });
});

describe("CRM-S7 / CRM-S8 / CRM-S9 won, lost, reopen", () => {
  it("E-82 WON needs the payment terms, value and lines; the contract is optional and saved when given", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    await qualify(res.opportunityId, sales.actor);
    let o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    // Skipping to WON is allowed only once the skipped stages' criteria are met: a sent proposal (no meeting since E-79).
    const early = await markWon(
      sales.actor,
      o.id,
      {
        finalValue: "800000",
        paymentTerms: "50_50",
        lines: [{ description: "Site", quantity: "1", unitPrice: "1" }],
        version: o.version,
      },
      PDF,
    ).catch((e) => e);
    expect((early as StageBlockedError).missing.map((m) => m.key)).toEqual(["proposal"]);
    await logActivity(sales.actor, {
      type: "meeting",
      subject: "Demo",
      occurredAt: at("2026-11-25T10:00:00"),
      twoWay: true,
      outcome: "Good",
      companyId: o.companyId,
      opportunityId: o.id,
      nextAction: "Send the proposal",
      nextFollowUpAt: at("2026-11-26T10:00:00"),
    });
    const p = await createProposal(
      sales.actor,
      o.id,
      { lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "800000" }], validUntil: "2026-12-31" },
      at("2026-11-26T10:00:00"),
    );
    await sendProposal(sales.actor, p.id, p.version, at("2026-11-26T10:00:00"));
    o = await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } });
    const won = {
      finalValue: "800000",
      paymentTerms: "50_50",
      lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "800000" }],
      version: o.version,
    };
    // Nothing sold or no value: still blocked.
    const empty = await markWon(sales.actor, o.id, { ...won, finalValue: "0", lines: [] }, null).catch((e) => e);
    expect(empty).toBeInstanceOf(Error);
    const deal = await markWon(sales.actor, o.id, won, PDF);
    expect(deal).toMatchObject({ paymentTerms: "50_50", outcome: "won" });
    expect(deal.contractFileId).toBeNull(); // re-read below
    const saved = await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } });
    expect(saved.contractFileId).not.toBeNull();
    expect(await prisma.domainEvent.count({ where: { type: "deal.won", entityId: deal.id } })).toBe(1);
    expect((await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } })).stage).toBe("WON");
  });

  it("E-84 Mark won needs no written requirement; the value is the final value and it closes today", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    let o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    await logActivity(sales.actor, {
      type: "call",
      subject: "Intro",
      occurredAt: at("2026-11-23T11:00:00"),
      twoWay: true,
      outcome: "Interested",
      companyId: o.companyId,
      opportunityId: o.id,
      nextAction: "Quote",
      nextFollowUpAt: at("2026-11-24T10:00:00"),
    });
    o = await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } });
    // Qualified answers, but no requirement, value or close date saved.
    await updateOpportunity(sales.actor, o.id, {
      needKnown: true,
      needText: "Website",
      budgetKnown: true,
      budgetText: "1M",
      decisionMakerKnown: true,
      decisionMakerText: "Nimal",
      timelineKnown: true,
      timelineText: "Q1",
      version: o.version,
    });
    const p = await createProposal(
      sales.actor,
      o.id,
      { lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "800000" }], validUntil: "2026-12-31" },
      at("2026-11-26T10:00:00"),
    );
    await sendProposal(sales.actor, p.id, p.version, at("2026-11-26T10:00:00"));
    o = await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } });
    const won = {
      finalValue: "800000",
      paymentTerms: "50_50",
      lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "800000" }],
      version: o.version,
    };
    const deal = await markWon(sales.actor, o.id, won, null, at("2026-11-27T10:00:00"));
    const saved = await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } });
    expect([
      saved.stage,
      saved.requirement,
      saved.potentialValue?.toFixed(2),
      saved.expectedCloseDate?.toISOString().slice(0, 10),
    ]).toEqual(["WON", null, "800000.00", "2026-11-27"]);
    expect(deal.outcome).toBe("won");
  });

  it("E-82 WON without a contract creates the deal with none attached", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    await qualify(res.opportunityId, sales.actor);
    let o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    const p = await createProposal(
      sales.actor,
      o.id,
      { lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "800000" }], validUntil: "2026-12-31" },
      at("2026-11-26T10:00:00"),
    );
    await sendProposal(sales.actor, p.id, p.version, at("2026-11-26T10:00:00"));
    o = await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } });
    const deal = await markWon(
      sales.actor,
      o.id,
      {
        finalValue: "800000",
        paymentTerms: "50_50",
        lines: [{ description: "E-commerce website", quantity: "1", unitPrice: "800000" }],
        version: o.version,
      },
      null,
    );
    const saved = await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } });
    expect([saved.contractFileId, saved.contractUrl]).toEqual([null, null]);
    expect((await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } })).stage).toBe("WON");
  });

  it("LOST needs a reason; a re-engage date creates a future task; reopen creates a linked opportunity", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    const o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    await expect(markLost(sales.actor, o.id, { lostReasonId: "", lostNotes: "", version: o.version })).rejects.toThrow(
      StageBlockedError,
    );
    const reason = await prisma.lostReason.findUniqueOrThrow({ where: { key: "price" } });
    await markLost(sales.actor, o.id, {
      lostReasonId: reason.id,
      lostNotes: "Chose a cheaper agency",
      reengageOn: "2027-06-01",
      version: o.version,
    });
    const task = await prisma.task.findFirstOrThrow({ where: { sourceKey: `opportunity:${o.id}:reengage` } });
    expect(task.dueAt!.toISOString().slice(0, 10)).toBe("2027-06-01");
    const reopened = await reopenOpportunity(sales.actor, o.id);
    expect(reopened).toMatchObject({ reopenedFromId: o.id, stage: "NEW_LEAD" });
    expect((await prisma.opportunity.findUniqueOrThrow({ where: { id: o.id } })).stage).toBe("LOST"); // history kept
  });
});

describe("CRM-S10 / CRM-S11 / CRM-11 duplicates, existing clients, merge", () => {
  it("a manual lead matching an existing contact is flagged and offered as a link", async () => {
    const { sales } = await team();
    await newLead(sales.actor);
    const res = await createLead(sales.actor, {
      companyName: "Lanka Tiles",
      contactName: "N. Perera",
      position: "Director",
      email: "NIMAL@lankatiles.lk",
      industry: "Manufacturing",
      sourceKey: "referral",
    });
    expect(res.status).toBe("duplicate");
    if (res.status !== "duplicate") return;
    expect(res.duplicates[0]).toMatchObject({ kind: "contact_email", contactName: "Nimal Perera" });
    const linked = await createLead(sales.actor, {
      companyName: "Lanka Tiles",
      contactName: "N. Perera",
      position: "Director",
      email: "nimal@lankatiles.lk",
      industry: "Manufacturing",
      sourceKey: "referral",
      linkContactId: res.duplicates[0].contactId,
    });
    expect(linked.status).toBe("created");
    expect(await prisma.company.count()).toBe(1);
  });

  it("a lead from an existing client becomes an Upsell on the same company", async () => {
    const { sales } = await team();
    const first = await newLead(sales.actor);
    const opp = await prisma.opportunity.findUniqueOrThrow({ where: { id: first.opportunityId } });
    await prisma.company.update({ where: { id: opp.companyId }, data: { isClient: true } });
    const sys = { kind: "system", job: "webhook" } as const;
    const res = await createLead(
      sys,
      { companyName: "Lanka Tiles", contactName: "Nimal", phone: "+94 77 123 4567" },
      { channel: "whatsapp" },
    );
    if (res.status !== "created") throw new Error("expected created");
    expect(res.linked).toBe(true);
    expect((await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } })).type).toBe("upsell");
  });

  it("finds similar company names and merges two companies, keeping history", async () => {
    const { sales } = await team();
    const a = await createCompany(sales.actor, { name: "Serendib Foods (Pvt) Ltd" });
    await expect(createCompany(sales.actor, { name: "Serendib Foods" })).rejects.toThrow(/already exists/);
    const b = await createCompany(sales.actor, { name: "Serendib Foods" }, { allowDuplicate: true });
    expect((await findDuplicates(prisma, { companyName: "serendib foods ltd" })).length).toBe(2);
    const moved = await mergeCompanies(sales.actor, a.id, b.id);
    expect(moved.contacts).toBe(0);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: b.id } })).mergedIntoId).toBe(a.id);
  });
});

describe("CRM-S13 / CRM-S14 foreign currency and read-only Finance", () => {
  it("stores USD with the LKR equivalent for pipeline totals", async () => {
    const { sales } = await team();
    const res = await newLead(sales.actor);
    const o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    await expect(
      updateOpportunity(sales.actor, o.id, { potentialValue: "5000", currency: "USD", version: o.version }),
    ).rejects.toThrow(/exchange rate/);
    await updateOpportunity(sales.actor, o.id, {
      potentialValue: "5000",
      currency: "USD",
      fxRate: "300",
      version: o.version,
    });
    const rows = await listOpportunities(sales.actor);
    expect(rows[0].baseValue?.toString()).toBe("1500000");
    expect(pipelineValue(rows)).toEqual({ unweighted: expect.anything(), weighted: expect.anything() });
    expect(pipelineValue(rows).unweighted.toString()).toBe("1500000");
    expect(pipelineValue(rows).weighted.toString()).toBe("75000"); // NEW_LEAD 5 %
  });

  it("Finance sees won deals read-only and cannot edit opportunities", async () => {
    const { sales } = await team();
    const finance = await userWithActor(["finance"]);
    const res = await newLead(sales.actor);
    const o = await prisma.opportunity.findUniqueOrThrow({ where: { id: res.opportunityId } });
    expect(await listOpportunities(finance.actor)).toHaveLength(0); // open pipeline is hidden
    await expect(updateOpportunity(finance.actor, o.id, { title: "Changed", version: o.version })).rejects.toThrow(
      ForbiddenError,
    );
    await expect(
      createLead(finance.actor, { companyName: "X Co", contactName: "Y Z", email: "y@x.lk" }),
    ).rejects.toThrow(ForbiddenError);
    await expect(createLead(sales.actor, { companyName: "X Co", contactName: "Y Z", email: "y@x.lk" })).rejects.toThrow(
      ValidationError,
    );
  });
});
