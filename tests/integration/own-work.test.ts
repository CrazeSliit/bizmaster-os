/**
 * E-73 (P-5, CRM-S14): a salesperson sees and changes only their own work, however many are signed in at once.
 * Two salespeople, each in their own session, with one client each; a team lead, the Owner and Admin/Ops around them.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import type { UserActor } from "@/server/policies/actor";
import { addDocument, listDocuments } from "@/server/services/documents";
import {
  createCompany,
  createContact,
  companyOptions,
  getCompany,
  listCompanies,
  listContacts,
  mergeCompanies,
  updateCompany,
  updateContact,
} from "@/server/services/crm/companies";
import {
  createLead,
  getOpportunity,
  listActivities,
  listLeads,
  listOpportunities,
  logActivity,
  markLost,
  moveStage,
  reopenOpportunity,
  updateOpportunity,
} from "@/server/services/crm/pipeline";
import {
  createProposal,
  decideProposal,
  generateProposalPdf,
  getProposal,
  listProposals,
  requestDiscountApproval,
  reviseProposal,
  sendProposal,
  updateDraft,
} from "@/server/services/crm/proposals";
import { dashboard, dashboardFilters, drillDown, visibleDomains } from "@/server/services/dashboards";
import { readStoredFile } from "@/server/services/files";
import { createSession, revokeSession, validateSession } from "@/server/services/auth";
import { crmOwnerOptions } from "@/server/services/users";
import { actorFor, createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const NOW = at("2026-11-23T10:00:00");
const LINES = { lines: [{ description: "Website", quantity: "1", unitPrice: "300000" }], validUntil: "2026-12-31" };

async function lead(actor: UserActor, companyName: string, phone: string) {
  const r = await createLead(
    actor,
    {
      companyName,
      contactName: `${companyName} contact`,
      position: "Director",
      phone,
      industry: "Retail",
      sourceKey: "website",
    },
    { now: NOW },
  );
  if (r.status !== "created") throw new Error("expected created");
  const opp = await prisma.opportunity.findUniqueOrThrow({ where: { id: r.opportunityId } });
  const proposal = await createProposal(actor, opp.id, LINES, NOW);
  return { ...r, companyId: opp.companyId, contactId: opp.primaryContactId!, version: opp.version, proposal };
}

/** Amal and Nimali, signed in at the same time, each with a client of their own. */
async function twoSalespeople() {
  const amal = await userWithActor(["sales"]);
  const nimali = await userWithActor(["sales"]);
  const a = await lead(amal.actor, "Amal Traders", "0771111111");
  const n = await lead(nimali.actor, "Nimali Exports", "0772222222");
  return { amal, nimali, a, n };
}

describe("E-73 a salesperson sees only their own work", () => {
  it("CRM-10 a lead they add is theirs, and each session lists only its own records", async () => {
    const { amal, nimali, a, n } = await twoSalespeople();
    expect([a.ownerId, n.ownerId]).toEqual([amal.user.id, nimali.user.id]);
    await logActivity(
      nimali.actor,
      { type: "call", subject: "Nimali's call", occurredAt: NOW, companyId: n.companyId },
      NOW,
    );

    // Both sessions at the same moment: neither answer may carry the other's records.
    const lists = async (x: UserActor) => ({
      opportunities: (await listOpportunities(x, { includeClosed: true })).map((r) => r.company.name),
      leads: (await listLeads(x)).map((r) => r.companyName),
      proposals: (await listProposals(x)).map((r) => r.opportunity.company.name),
      companies: (await listCompanies(x)).map((r) => r.name),
      contacts: (await listContacts(x)).map((r) => r.company.name),
      options: (await companyOptions(x)).map((r) => r.name),
      activities: (await listActivities(x)).map((r) => r.company.name),
      owners: (await crmOwnerOptions(x)).map((r) => r.id),
    });
    const [forAmal, forNimali] = await Promise.all([lists(amal.actor), lists(nimali.actor)]);
    const only = (name: string) => ({
      opportunities: [name],
      leads: [name],
      proposals: [name],
      companies: [name],
      contacts: [name],
      options: [name],
    });
    expect(forAmal).toEqual({ ...only("Amal Traders"), activities: [], owners: [amal.user.id] });
    expect(forNimali).toEqual({ ...only("Nimali Exports"), activities: ["Nimali Exports"], owners: [nimali.user.id] });
    // Asking for a colleague's records by filter or search gives nothing.
    expect(await listOpportunities(amal.actor, { ownerId: nimali.user.id })).toEqual([]);
    expect(await listCompanies(amal.actor, { q: "Nimali" })).toEqual([]);
  });

  it("SEC-S3 the scope follows the signed-in session: each session token answers with its own person", async () => {
    const { amal, nimali } = await twoSalespeople();
    const meta = { ip: "203.0.113.10", userAgent: "vitest" };
    // Two people, two devices for one of them: three sessions open together.
    const people = [amal.user.id, nimali.user.id, amal.user.id];
    const tokens = await Promise.all(people.map((id) => createSession(id, "password", meta)));
    expect(new Set(tokens).size).toBe(3);
    const seen = await Promise.all(
      tokens.map(async (t) => {
        const r = await validateSession(t, meta);
        if (!r.ok) throw new Error(r.problem);
        return [...new Set((await listOpportunities(r.actor)).map((o) => o.ownerId))];
      }),
    );
    expect(seen).toEqual(people.map((id) => [id]));
    // Signing one session out leaves the others signed in, each still with its own work.
    await revokeSession(tokens[0], "test");
    expect((await validateSession(tokens[0], meta)).ok).toBe(false);
    expect((await validateSession(tokens[1], meta)).ok).toBe(true);
  });

  it("a colleague's record answers “not found”, to read or to change, and nothing changes", async () => {
    const { amal, a, n } = await twoSalespeople();
    const x = amal.actor;
    const denied: [string, () => Promise<unknown>][] = [
      ["opportunity", () => getOpportunity(x, n.opportunityId)],
      ["proposal", () => getProposal(x, n.proposal.id)],
      ["company", () => getCompany(x, n.companyId)],
      ["PDF", () => generateProposalPdf(x, n.proposal.id, NOW)],
      ["edit opportunity", () => updateOpportunity(x, n.opportunityId, { title: "Taken over", version: n.version })],
      ["move stage", () => moveStage(x, n.opportunityId, "CONTACTED", n.version)],
      ["lose", () => markLost(x, n.opportunityId, { lostReasonId: "x", lostNotes: "gone", version: n.version })],
      ["reopen", () => reopenOpportunity(x, n.opportunityId)],
      ["new proposal", () => createProposal(x, n.opportunityId, LINES, NOW)],
      ["edit proposal", () => updateDraft(x, n.proposal.id, LINES, n.proposal.version)],
      ["revise", () => reviseProposal(x, n.proposal.id, "minor", NOW)],
      ["discount", () => requestDiscountApproval(x, n.proposal.id, NOW)],
      ["send", () => sendProposal(x, n.proposal.id, n.proposal.version, NOW)],
      ["decide", () => decideProposal(x, n.proposal.id, "accepted", n.proposal.version, NOW)],
      [
        "activity on the deal",
        () =>
          logActivity(
            x,
            {
              type: "call",
              subject: "Poach",
              occurredAt: NOW,
              companyId: n.companyId,
              opportunityId: n.opportunityId,
              nextAction: "Call",
              nextFollowUpAt: NOW,
            },
            NOW,
          ),
      ],
      [
        "activity on the company",
        () => logActivity(x, { type: "note", subject: "Poach", occurredAt: NOW, companyId: n.companyId }, NOW),
      ],
      ["edit company", () => updateCompany(x, n.companyId, { name: "Mine now" }, 1)],
      ["merge", () => mergeCompanies(x, a.companyId, n.companyId)],
      ["add contact", () => createContact(x, { companyId: n.companyId, name: "Spy", phone: "0779999999" })],
      [
        "edit contact",
        () => updateContact(x, n.contactId, { companyId: n.companyId, name: "Changed", phone: "0772222222" }, 1),
      ],
      [
        "move own contact there",
        () => updateContact(x, a.contactId, { companyId: n.companyId, name: "Moved", phone: "0771111111" }, 1),
      ],
      [
        "link a lead to it",
        () =>
          createLead(x, {
            companyName: "Other",
            contactName: "Other",
            position: "Dir",
            phone: "0773333333",
            industry: "IT",
            sourceKey: "website",
            linkCompanyId: n.companyId,
          }),
      ],
    ];
    for (const [what, run] of denied) await expect(run(), what).rejects.toBeInstanceOf(NotFoundError);
    expect(await prisma.opportunity.findUniqueOrThrow({ where: { id: n.opportunityId } })).toMatchObject({
      stage: "NEW_LEAD",
      version: n.version,
    });
    expect(await prisma.proposal.count({ where: { opportunityId: n.opportunityId } })).toBe(1);
    expect(await prisma.activity.count()).toBe(0);
  });

  it("CRM-11 a duplicate of a colleague's client is stopped without showing whose it is; they give work only to themselves", async () => {
    const { amal, nimali, a } = await twoSalespeople();
    const dup = {
      companyName: "Nimali Exports",
      contactName: "Someone",
      position: "Dir",
      phone: "0772222222",
      industry: "IT",
      sourceKey: "website",
    };
    const error = await createLead(amal.actor, dup).catch((e: Error) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).not.toMatch(/Nimali/);
    await expect(createCompany(amal.actor, { name: "Nimali Exports" })).rejects.toThrow(/another salesperson/);
    // Their own duplicate is still offered as a link (CRM-S10).
    expect(await createLead(amal.actor, { ...dup, companyName: "Amal Traders", phone: "0771111111" })).toMatchObject({
      status: "duplicate",
    });
    await expect(
      createLead(amal.actor, { ...dup, companyName: "Fresh Co", phone: "0774444444", ownerId: nimali.user.id }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      updateOpportunity(amal.actor, a.opportunityId, { ownerId: nimali.user.id, version: a.version }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a shared company shows each of them only their own deal in it", async () => {
    const { amal, nimali, n } = await twoSalespeople();
    const { actor: owner } = await userWithActor(["owner"]);
    const second = await createLead(
      owner,
      {
        companyName: "Nimali Exports",
        contactName: "Branch",
        position: "Mgr",
        phone: "0775555555",
        industry: "IT",
        sourceKey: "website",
        linkCompanyId: n.companyId,
        ownerId: amal.user.id,
      },
      { now: NOW },
    );
    if (second.status !== "created") throw new Error("expected created");
    const seen = await getCompany(amal.actor, n.companyId);
    expect(seen.company.opportunities.map((o) => o.id)).toEqual([second.opportunityId]);
    expect(seen.timeline.some((t) => t.href?.includes(n.opportunityId) || t.href?.includes(n.proposal.id))).toBe(false);
    expect((await getCompany(nimali.actor, n.companyId)).company.opportunities.map((o) => o.id)).toEqual([
      n.opportunityId,
    ]);
    await expect(
      mergeCompanies(amal.actor, n.companyId, (await createCompany(amal.actor, { name: "Zenith Holdings" })).id),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("DOC-S6 files and documents follow the record: a colleague's sent proposal and client papers stay closed", async () => {
    const { amal, nimali, n } = await twoSalespeople();
    const { actor: owner } = await userWithActor(["owner"]);
    const sent = await sendProposal(nimali.actor, n.proposal.id, n.proposal.version, NOW);
    await addDocument(
      owner,
      {
        title: "2026-11-20_BIZmaster_Policy_v1.0.pdf",
        category: 1,
        docType: "Policy",
        url: "https://example.com/policy",
      },
      null,
      NOW,
    );
    await expect(readStoredFile(amal.actor, sent.fileId)).rejects.toBeInstanceOf(NotFoundError);
    expect((await readStoredFile(nimali.actor, sent.fileId)).type).toBe("application/pdf");
    const titles = async (x: UserActor) => (await listDocuments(x)).map((d) => d.docType).sort();
    expect(await titles(amal.actor)).toEqual(["Policy"]);
    expect(await titles(nimali.actor)).toEqual(["Policy", "Proposal", "Shortcut"]);
  });

  it("DSH-S1 dashboards: own sales numbers only; company-wide customer and project numbers are closed", async () => {
    const { amal, nimali, a, n } = await twoSalespeople();
    const x = amal.actor;
    await updateOpportunity(nimali.actor, (await listOpportunities(nimali.actor))[0].id, {
      potentialValue: "900000",
      version: (await listOpportunities(nimali.actor))[0].version,
    });
    await updateOpportunity(x, a.opportunityId, { potentialValue: "100000", version: a.version });
    const d = await dashboard(x, "sales", undefined, {}, NOW);
    expect(d.tiles.find((t) => t.key === "sales.pipeline_value")?.value).toBe("100000");
    expect((d.widgets as { pipeline: { count: number }[] }).pipeline.reduce((t, b) => t + b.count, 0)).toBe(1);
    expect(d.tiles.every((t) => !t.drill)).toBe(true);
    // A colleague's meeting and first contact count for the colleague only.
    await logActivity(
      nimali.actor,
      {
        type: "meeting",
        subject: "Demo",
        occurredAt: NOW,
        twoWay: true,
        outcome: "Good",
        companyId: n.companyId,
        opportunityId: n.opportunityId,
        nextAction: "Follow up",
        nextFollowUpAt: at("2026-11-25T10:00:00"),
      },
      NOW,
    );
    const tile = async (who: UserActor, key: string) =>
      (await dashboard(who, "sales", undefined, {}, NOW)).tiles.find((t) => t.key === key)?.value;
    for (const key of ["sales.contacted", "sales.meetings"])
      expect([await tile(x, key), await tile(nimali.actor, key)], key).toEqual(["0", "1"]);
    expect(visibleDomains(x)).toEqual(["sales"]);
    expect((await dashboardFilters(x)).owners.map((o) => o.id)).toEqual([amal.user.id]);
    await expect(dashboard(x, "sales", undefined, { ownerId: nimali.user.id }, NOW)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    for (const domain of ["customers", "operations"] as const)
      await expect(dashboard(x, domain, undefined, {}, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    for (const key of [
      "sales.pipeline_value",
      "customers.active",
      "ops.active_projects",
      "health.renewals_paid_on_time",
    ])
      await expect(drillDown(x, key, undefined, NOW), key).rejects.toBeInstanceOf(ForbiddenError);
    expect((await drillDown(x, "health.open_opps_complete", undefined, NOW)).rows.map((r) => r.label)).toEqual([
      expect.stringContaining("Amal Traders"),
    ]);
  });
});

describe("E-73 everyone else", () => {
  it("the lead of an active team also sees that team, and loses it when the team closes", async () => {
    const { amal, nimali, n } = await twoSalespeople();
    const lead = await createUser(["sales"]);
    const team = await prisma.salesTeam.create({ data: { name: "Colombo", leadId: lead.id } });
    await prisma.user.update({ where: { id: nimali.user.id }, data: { salesTeamId: team.id } });
    const x = await actorFor(lead.id);
    expect((await listOpportunities(x)).map((o) => o.ownerId)).toEqual([nimali.user.id]);
    expect((await getProposal(x, n.proposal.id)).proposal.id).toBe(n.proposal.id);
    expect((await crmOwnerOptions(x)).map((o) => o.id).sort()).toEqual([lead.id, nimali.user.id].sort());
    await prisma.salesTeam.update({ where: { id: team.id }, data: { active: false } });
    expect(await listOpportunities(await actorFor(lead.id))).toEqual([]);
    expect((await listOpportunities(amal.actor)).map((o) => o.ownerId)).toEqual([amal.user.id]);
  });

  it("the Owner still sees everyone's; a handed-over opportunity moves from one salesperson to the other", async () => {
    const { amal, nimali, n } = await twoSalespeople();
    const { actor: owner } = await userWithActor(["owner"]);
    expect(await listOpportunities(owner)).toHaveLength(2);
    expect(await listLeads(owner)).toHaveLength(2);
    expect(visibleDomains(owner)).toContain("customers");
    await updateOpportunity(owner, n.opportunityId, { ownerId: amal.user.id, version: n.version });
    expect(await listOpportunities(amal.actor)).toHaveLength(2);
    expect((await getProposal(amal.actor, n.proposal.id)).proposal.id).toBe(n.proposal.id);
    expect(await listOpportunities(nimali.actor)).toEqual([]);
  });
});
