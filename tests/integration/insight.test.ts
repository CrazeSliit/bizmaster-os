/** Ch.09 Dashboards and review packs: DSH-S1..S4 + MGT-05 drill-down and 7.9 review cadences. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { DOMAINS, dashboard, drillDown, visibleDomains } from "@/server/services/dashboards";
import {
  generatePack,
  getPack,
  listPacks,
  runMonthlyPack,
  runQuarterlyPack,
  runWeeklyPack,
} from "@/server/services/reviews";
import { approveInvoice, createCreditNote, createInvoiceDraft, sendInvoice } from "@/server/services/finance/invoices";
import { recordPayment } from "@/server/services/finance/payments";
import { createTask } from "@/server/services/tasks";
import { DRILLS } from "@/server/kpi/drill";
import { dec } from "@/lib/money";
import { actorFor, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const day = (key: string) => new Date(`${key}T00:00:00Z`);
const NOW = at("2026-11-27T10:00:00");
const NEXT = { nextAction: "Follow up", nextActionDueAt: at("2026-12-02T10:00:00") };

async function team(now = NOW) {
  const owner = await userWithActor(["owner"], { now });
  const sales = await userWithActor(["sales"], { now });
  const finance = await userWithActor(["finance"], { now });
  const ops = await userWithActor(["admin_ops"], { now });
  return { owner, sales, finance, ops };
}

let seq = 0;
const n = (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, "0")}`;

/** A month of activity touching every drillable KPI (November 2026). */
async function world(t: Awaited<ReturnType<typeof team>>) {
  const ownerId = t.owner.user.id;
  const a = await prisma.company.create({
    data: { name: "Lanka Tiles", normalizedName: "lanka tiles", email: "accounts@lankatiles.lk" },
  });
  const b = await prisma.company.create({ data: { name: "Galle Spice", normalizedName: "galle spice" } });

  // Leads: on time, late, never contacted (deadline passed), and one from October.
  await prisma.lead.create({
    data: {
      number: n("LEAD"),
      companyName: "Lanka Tiles",
      contactName: "Nimal",
      ownerId,
      createdAt: at("2026-11-03T09:00:00"),
      firstContactDueAt: at("2026-11-04T09:00:00"),
      firstContactedAt: at("2026-11-03T15:00:00"),
    },
  });
  await prisma.lead.create({
    data: {
      number: n("LEAD"),
      companyName: "Galle Spice",
      contactName: "Sita",
      ownerId,
      createdAt: at("2026-11-10T09:00:00"),
      firstContactDueAt: at("2026-11-11T09:00:00"),
      firstContactedAt: at("2026-11-12T11:00:00"),
    },
  });
  await prisma.lead.create({
    data: {
      number: n("LEAD"),
      companyName: "Kandy Motors",
      contactName: "Sunil",
      ownerId,
      createdAt: at("2026-11-20T09:00:00"),
      firstContactDueAt: at("2026-11-21T09:00:00"),
    },
  });
  await prisma.lead.create({
    data: {
      number: n("LEAD"),
      companyName: "Old Lead",
      contactName: "Old",
      ownerId,
      createdAt: at("2026-10-20T09:00:00"),
      firstContactDueAt: at("2026-10-21T09:00:00"),
    },
  });

  // Pipeline: LKR at the stage default, USD with an explicit probability; won + lost this month.
  const o1 = await prisma.opportunity.create({
    data: {
      number: n("OPP"),
      companyId: a.id,
      title: "Website",
      ownerId,
      stage: "QUALIFIED",
      potentialValue: "200000",
      ...NEXT,
    },
  });
  await prisma.opportunity.create({
    data: {
      number: n("OPP"),
      companyId: b.id,
      title: "ERP",
      ownerId,
      stage: "NEGOTIATION",
      potentialValue: "1000",
      currency: "USD",
      fxRate: "300",
      probability: 50,
      ...NEXT,
    },
  });
  await prisma.opportunity.create({
    data: {
      number: n("OPP"),
      companyId: a.id,
      title: "SEO retainer",
      ownerId,
      stage: "NEW_LEAD",
      type: "upsell",
      createdAt: at("2026-11-15T10:00:00"),
      ...NEXT,
    },
  });
  const won = await prisma.opportunity.create({
    data: {
      number: n("OPP"),
      companyId: b.id,
      title: "Brand refresh",
      ownerId,
      stage: "WON",
      potentialValue: "150000",
      closedAt: at("2026-11-18T10:00:00"),
    },
  });
  await prisma.opportunity.create({
    data: {
      number: n("OPP"),
      companyId: a.id,
      title: "App",
      ownerId,
      stage: "LOST",
      potentialValue: "90000",
      closedAt: at("2026-11-19T10:00:00"),
    },
  });
  await prisma.deal.create({
    data: {
      number: n("DEAL"),
      opportunityId: won.id,
      outcome: "won",
      finalValue: "140000",
      paymentTerms: "100_advance",
      paymentSchedule: [],
      wonAt: at("2026-11-18T10:00:00"),
    },
  });
  // Qualified twice in the month — counts once.
  await prisma.opportunityStageChange.createMany({
    data: [
      { opportunityId: o1.id, toStage: "QUALIFIED", at: at("2026-11-05T10:00:00") },
      { opportunityId: o1.id, toStage: "QUALIFIED", at: at("2026-11-08T10:00:00") },
    ],
  });
  await prisma.activity.create({
    data: {
      type: "meeting",
      subject: "Discovery",
      occurredAt: at("2026-11-06T10:00:00"),
      companyId: a.id,
      opportunityId: o1.id,
      ownerId,
    },
  });
  await prisma.activity.create({
    data: { type: "call", subject: "Check-in", occurredAt: at("2026-11-06T12:00:00"), companyId: a.id, ownerId },
  });
  await prisma.proposal.create({
    data: {
      number: n("PRO"),
      opportunityId: o1.id,
      validUntil: at("2026-12-20T00:00:00"),
      ownerId,
      status: "sent",
      sentAt: at("2026-11-09T10:00:00"),
      ...NEXT,
    },
  });

  // Finance: one invoice already overdue, one current; a payment and a credit note.
  const early = at("2026-11-05T10:00:00");
  const f1 = await actorFor(t.finance.user.id, { now: early });
  const d1 = await createInvoiceDraft(
    f1,
    {
      companyId: a.id,
      dueDate: "2026-11-15",
      lines: [{ description: "Website — 50% advance", quantity: "1", unitPrice: "100000" }],
    },
    early,
  );
  const a1 = await approveInvoice(f1, d1.id, d1.version, early);
  await sendInvoice(f1, a1.id, a1.version, early);
  const f2 = await actorFor(t.finance.user.id, { now: NOW });
  const d2 = await createInvoiceDraft(
    f2,
    {
      companyId: b.id,
      dueDate: "2026-12-10",
      lines: [{ description: "Brand refresh", quantity: "2", unitPrice: "35000" }],
    },
    NOW,
  );
  const a2 = await approveInvoice(f2, d2.id, d2.version, NOW);
  await sendInvoice(f2, a2.id, a2.version, NOW);
  await recordPayment(
    f2,
    {
      companyId: a.id,
      amount: "40000",
      method: "bank",
      receivedOn: "2026-11-26",
      allocations: [{ invoiceId: d1.id, amount: "40000" }],
    },
    NOW,
  );
  await createCreditNote(f2, d2.id, { amount: "5000", reason: "Agreed discount on the brand refresh" }, NOW);

  const cat = await prisma.expenseCategory.findUniqueOrThrow({ where: { key: "travel" } });
  const receipt = await prisma.storedFile.create({
    data: { fileName: "r.pdf", contentType: "application/pdf", sizeBytes: 10, sha256: "x", storageKey: "x/r.pdf" },
  });
  const exp = {
    categoryId: cat.id,
    payeeName: "PickMe",
    description: "Client visit taxi",
    paymentMethod: "card" as const,
    responsibleUserId: t.finance.user.id,
    type: "one_off" as const,
  };
  await prisma.expense.create({
    data: {
      ...exp,
      number: n("EXP"),
      amount: "2500",
      baseAmount: "2500",
      status: "paid",
      date: day("2026-11-12"),
      receiptFileId: receipt.id,
      approvedAt: at("2026-11-12T12:00:00"),
    },
  });
  await prisma.expense.create({
    data: { ...exp, number: n("EXP"), amount: "1200", baseAmount: "1200", status: "paid", date: day("2026-11-14") },
  });
  await prisma.expense.create({
    data: {
      ...exp,
      number: n("EXP"),
      amount: "9000",
      baseAmount: "9000",
      status: "approved",
      date: day("2026-11-20"),
      approvedAt: at("2026-11-20T12:00:00"),
      ...NEXT,
    },
  });

  // Operations and customers.
  const client = await prisma.client.create({
    data: { companyId: a.id, accountManagerId: t.ops.user.id, status: "active", createdAt: at("2026-11-02T10:00:00") },
  });
  await prisma.client.create({
    data: { companyId: b.id, accountManagerId: t.ops.user.id, status: "churned", createdAt: at("2026-08-02T10:00:00") },
  });
  await prisma.project.create({
    data: {
      number: n("PRJ"),
      clientId: client.id,
      name: "Website build",
      startDate: day("2026-11-02"),
      pmId: t.ops.user.id,
      stage: "execution",
      ...NEXT,
    },
  });
  await prisma.project.create({
    data: {
      number: n("PRJ"),
      clientId: client.id,
      name: "Logo",
      startDate: day("2026-10-01"),
      pmId: t.ops.user.id,
      stage: "closed",
      closedAt: at("2026-11-21T10:00:00"),
    },
  });
  await prisma.supportTicket.create({
    data: {
      number: n("TKT"),
      clientId: client.id,
      title: "Email bounce",
      description: "Mail to info@ bounces",
      assigneeId: t.ops.user.id,
      slaDueAt: at("2026-11-23T10:00:00"),
      createdAt: at("2026-11-22T10:00:00"),
      ...NEXT,
    },
  });

  // People.
  await prisma.employee.create({
    data: {
      empNo: "EMP-001",
      fullName: "Kasun Perera",
      jobTitle: "Developer",
      department: "Delivery",
      joinDate: day("2025-01-06"),
      status: "active",
    },
  });
  await prisma.employee.create({
    data: {
      empNo: "EMP-002",
      fullName: "Ruwani Silva",
      jobTitle: "Designer",
      department: "Delivery",
      joinDate: day("2024-03-01"),
      status: "exited",
    },
  });
  await prisma.recruitment.create({ data: { title: "Sales executive", department: "Sales", ownerId } });

  // Renewals: due in 20 days, a USD one in 80 days, a lapsed one; two payments this month (one late).
  const r1 = await prisma.renewalItem.create({
    data: {
      kind: "domain",
      name: "lankatiles.lk",
      provider: "LK Domain Registry",
      cost: "6500",
      billingCycle: "annual",
      renewalDate: day("2026-12-17"),
      ownerId,
      ...NEXT,
    },
  });
  await prisma.renewalItem.create({
    data: {
      kind: "software_saas",
      name: "Google Workspace",
      provider: "Google",
      cost: "120",
      currency: "USD",
      fxRate: "300",
      billingCycle: "annual",
      renewalDate: day("2027-02-15"),
      ownerId,
      ...NEXT,
    },
  });
  await prisma.renewalItem.create({
    data: {
      kind: "hosting",
      name: "gallespice.lk hosting",
      provider: "Hostinger",
      cost: "45000",
      billingCycle: "annual",
      renewalDate: day("2026-11-20"),
      status: "lapsed",
      ownerId,
      ...NEXT,
    },
  });
  await prisma.renewalEvent.create({
    data: {
      renewalId: r1.id,
      cycleDueDate: day("2026-11-25"),
      stage: "paid",
      paidAt: at("2026-11-24T10:00:00"),
      decision: "on_time",
    },
  });
  await prisma.renewalEvent.create({
    data: {
      renewalId: r1.id,
      cycleDueDate: day("2026-11-10"),
      stage: "paid",
      paidAt: at("2026-11-12T10:00:00"),
      decision: "late",
    },
  });

  // Tasks: 10 days late, 2 days late, a private one 10 days late, and one done.
  await createTask(t.owner.actor, { title: "Send the board pack", dueAt: at("2026-11-17T17:00:00") });
  await createTask(t.owner.actor, { title: "Plan Q1", dueAt: at("2026-11-25T17:00:00") });
  await createTask(t.owner.actor, { title: "Salary review", dueAt: at("2026-11-16T17:00:00"), isPrivate: true });
  const done = await createTask(t.owner.actor, { title: "Done already", dueAt: at("2026-11-10T17:00:00") });
  await prisma.task.update({
    where: { id: done.id },
    data: { status: "done", completedAt: at("2026-11-10T12:00:00") },
  });
}

describe("DSH-S3 / MGT-05 every number drills into the records that make it", () => {
  it("for every drillable KPI the drill-down rows add up to the KPI value", async () => {
    const t = await team();
    await world(t);
    const checked: string[] = [];
    for (const key of Object.keys(DRILLS)) {
      const d = await drillDown(t.owner.actor, key, "2026-11", NOW);
      expect(d.rows.length, `${key} has rows in the fixture`).toBeGreaterThan(0);
      if (d.value === null) expect(d.total, key).toBeNull();
      else expect(dec(d.total ?? "NaN").eq(dec(d.value)), `${key}: drill ${d.total} vs KPI ${d.value}`).toBe(true);
      checked.push(key);
    }
    // Every KPI that names a drill target in the registry has a drill-down.
    expect(checked.length).toBeGreaterThanOrEqual(30);
  });

  it("pins a few totals so a matching-but-wrong pair can't pass (REN-S12, FIN-S14 included)", async () => {
    const t = await team();
    await world(t);
    const v = async (key: string) => (await drillDown(t.owner.actor, key, "2026-11", NOW)).total;
    expect(await v("sales.new_leads")).toBe("3");
    expect(await v("sales.qualified")).toBe("1");
    expect(await v("sales.meetings")).toBe("1");
    expect(dec((await v("sales.pipeline_value"))!).toFixed(2)).toBe("500000.00");
    // 200 000 × 20% (QUALIFIED default) + 300 000 × 50%
    expect(dec((await v("sales.pipeline_weighted"))!).toFixed(2)).toBe("190000.00");
    expect(await v("sales.win_rate")).toBe("50");
    expect(dec((await v("finance.revenue_collected"))!).toFixed(2)).toBe("40000.00");
    // 100 000 + 70 000 issued, less the 5 000 credit note
    expect(dec((await v("finance.revenue"))!).toFixed(2)).toBe("165000.00");
    expect(dec((await v("finance.outstanding"))!).toFixed(2)).toBe("125000.00");
    expect(dec((await v("finance.overdue"))!).toFixed(2)).toBe("60000.00");
    expect(await v("health.leads_contacted_1wd")).toBe("33.3");
    // REN-S12: one renewal paid on time, one paid late — the late one counts against the 100 % target.
    expect(await v("health.renewals_paid_on_time")).toBe("50");
    // FIN-S14: of three approved/paid expenses only one has both a receipt and an approval.
    expect(await v("health.expenses_receipt_approval")).toBe("33.3");
    expect(await v("health.overdue_tasks_7d")).toBe("2");
    expect(dec((await v("renewals.value_90"))!).toFixed(2)).toBe("87500.00");
  });

  it("CRM-S15 an open opportunity can't lack its next action, so the system-health report reads 100 %", async () => {
    const t = await team();
    const c = await prisma.company.create({ data: { name: "Kandy Motors", normalizedName: "kandy motors" } });
    await expect(
      prisma.opportunity.create({
        data: { number: "OPP-2026-0999", companyId: c.id, title: "Website", ownerId: t.sales.user.id },
      }),
    ).rejects.toThrow(/next_action/);
    await prisma.opportunity.create({
      data: { number: "OPP-2026-0998", companyId: c.id, title: "Website", ownerId: t.sales.user.id, ...NEXT },
    });
    const d = await drillDown(t.owner.actor, "health.open_opps_complete", "2026-11", NOW);
    expect(d.value).toBe("100");
    expect(d.rows.every((r) => r.included)).toBe(true);
  });

  it("private tasks are counted but never shown (MGT-10)", async () => {
    const t = await team();
    await world(t);
    const d = await drillDown(t.owner.actor, "health.overdue_tasks_7d", "2026-11", NOW);
    expect(d.rows.map((r) => r.label).sort()).toEqual(["Private task", "Send the board pack"]);
    expect(d.rows.find((r) => r.label === "Private task")?.href).toBeUndefined();
  });

  it("a KPI from an area the reader can't see is refused and audited", async () => {
    const t = await team();
    await expect(drillDown(t.sales.actor, "finance.revenue", "2026-11", NOW)).rejects.toBeInstanceOf(ForbiddenError);
    expect(
      await prisma.auditLog.count({ where: { action: "kpi.drill", entityId: "finance.revenue", outcome: "denied" } }),
    ).toBe(1);
    await expect(drillDown(t.owner.actor, "customers.churn_rate", "2026-11", NOW)).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});

describe("DSH-S1 a Sales user opening the Finance dashboard gets 403, audited", () => {
  it("refuses and writes a denied audit row; Sales sees its own domains", async () => {
    const t = await team();
    await expect(dashboard(t.sales.actor, "finance", "2026-11", {}, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    expect(
      await prisma.auditLog.count({
        where: { action: "dashboard.view", entityId: "finance", outcome: "denied", actorId: t.sales.user.id },
      }),
    ).toBe(1);
    expect(visibleDomains(t.sales.actor)).not.toContain("finance");
    expect(visibleDomains(t.sales.actor)).toContain("sales");
    expect(visibleDomains(t.owner.actor)).toEqual(Object.keys(DOMAINS));
    const sales = await dashboard(t.sales.actor, "sales", "2026-11", {}, NOW);
    expect(sales.tiles.length).toBe(DOMAINS.sales.kpis.length);
  });
});

describe("DSH-S2 limited Finance sees recurring costs and renewals only", () => {
  it("Admin/Ops gets no KPI tiles, no receivables and no upcoming payments; Finance gets everything", async () => {
    const t = await team();
    await world(t);
    const limited = await dashboard(t.ops.actor, "finance", "2026-11", {}, NOW);
    expect(limited.limitedFinance).toBe(true);
    expect(limited.tiles).toEqual([]);
    expect(Object.keys(limited.widgets ?? {}).sort()).toEqual(["recurring", "renewals"]);
    const full = await dashboard(t.finance.actor, "finance", "2026-11", {}, NOW);
    expect(full.limitedFinance).toBe(false);
    expect(full.tiles.map((x) => x.key)).toEqual([...DOMAINS.finance.kpis]);
    expect(Object.keys(full.widgets ?? {}).sort()).toEqual(["aging", "recurring", "renewals", "upcoming"]);
  });

  it("the Sales dashboard filters by owner (tiles then have no drill)", async () => {
    const t = await team();
    await world(t);
    const mine = await dashboard(t.owner.actor, "sales", "2026-11", { ownerId: t.sales.user.id }, NOW);
    expect(mine.tiles.find((x) => x.key === "sales.new_leads")?.value).toBe("0");
    expect(mine.tiles.every((x) => !x.drill)).toBe(true);
    const all = await dashboard(t.owner.actor, "sales", "2026-11", {}, NOW);
    expect(all.tiles.find((x) => x.key === "sales.new_leads")?.value).toBe("3");
  });
});

describe("DSH-S4 the monthly pack needs a closed month", () => {
  it("refuses an open month unless provisional; a closed month gives a final pack that is not regenerated", async () => {
    const t = await team(at("2026-12-03T10:00:00"));
    const now = at("2026-12-03T10:00:00");
    await expect(generatePack(t.owner.actor, "monthly", "2026-11", {}, now)).rejects.toThrow(/isn't closed/);
    const prov = await generatePack(t.owner.actor, "monthly", "2026-11", { provisional: true }, now);
    expect(prov.status).toBe("provisional");
    expect(await runMonthlyPack(now)).toEqual({ packs: 0 });
    await prisma.monthClose.create({
      data: { period: "2026-11", status: "closed", closedAt: now, closedById: t.finance.user.id },
    });
    expect(await runMonthlyPack(now)).toEqual({ packs: 1 });
    const final = await prisma.reviewPack.findUniqueOrThrow({
      where: { cadence_period: { cadence: "monthly", period: "2026-11" } },
    });
    expect(final.status).toBe("final");
    expect(final.id).toBe(prov.id);
    expect(await runMonthlyPack(now)).toEqual({ packs: 0 });
  });

  it("only an Owner generates packs; a pack needs a period of its own kind", async () => {
    const t = await team();
    await expect(generatePack(t.finance.actor, "weekly", "2026-W48", {}, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(generatePack(t.owner.actor, "weekly", "2026-11", {}, NOW)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("7.9 review cadences", () => {
  it("the Monday pack notifies the Owners; readers only see the sections their role may see", async () => {
    const t = await team();
    await world(t);
    expect(await runWeeklyPack(NOW)).toEqual({ packs: 1 });
    expect(
      await prisma.notification.count({
        where: { userId: t.owner.user.id, title: { startsWith: "Weekly review pack" } },
      }),
    ).toBe(1);
    const [pack] = await listPacks(t.owner.actor);
    const asOwner = await getPack(t.owner.actor, pack.id);
    expect(asOwner.sections.map((s) => s.key)).toEqual(["pipeline", "projects", "collections", "renewals", "team"]);
    const asAdmin = await getPack(t.ops.actor, pack.id);
    expect(asAdmin.sections.map((s) => s.key)).not.toContain("collections");
    // Sales has no Mgmt access, so no review packs at all.
    await expect(listPacks(t.sales.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("the quarterly pack runs in the first working days of a quarter with a goal-reset task per Owner", async () => {
    const t = await team(at("2027-01-04T08:00:00"));
    expect(await runQuarterlyPack(at("2026-12-28T08:00:00"))).toEqual({ packs: 0 });
    expect(await runQuarterlyPack(at("2027-01-04T08:00:00"))).toEqual({ packs: 1 });
    const pack = await prisma.reviewPack.findUniqueOrThrow({
      where: { cadence_period: { cadence: "quarterly", period: "2026-Q4" } },
    });
    expect(pack.status).toBe("final");
    expect(
      await prisma.task.count({ where: { ownerId: t.owner.user.id, sourceKey: { contains: "goal-reset" } } }),
    ).toBe(1);
    await runQuarterlyPack(at("2027-01-05T08:00:00"));
    expect(await prisma.task.count({ where: { sourceKey: { contains: "goal-reset" } } })).toBe(1);
  });
});
