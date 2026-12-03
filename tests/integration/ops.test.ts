/** Ch.04 Client lifecycle & operations: OPS-S1..S11 + OPS-02/05/09/10/11. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { emitEvent } from "@/server/events/outbox";
import { cancelDeal } from "@/server/services/ops/onboarding";
import {
  DefinitionOfDoneError,
  addLesson,
  confirmIssuesResolved,
  getProject,
  moveProjectStage,
  recordClientAcceptance,
  recordExecutionChecks,
  recordRenewalDecision,
  runMilestoneJobs,
  saveHandover,
  signOffScope,
  workload,
} from "@/server/services/ops/projects";
import {
  clientLifecycle,
  completeHealthCheck,
  createUpsellFromHealthCheck,
  getClient,
  toggleOnboardingItem,
} from "@/server/services/ops/clients";
import { createTicket, runSlaChecks, updateTicket } from "@/server/services/ops/support";
import { actorFor, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const PDF = { name: "scope.pdf", bytes: Buffer.from("%PDF-1.4\n% signed scope\n") };

async function team(now = new Date()) {
  const owner = await userWithActor(["owner"], { now });
  const sales = await userWithActor(["sales"], { now });
  const ops = await userWithActor(["admin_ops"], { now });
  const finance = await userWithActor(["finance"], { now });
  return { owner, sales, ops, finance };
}

let seq = 0;
/** A won deal (as markWon leaves it) + its deal.won event, dispatched. */
async function winDeal(
  ownerId: string,
  opts: { companyId?: string; terms?: "50_50" | "100_advance"; recurring?: boolean } = {},
) {
  seq++;
  const company = opts.companyId
    ? await prisma.company.findUniqueOrThrow({ where: { id: opts.companyId } })
    : await prisma.company.create({ data: { name: `Kandy Motors ${seq}`, normalizedName: `kandy motors ${seq}` } });
  await prisma.contact.create({
    data: { companyId: company.id, name: "Sunil", email: `sunil${seq}@kandymotors.lk`, isDecisionMaker: true },
  });
  const website = await prisma.serviceCatalogItem.findUniqueOrThrow({ where: { key: "website" } });
  const hosting = await prisma.serviceCatalogItem.findUniqueOrThrow({ where: { key: "hosting_annual" } });
  const opp = await prisma.opportunity.create({
    data: {
      number: `OPP-2026-${String(seq).padStart(4, "0")}`,
      companyId: company.id,
      title: "New website",
      ownerId,
      stage: "WON",
      closedAt: new Date(),
    },
  });
  const terms = opts.terms ?? "50_50";
  const schedule =
    terms === "50_50"
      ? [
          { label: "50% advance", pct: 50, trigger: "on_signing" },
          { label: "50% on go-live", pct: 50, trigger: "on_golive" },
        ]
      : [{ label: "100% advance", pct: 100, trigger: "on_signing" }];
  const deal = await prisma.deal.create({
    data: {
      number: `DEAL-2026-${String(seq).padStart(4, "0")}`,
      opportunityId: opp.id,
      outcome: "won",
      finalValue: "300000",
      paymentTerms: terms,
      paymentSchedule: schedule,
      contractUrl: "https://drive.example.com/contract",
      wonAt: new Date(),
      lines: {
        create: [
          {
            catalogItemId: website.id,
            description: "Business website",
            quantity: "1",
            unitPrice: "300000",
            lineTotal: "300000",
          },
          ...(opts.recurring
            ? [
                {
                  catalogItemId: hosting.id,
                  description: "Hosting (annual)",
                  quantity: "1",
                  unitPrice: "25000",
                  lineTotal: "25000",
                  isRecurring: true,
                  recurringKind: "hosting" as const,
                  billingCycle: "annual" as const,
                },
              ]
            : []),
        ],
      },
    },
  });
  await prisma.$transaction((tx) =>
    emitEvent(tx, {
      type: "deal.won",
      entityType: "Deal",
      entityId: deal.id,
      actor: null,
      payload: { companyId: company.id },
    }),
  );
  await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
  const project = await prisma.project.findFirstOrThrow({ where: { dealId: deal.id }, include: { milestones: true } });
  return { company, deal, project };
}

describe("OPS-S1 deal won (50/50) → onboarding in one go", () => {
  it("creates the client, queued folders, a project from the template, two invoice drafts (one tied to go-live) — nothing sent", async () => {
    const { sales } = await team();
    const { company, deal, project } = await winDeal(sales.user.id, { recurring: true });
    const client = await prisma.client.findUniqueOrThrow({ where: { companyId: company.id } });
    expect(client.status).toBe("onboarding");
    expect(client.accountManagerId).toBe(sales.user.id);
    expect((await prisma.company.findUniqueOrThrow({ where: { id: company.id } })).isClient).toBe(true);
    const folders = await prisma.documentLink.findMany({
      where: { linkedEntityId: company.id, docType: "folder" },
      orderBy: { title: "asc" },
    });
    expect(folders.map((f) => f.title)).toEqual([
      `05 Clients/${company.name}`,
      `05 Clients/${company.name}/Approvals`,
      `05 Clients/${company.name}/Contracts`,
      `05 Clients/${company.name}/Service history`,
    ]);
    expect(folders.every((f) => f.syncStatus === "queued")).toBe(true);
    expect(project.stage).toBe("planning");
    expect(project.milestones.length).toBeGreaterThanOrEqual(3);
    const invoices = await prisma.invoice.findMany({ where: { dealId: deal.id }, orderBy: { createdAt: "asc" } });
    expect(invoices.map((i) => [i.scheduleLabel, i.total.toString(), i.status])).toEqual([
      ["50% advance", "150000", "draft"],
      ["50% on go-live", "150000", "draft"],
    ]);
    const goLive = project.milestones.find((m) => m.stage === "go_live")!;
    expect(goLive.invoiceId).toBe(invoices[1].id);
    expect(invoices.every((i) => i.number === null && i.sentAt === null)).toBe(true);
    const renewal = await prisma.renewalItem.findFirstOrThrow({ where: { clientCompanyId: company.id } });
    expect(renewal).toMatchObject({ ownership: "client_billable", status: "draft", kind: "hosting" });
    const draft = await prisma.emailDraft.findFirstOrThrow({ where: { relatedEntityId: client.id } });
    expect(draft.status).toBe("draft");
    expect(
      (await prisma.onboardingChecklistItem.findMany({ where: { clientId: client.id } })).map((i) => i.key),
    ).toEqual(["welcome", "requirements", "access", "kickoff"]);
  });

  it("OPS-S2 a second deal for an existing client adds a project only", async () => {
    const { sales } = await team();
    const first = await winDeal(sales.user.id);
    await winDeal(sales.user.id, { companyId: first.company.id, terms: "100_advance" });
    expect(await prisma.client.count({ where: { companyId: first.company.id } })).toBe(1);
    expect(
      await prisma.documentLink.count({
        where: { linkedEntityId: first.company.id, docType: "folder", title: `05 Clients/${first.company.name}` },
      }),
    ).toBe(1);
    expect(await prisma.project.count({ where: { client: { companyId: first.company.id } } })).toBe(2);
  });
});

describe("OPS-S3 / OPS-S4 / OPS-S5 definitions of done", () => {
  it("blocks each stage until its definition of done; go-live lists the missing handover items; acceptance readies the invoice", async () => {
    const { sales, ops } = await team();
    const { project, deal } = await winDeal(sales.user.id);
    await expect(moveProjectStage(ops.actor, project.id, "execution", project.version)).rejects.toBeInstanceOf(
      DefinitionOfDoneError,
    );
    await expect(moveProjectStage(ops.actor, project.id, "go_live", project.version)).rejects.toThrow(
      /one stage at a time/,
    );
    await signOffScope(ops.actor, project.id, { signedOn: "2026-11-27", signer: "Sunil Perera", file: PDF });
    let p = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    p = await moveProjectStage(ops.actor, project.id, "execution", p.version);
    await recordExecutionChecks(ops.actor, project.id, { qaPassed: true, feedbackLogged: true });
    p = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    p = await moveProjectStage(ops.actor, project.id, "go_live", p.version);
    await recordClientAcceptance(ops.actor, project.id, { acceptedOn: "2026-11-28", acceptedBy: "Sunil Perera" });
    p = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    try {
      await moveProjectStage(ops.actor, project.id, "support", p.version);
      throw new Error("expected a block");
    } catch (e) {
      expect(e).toBeInstanceOf(DefinitionOfDoneError);
      expect((e as DefinitionOfDoneError).missing[0]).toContain(
        "documentation, training notes, support contacts, credential references, renewal date",
      );
    }
    await expect(
      saveHandover(ops.actor, project.id, {
        credentialReferences: [{ system: "cPanel", vaultReference: "password: hunter2" }],
      }),
    ).rejects.toThrow(/vault/);
    const h = await saveHandover(ops.actor, project.id, {
      documentationUrl: "https://docs.example.com/site",
      trainingNotesUrl: "https://docs.example.com/training",
      supportContacts: "support@bizmastersolutions.lk",
      credentialReferences: [{ system: "cPanel", vaultReference: "1Password › Clients › Kandy Motors › cPanel" }],
      renewalDate: "2027-11-28",
    });
    expect(h.missing).toEqual([]);
    p = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    p = await moveProjectStage(ops.actor, project.id, "support", p.version);
    expect(p.stage).toBe("support");
    // OPS-S5
    const goLiveInvoice = await prisma.invoice.findFirstOrThrow({
      where: { dealId: deal.id, scheduleLabel: "50% on go-live" },
    });
    expect(goLiveInvoice.status).toBe("ready");
    const client = await prisma.client.findUniqueOrThrow({ where: { id: project.clientId } });
    expect(client.status).toBe("active");
    const hc = await prisma.healthCheck.findFirstOrThrow({ where: { clientId: client.id, type: "golive_plus_30" } });
    expect(hc.dueAt.toISOString().slice(0, 10)).toBe("2026-12-28");
    expect(await prisma.notification.count({ where: { title: "Invoice ready for approval" } })).toBeGreaterThan(0);
  });

  it("OPS-S11 closing needs the renewal decision and a lesson; a lesson linked to an SOP gives its owner a review task", async () => {
    const { sales, ops, owner } = await team();
    const { project } = await winDeal(sales.user.id);
    await prisma.project.update({ where: { id: project.id }, data: { stage: "renewal" } });
    const sop = await prisma.sop.create({
      data: { title: "Website delivery", ownerId: owner.user.id, reviewDueAt: new Date("2027-06-01T00:00:00Z") },
    });
    let p = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    await expect(moveProjectStage(ops.actor, project.id, "closed", p.version)).rejects.toThrow(
      /renewal decision.*lesson/,
    );
    await recordRenewalDecision(ops.actor, project.id, "renew", "Client renews hosting yearly");
    await addLesson(ops.actor, project.id, "Collect all product photos before the build starts", sop.id);
    p = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    p = await moveProjectStage(ops.actor, project.id, "closed", p.version);
    expect(p.stage).toBe("closed");
    expect(
      await prisma.task.count({ where: { ownerId: owner.user.id, relatedEntityType: "Sop", relatedEntityId: sop.id } }),
    ).toBe(1);
  });

  it("issues must be closed or scheduled before leaving support", async () => {
    const { sales, ops } = await team();
    const { project } = await winDeal(sales.user.id);
    await prisma.project.update({ where: { id: project.id }, data: { stage: "support" } });
    const t = await createTicket(ops.actor, {
      clientId: project.clientId,
      projectId: project.id,
      title: "Contact form broken",
      description: "Form returns 500",
    });
    // Its next step is overdue — neither closed nor scheduled.
    await prisma.supportTicket.update({
      where: { id: t.id },
      data: { nextActionDueAt: new Date(Date.now() - 86400_000) },
    });
    await confirmIssuesResolved(ops.actor, project.id);
    const p = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    await expect(moveProjectStage(ops.actor, project.id, "renewal", p.version)).rejects.toThrow(/open ticket/);
  });
});

describe("OPS-06 / OPS-S6 / OPS-S7 health checks", () => {
  it("a score ≤ 2 flags the client at risk with a task and the Owner told; upsell notes → one-click opportunity", async () => {
    const { sales, owner } = await team();
    const { project } = await winDeal(sales.user.id);
    const hc = await prisma.healthCheck.create({
      data: {
        clientId: project.clientId,
        type: "golive_plus_30",
        dueAt: new Date("2026-12-28T00:00:00Z"),
        ownerId: sales.user.id,
      },
    });
    await completeHealthCheck(sales.actor, hc.id, {
      valueScore: 2,
      satisfactionScore: 2,
      usageScore: 2,
      paymentScore: 2,
      upsellNotes: "Wants a mobile app for customers",
    });
    const client = await prisma.client.findUniqueOrThrow({ where: { id: project.clientId } });
    expect(client.status).toBe("at_risk");
    expect(client.healthScore?.toString()).toBe("2");
    expect(
      await prisma.task.count({ where: { sourceKey: `client:${client.id}:at-risk:${hc.id}`, ownerId: sales.user.id } }),
    ).toBe(1);
    expect(await prisma.notification.count({ where: { userId: owner.user.id, title: "Client at risk" } })).toBe(1);
    expect(
      await prisma.healthCheck.count({ where: { clientId: client.id, type: "quarterly", completedAt: null } }),
    ).toBe(1);
    const opp = await createUpsellFromHealthCheck(sales.actor, hc.id);
    expect(opp).toMatchObject({ type: "upsell", stage: "NEW_LEAD", ownerId: sales.user.id });
    await expect(createUpsellFromHealthCheck(sales.actor, hc.id)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("OPS-S8 late milestones", () => {
  it("reminds the PM once, then escalates to the Owner after 3 working days", async () => {
    const { sales, owner } = await team();
    const { project } = await winDeal(sales.user.id);
    const m = project.milestones[0];
    await prisma.milestone.update({ where: { id: m.id }, data: { dueDate: new Date("2026-12-01T00:00:00Z") } });
    expect(await runMilestoneJobs(at("2026-12-02T09:00:00"))).toMatchObject({ reminded: 1, escalated: 0 });
    expect(await runMilestoneJobs(at("2026-12-03T09:00:00"))).toMatchObject({ reminded: 0, escalated: 0 });
    expect(await runMilestoneJobs(at("2026-12-07T09:00:00"))).toMatchObject({ escalated: 1 });
    expect(
      await prisma.notification.count({ where: { userId: owner.user.id, title: "Milestone late 3+ working days" } }),
    ).toBe(1);
  });
});

describe("OPS-S9 deal cancelled before delivery", () => {
  it("cancels the project and renewal drafts, discards drafts, sends issued invoices to the Owner for voiding", async () => {
    const { sales, finance } = await team();
    const { deal, project, company } = await winDeal(sales.user.id, { recurring: true });
    const advance = await prisma.invoice.findFirstOrThrow({ where: { dealId: deal.id, scheduleLabel: "50% advance" } });
    await prisma.invoice.update({
      where: { id: advance.id },
      data: {
        status: "sent",
        number: "INV-2026-0099",
        issueDate: new Date("2026-11-27T00:00:00Z"),
        nextAction: "Collect",
        nextActionDueAt: new Date(),
      },
    });
    await expect(cancelDeal(finance.actor, deal.id, "Client changed their mind before kickoff")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const r = await cancelDeal(sales.actor, deal.id, "Client changed their mind before kickoff");
    expect(r.voidRequests).toBe(1);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).stage).toBe("cancelled");
    expect(
      (await prisma.invoice.findFirstOrThrow({ where: { dealId: deal.id, scheduleLabel: "50% on go-live" } })).status,
    ).toBe("void");
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("sent");
    expect(
      await prisma.approvalRequest.count({ where: { type: "invoice_void", subjectId: advance.id, status: "pending" } }),
    ).toBe(1);
    expect((await prisma.renewalItem.findFirstOrThrow({ where: { clientCompanyId: company.id } })).status).toBe(
      "cancelled",
    );
    expect(
      await prisma.auditLog.count({ where: { action: "deal.cancel", entityId: deal.id, outcome: "success" } }),
    ).toBe(1);
    expect(
      await prisma.auditLog.count({ where: { action: "deal.cancel", entityId: deal.id, outcome: "denied" } }),
    ).toBe(1);
  });
});

describe("OPS-08 / OPS-S10 support SLAs", () => {
  it("an urgent ticket gets a 4-working-hour SLA; a breach goes to the PM, then the Owner", async () => {
    const { sales, ops, owner } = await team();
    const { project } = await winDeal(sales.user.id);
    const t0 = at("2026-11-30T09:00:00");
    const t = await createTicket(
      ops.actor,
      {
        clientId: project.clientId,
        projectId: project.id,
        title: "Site is down",
        description: "Homepage returns 502",
        priority: "urgent",
      },
      t0,
    );
    expect(t.number).toBe("TKT-2026-0001");
    expect(t.slaDueAt.toISOString()).toBe(at("2026-11-30T13:00:00").toISOString());
    expect(await runSlaChecks(at("2026-11-30T12:00:00"))).toMatchObject({ breached: 0 });
    expect(await runSlaChecks(at("2026-11-30T13:30:00"))).toMatchObject({ breached: 1 });
    expect(await prisma.task.count({ where: { sourceKey: `ticket:${t.id}:breach`, ownerId: project.pmId } })).toBe(1);
    expect(await runSlaChecks(at("2026-12-01T09:00:00"))).toMatchObject({ escalated: 1 });
    expect(
      await prisma.notification.count({ where: { userId: owner.user.id, title: "Support ticket still breached" } }),
    ).toBe(1);
    const latest = await prisma.supportTicket.findUniqueOrThrow({ where: { id: t.id } });
    const resolved = await updateTicket(ops.actor, t.id, { status: "resolved", version: latest.version });
    expect(resolved.resolvedAt).not.toBeNull();
  });
});

describe("access, onboarding, lifecycle and workload", () => {
  it("limited Projects sees only their own projects and can't run someone else's", async () => {
    const { sales, ops } = await team();
    const other = await userWithActor(["sales"]);
    const { project } = await winDeal(sales.user.id);
    await expect(getProject(other.actor, project.id)).rejects.toThrow(/not found/i);
    const crew = await userWithActor(["project_team"]);
    await prisma.projectMember.create({ data: { projectId: project.id, userId: crew.user.id } });
    const view = await getProject(crew.actor, project.id);
    expect(view.canEdit).toBe(false);
    await expect(
      signOffScope(crew.actor, project.id, { signedOn: "2026-11-27", signer: "X Y", file: PDF }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await workload(ops.actor)).rows.length).toBeGreaterThan(0);
    await expect(workload(crew.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("OPS-02 onboarding checklist refuses passwords; OPS-11 lifecycle shows the 13 stages with the current one", async () => {
    const { sales } = await team();
    const { project } = await winDeal(sales.user.id);
    const { client } = await getClient(sales.actor, project.clientId);
    const access = client.onboardingItems.find((i) => i.key === "access")!;
    await expect(toggleOnboardingItem(sales.actor, access.id, true, "password: abc123")).rejects.toThrow(/C-6/);
    await toggleOnboardingItem(sales.actor, access.id, true, "Hosting login in 1Password › Clients");
    const life = await clientLifecycle(await actorFor(sales.user.id), project.clientId);
    expect(life.steps.map((s) => s.stage)).toHaveLength(13);
    expect(life.steps[life.current].stage).toBe("Deliver");
  });
});
