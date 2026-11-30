/** Command Centre v2 (v1.1 guide 16A–16I): totals agree, access by role, exports, sales teams, invoice kinds. */
import { beforeEach, describe, expect, it } from "vitest";
import type { InvoiceKind } from "@prisma/client";
import { prisma } from "@/server/db";
import { ConflictError, ForbiddenError, StepUpRequiredError, ValidationError } from "@/server/errors";
import { emitEvent } from "@/server/events/outbox";
import { visibleTabs } from "@/server/policies/command";
import { operation } from "@/server/services/command-centre/operation";
import { people } from "@/server/services/command-centre/people";
import { performance, performanceTables, sumTallies } from "@/server/services/command-centre/performance";
import { exportTab, reportCsv, tabReport } from "@/server/services/command-centre/report";
import { sales, splitByLines } from "@/server/services/command-centre/sales";
import { createLead, PAYMENT_TERMS } from "@/server/services/crm/pipeline";
import { createInvoiceDraft } from "@/server/services/finance/invoices";
import { onboardDeal } from "@/server/services/ops/onboarding";
import { saveSalesTeam } from "@/server/services/sales-teams";
import { dec } from "@/lib/money";
import { actorFor, auditEntries, createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const day = (key: string) => new Date(`${key}T00:00:00Z`);
const NOW = at("2026-11-27T10:00:00");
const NEXT = { nextAction: "Follow up", nextActionDueAt: at("2026-12-02T10:00:00") };
const YTD = { period: "ytd" };

let seq = 0;
const n = (prefix: string) => `${prefix}-T-${String(++seq).padStart(5, "0")}`;

async function team() {
  const owner = await userWithActor(["owner"], { now: NOW });
  const ops = await userWithActor(["admin_ops"], { now: NOW });
  const hr = await userWithActor(["hr"], { now: NOW });
  const finance = await userWithActor(["finance"], { now: NOW });
  const [a1, a2, b1, solo] = [await createUser(["sales"], { name: "Nimal" }), await createUser(["sales"], { name: "Kasun" }), await createUser(["sales"], { name: "Sahan" }), await createUser(["sales"], { name: "Dilini" })];
  const alpha = await saveSalesTeam(owner.actor, { name: "Team Alpha", leadId: a1.id, memberIds: [a2.id] }, undefined, NOW);
  const beta = await saveSalesTeam(owner.actor, { name: "Team Beta", leadId: b1.id, memberIds: [] }, undefined, NOW);
  return { owner, ops, hr, finance, a1, a2, b1, solo, alpha, beta };
}

type Instalment = { kind: InvoiceKind; amount: string; status: "draft" | "sent" | "paid"; paidOn?: string };

async function product(key: string) {
  return (await prisma.serviceCatalogItem.findUniqueOrThrow({ where: { key } })).id;
}

/** A lead, and as much of the sale behind it as asked for. */
async function lead(ownerId: string, o: { source?: string; on?: string; sent?: boolean; followUp?: boolean; lines?: [string, string][]; invoices?: Instalment[]; stage?: "planning" | "execution" | "support" | "closed"; cancelled?: boolean; fxRate?: string } = {}) {
  const on = o.on ?? "2026-11-03";
  const created = at(`${on}T09:00:00`);
  const name = n("Company");
  const company = await prisma.company.create({ data: { name, normalizedName: name.toLowerCase() } });
  const source = o.source ? await prisma.leadSource.findUniqueOrThrow({ where: { key: o.source } }) : null;
  const opp = await prisma.opportunity.create({ data: { number: n("OPP"), companyId: company.id, title: "Work", ownerId, ...(o.invoices ? { stage: "WON" as const } : NEXT) } });
  await prisma.lead.create({ data: { number: n("LEAD"), companyName: name, contactName: "Contact", ownerId, sourceId: source?.id, opportunityId: opp.id, createdAt: created, firstContactDueAt: created } });
  if (o.sent || o.invoices) await prisma.proposal.create({ data: { number: n("QUO"), opportunityId: opp.id, validUntil: day("2026-12-31"), ownerId, status: "sent", sentAt: at(`${on}T12:00:00`), ...NEXT } });
  if (o.followUp) await prisma.activity.create({ data: { type: "call", subject: "Follow-up", occurredAt: at(`${on}T16:00:00`), companyId: company.id, opportunityId: opp.id, ownerId } });
  if (!o.invoices) return { opp, company };
  const lines = o.lines ?? [["website", o.invoices.reduce((t, i) => t.plus(i.amount), dec(0)).toFixed(2)]];
  const deal = await prisma.deal.create({
    data: {
      number: n("DEAL"),
      opportunityId: opp.id,
      outcome: "won",
      finalValue: o.invoices.reduce((t, i) => t.plus(i.amount), dec(0)),
      paymentTerms: "50_50",
      wonAt: created,
      cancelledAt: o.cancelled ? NOW : null,
      lines: { create: await Promise.all(lines.map(async ([key, amount]) => ({ catalogItemId: await product(key), description: key, quantity: 1, unitPrice: amount, lineTotal: amount }))) },
    },
  });
  for (const i of o.invoices) {
    // Tax is added on top, so a test fails if the value ever includes it.
    const tax = dec(i.amount).times("0.18").toDecimalPlaces(2);
    const inv = await prisma.invoice.create({
      data: { companyId: company.id, dealId: deal.id, kind: i.kind, dueDate: day("2026-12-31"), issueDate: i.status === "draft" ? null : day(on), subtotal: i.amount, taxTotal: tax, total: dec(i.amount).plus(tax), fxRate: o.fxRate ?? "1", currency: o.fxRate ? "USD" : "LKR", status: i.status, amountPaid: i.status === "paid" ? dec(i.amount).plus(tax) : 0, ownerId, ...(i.status === "sent" || i.status === "draft" ? NEXT : {}) },
    });
    if (i.paidOn) await prisma.payment.create({ data: { number: n("PAY"), companyId: company.id, amount: inv.total, method: "bank", receivedOn: day(i.paidOn), recordedById: ownerId, allocations: { create: { invoiceId: inv.id, amount: inv.total } } } });
  }
  if (o.stage) {
    const client = await prisma.client.create({ data: { companyId: company.id, accountManagerId: ownerId, status: "active" } });
    await prisma.project.create({ data: { number: n("PRJ"), clientId: client.id, dealId: deal.id, name: "Project", startDate: day(on), targetDate: day("2026-11-20"), pmId: ownerId, stage: o.stage, createdAt: created, ...(o.stage === "closed" ? { closedAt: NOW } : NEXT) } });
  }
  return { opp, company, deal };
}

const paid = (amount: string, paidOn: string): Instalment[] => {
  const half = dec(amount).dividedBy(2).toFixed(2);
  return [
    { kind: "advance", amount: half, status: "paid", paidOn },
    { kind: "final", amount: dec(amount).minus(half).toFixed(2), status: "paid", paidOn },
  ];
};

/** Three members, one person without a team, every funnel step, three products, sales across months. */
async function world(t: Awaited<ReturnType<typeof team>>) {
  await lead(t.a1.id, { source: "observation" });
  await lead(t.a1.id, { source: "referral", sent: true });
  await lead(t.a1.id, { source: "website", sent: true, followUp: true });
  await lead(t.a1.id, { source: "observation", on: "2026-09-02", followUp: true, invoices: paid("100000", "2026-09-20"), lines: [["website", "70000"], ["ecommerce", "30000"]], stage: "execution" });
  await lead(t.a2.id, { source: "website", invoices: [{ kind: "advance", amount: "40000", status: "paid", paidOn: "2026-11-10" }, { kind: "final", amount: "40000", status: "draft" }], stage: "planning" });
  await lead(t.a2.id, { invoices: [{ kind: "advance", amount: "25000", status: "paid", paidOn: "2026-11-10" }, { kind: "final", amount: "25000", status: "sent" }], stage: "execution" });
  await lead(t.b1.id, { source: "referral", on: "2026-10-05", invoices: paid("80000.01", "2026-11-05"), lines: [["website", "1"], ["ecommerce", "1"], ["erp_pos_crm", "1"]], stage: "support" });
  await lead(t.b1.id, { source: "observation", sent: true });
  await lead(t.solo.id, { source: "website", on: "2026-11-01", invoices: paid("60000", "2026-11-25"), stage: "closed" });
}

describe("16B performance", () => {
  it("team totals are the sum of their members and the company total is the sum of the teams", async () => {
    const t = await team();
    await world(t);
    const p = await performance(t.owner.actor, YTD, NOW);

    expect(p.teams.map((x) => x.name)).toEqual(["Team Alpha", "Team Beta", "No team"]);
    for (const row of p.teams) {
      const { id: _i, name: _n, lead: _l, size: _s, ...tally } = row;
      expect(tally).toEqual(sumTallies(p.members.filter((m) => m.teamId === row.id)));
    }
    expect(sumTallies(p.teams)).toEqual(p.company);
    expect(p.company).toEqual({ observation: 3, referral: 2, contact: 4, total: 9, quoted: 8, followedUp: 6, advance: 5, final: 4, done: 3, received: 5, ongoing: 2, completed: 1, servicing: 1 });
    expect(p.company.observation + p.company.referral + p.company.contact).toBe(p.company.total);
    // The funnel never rises from one step to the next.
    const counts = p.funnel.map((s) => s.count);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
    expect(p.totalLabel).toBe("Company total");
  });

  it("prints conversion = sale done ÷ prospects, and the lead and size of each team", async () => {
    const t = await team();
    await world(t);
    const [funnel, stages] = performanceTables(await performance(t.owner.actor, YTD, NOW), "team");
    expect(funnel.rows[0].slice(0, 2)).toEqual(["Team Alpha", "Nimal · 2"]);
    expect(funnel.total!.at(-1)).toBe("33.3%");
    expect(stages.total).toEqual(["Company total", "8", "5", "2", "1", "1", "63%"]);
  });

  it("counts only leads created in the period, and lists members who had none", async () => {
    const t = await team();
    await world(t);
    const p = await performance(t.owner.actor, { period: "2026-09" }, NOW);
    expect(p.company.total).toBe(1);
    expect(p.members.find((m) => m.name === "Sahan")?.total).toBe(0);
  });

  it("a lead without a source counts as a contact, and a cancelled deal falls back to its quotation", async () => {
    const t = await team();
    await lead(t.b1.id, { invoices: paid("5000", "2026-11-05"), cancelled: true, stage: "planning" });
    const p = await performance(t.owner.actor, YTD, NOW);
    expect(p.company).toMatchObject({ contact: 1, quoted: 1, followedUp: 0, done: 0, received: 0 });
  });
});

describe("16D / 16E sales", () => {
  it("cumulative = sum of the months, products = months, and tax is never part of it", async () => {
    const t = await team();
    await world(t);
    const s = await sales(t.owner.actor, YTD, NOW);

    expect(s.total.toFixed(2)).toBe("240000.01");
    expect(s.deals).toBe(3);
    expect(s.months).toHaveLength(11);
    expect(s.months.reduce((x, m) => x.plus(m.value), dec(0)).toFixed(2)).toBe(s.total.toFixed(2));
    expect(s.months.at(-1)!.cumulative.toFixed(2)).toBe(s.total.toFixed(2));
    expect(s.products.reduce((x, p) => x.plus(p.value), dec(0)).toFixed(2)).toBe(s.total.toFixed(2));
    for (const m of s.months) expect(Object.values(m.products).reduce((x, v) => x.plus(v), dec(0)).toFixed(2)).toBe(m.value.toFixed(2));
    const last = s.months.at(-1)!;
    expect(Object.values(last.productsCumulative).reduce((x, v) => x.plus(v), dec(0)).toFixed(2)).toBe(s.total.toFixed(2));
    expect(s.months.map((m) => m.deals).filter(Boolean)).toEqual([1, 2]);
  });

  it("counts a sale in the month of its last payment, and leaves advance-only and bounced money out", async () => {
    const t = await team();
    await lead(t.a1.id, { on: "2026-09-01", invoices: [{ kind: "advance", amount: "1000", status: "paid", paidOn: "2026-09-10" }, { kind: "final", amount: "1000", status: "paid", paidOn: "2026-11-02" }] });
    await lead(t.a1.id, { invoices: [{ kind: "advance", amount: "500", status: "paid", paidOn: "2026-11-02" }, { kind: "final", amount: "500", status: "sent" }] });
    expect((await sales(t.owner.actor, { period: "2026-09" }, NOW)).total.toFixed(2)).toBe("0.00");
    expect((await sales(t.owner.actor, { period: "2026-11" }, NOW)).total.toFixed(2)).toBe("2000.00");
    await prisma.payment.updateMany({ where: { receivedOn: day("2026-11-02") }, data: { status: "bounced" } });
    expect((await sales(t.owner.actor, { period: "2026-11" }, NOW)).total.toFixed(2)).toBe("0.00");
  });

  it("ignores a recurring invoice on the deal, converts currency and takes approved credit notes off", async () => {
    const t = await team();
    const { deal } = await lead(t.a1.id, { invoices: [{ kind: "final", amount: "1000", status: "paid", paidOn: "2026-11-02" }, { kind: "recurring", amount: "300", status: "sent" }], fxRate: "300" });
    const inv = await prisma.invoice.findFirstOrThrow({ where: { dealId: deal!.id, kind: "final" } });
    await prisma.creditNote.create({ data: { invoiceId: inv.id, amount: "100", currency: "USD", reason: "Agreed", status: "approved", approvedAt: at("2026-11-03T10:00:00") } });
    expect((await sales(t.owner.actor, YTD, NOW)).total.toFixed(2)).toBe("270000.00");
  });

  it("filters by product using that product's share, and by team and member", async () => {
    const t = await team();
    await world(t);
    const eco = await product("ecommerce");
    const byProduct = await sales(t.owner.actor, { ...YTD, productId: eco }, NOW);
    expect(byProduct.total.toFixed(2)).toBe("56666.67");
    expect(byProduct.products.map((p) => p.id)).toEqual([eco]);
    expect((await sales(t.owner.actor, { ...YTD, teamId: t.alpha }, NOW)).total.toFixed(2)).toBe("100000.00");
    expect((await sales(t.owner.actor, { ...YTD, memberId: t.solo.id }, NOW)).total.toFixed(2)).toBe("60000.00");
  });

  it("a product keeps its colour slot whatever the filter", async () => {
    const t = await team();
    await world(t);
    const all = await sales(t.owner.actor, YTD, NOW);
    const eco = await product("ecommerce");
    const one = await sales(t.owner.actor, { ...YTD, productId: eco }, NOW);
    expect(one.products[0].slot).toBe(all.products.find((p) => p.id === eco)!.slot);
  });

  it("compares with the same month last year for whole months only", async () => {
    const t = await team();
    await lead(t.a1.id, { on: "2025-11-01", invoices: paid("7000", "2025-11-09") });
    const s = await sales(t.owner.actor, { period: "2026-11" }, NOW);
    expect(s.months[0].lastYear?.toFixed(2)).toBe("7000.00");
    const custom = await sales(t.owner.actor, { period: "custom", from: "2026-11-05", to: "2026-11-20" }, NOW);
    expect(custom.months[0].lastYear).toBeNull();
  });

  it("splits a value over its lines without losing a cent", () => {
    const parts = splitByLines(dec("100.00"), [{ productId: "a", amount: dec(1) }, { productId: "b", amount: dec(1) }, { productId: "c", amount: dec(1) }]);
    expect(parts.map((p) => p.value.toFixed(2))).toEqual(["33.33", "33.33", "33.34"]);
    expect(splitByLines(dec(50), [])).toEqual([{ id: "other", value: dec(50) }]);
  });
});

describe("16F operation", () => {
  it("puts each project in one state; the cards add up to the list and filter it", async () => {
    const t = await team();
    await world(t);
    const o = await operation(t.ops.actor, YTD, NOW);
    expect(o.cards.map((c) => [c.state, c.count])).toEqual([["received", 1], ["ongoing", 2], ["completed", 1], ["servicing", 1]]);
    expect(o.cards.reduce((x, c) => x + c.count, 0)).toBe(o.projects.length);
    expect((await operation(t.ops.actor, { ...YTD, state: "ongoing" }, NOW)).projects).toHaveLength(2);
  });

  it("raises the alerts of the guide", async () => {
    const t = await team();
    await world(t);
    await lead(t.a1.id, { invoices: [{ kind: "final", amount: "900", status: "sent" }], stage: "closed" });
    const alerts = (await operation(t.owner.actor, YTD, NOW)).projects.flatMap((p) => p.alerts.map((a) => `${p.state}: ${a}`));
    expect(alerts).toContain("received: Not started in 3 days");
    expect(alerts).toContain("ongoing: Due date passed");
    expect(alerts).toContain("completed: Final invoice unpaid");
  });

  it("leaves out projects that start after the period or were cancelled", async () => {
    const t = await team();
    await world(t);
    expect((await operation(t.owner.actor, { period: "2026-09" }, NOW)).projects).toHaveLength(1);
    await prisma.project.updateMany({ data: { stage: "cancelled" } });
    expect((await operation(t.owner.actor, YTD, NOW)).projects).toHaveLength(0);
  });
});

describe("16G HR", () => {
  const person = (o: { fullName: string; department: string; userId?: string; status?: "active" | "exited"; probationEndDate?: Date }) => prisma.employee.create({ data: { empNo: n("EMP"), jobTitle: "Executive", joinDate: day("2026-01-05"), status: "active", ...o } });

  it("shows three teams with leave left, attendance and status, and audits every view", async () => {
    const t = await team();
    const e = await person({ fullName: "Nimal Perera", department: "Sales", userId: t.a1.id });
    await person({ fullName: "Yasas", department: "Development", probationEndDate: day("2026-12-31") });
    await person({ fullName: "Office Manager", department: "Administration" });
    await person({ fullName: "Gone", department: "Development", status: "exited" });
    const annual = await prisma.leaveType.findUniqueOrThrow({ where: { key: "annual" } });
    await prisma.leaveBalance.create({ data: { employeeId: e.id, leaveTypeId: annual.id, year: 2026, entitled: 14, taken: 4.5 } });
    await prisma.attendance.createMany({ data: [{ employeeId: e.id, date: day("2026-11-02"), status: "present" }, { employeeId: e.id, date: day("2026-11-03"), status: "late" }, { employeeId: e.id, date: day("2026-11-04"), status: "absent" }] });

    const p = await people(t.hr.actor, NOW);
    expect(p.teams.map((x) => [x.key, x.headcount])).toEqual([["sales", 1], ["back_office", 1], ["admin", 1]]);
    expect(p.teams[0].members[0]).toMatchObject({ role: "Executive (team lead)", unit: "Team Alpha", leaveLeft: "9.5", present: 2, status: "Active" });
    expect(p.teams[1].members.map((m) => [m.name, m.status])).toEqual([["Gone", "Exited"], ["Yasas", "Probation"]]);

    const views = await auditEntries({ action: "command.hr.view" });
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ actorId: t.hr.user.id, sensitivity: "hr" });
    await people(t.owner.actor, NOW);
    expect(await auditEntries({ action: "command.hr.view" })).toHaveLength(2);
  });
});

describe("16A access by role", () => {
  it("shows each role its own tabs", async () => {
    const t = await team();
    const tabs = async (id: string) => visibleTabs(await actorFor(id, { now: NOW }));
    expect(await visibleTabs(t.owner.actor)).toEqual(["business", "operation", "hr"]);
    expect(await visibleTabs(t.ops.actor)).toEqual(["business", "operation"]);
    expect(await visibleTabs(t.hr.actor)).toEqual(["hr"]);
    expect(await visibleTabs(t.finance.actor)).toEqual([]);
    expect(await tabs(t.a1.id)).toEqual(["business"]);
    expect(await tabs(t.a2.id)).toEqual([]);
    const pm = await userWithActor(["project_team"], { now: NOW });
    expect(await visibleTabs(pm.actor)).toEqual([]);
  });

  it("refuses and audits a tab the person may not open — HR to sales, finance and admin", async () => {
    const t = await team();
    const salesLead = await actorFor(t.a1.id, { now: NOW });
    const salesperson = await actorFor(t.a2.id, { now: NOW });
    await expect(people(salesLead, NOW)).rejects.toThrow(ForbiddenError);
    await expect(people(t.finance.actor, NOW)).rejects.toThrow(ForbiddenError);
    await expect(people(t.ops.actor, NOW)).rejects.toThrow(ForbiddenError);
    await expect(operation(salesLead, YTD, NOW)).rejects.toThrow(ForbiddenError);
    await expect(performance(salesperson, YTD, NOW)).rejects.toThrow(ForbiddenError);
    await expect(sales(t.hr.actor, YTD, NOW)).rejects.toThrow(ForbiddenError);
    await expect(people({ kind: "system", job: "test" }, NOW)).rejects.toThrow(ForbiddenError);
    const denied = await auditEntries({ action: "command.tab", outcome: "denied" });
    expect(denied).toHaveLength(7);
    expect(denied.filter((d) => d.sensitivity === "hr")).toHaveLength(4);
  });

  it("a team lead sees only their own teams, whatever they ask for", async () => {
    const t = await team();
    await world(t);
    const leadActor = await actorFor(t.a1.id, { now: NOW });
    const p = await performance(leadActor, YTD, NOW);
    expect(p.teams.map((x) => x.name)).toEqual(["Team Alpha"]);
    expect(p.members.map((m) => m.name).sort()).toEqual(["Kasun", "Nimal"]);
    expect(p.totalLabel).toBe("Total");
    expect(p.options.teams.map((x) => x.name)).toEqual(["Team Alpha"]);
    expect(p.options.members.map((x) => x.name)).toEqual(["Kasun", "Nimal"]);
    expect((await sales(leadActor, YTD, NOW)).total.toFixed(2)).toBe("100000.00");

    await expect(performance(leadActor, { ...YTD, teamId: t.beta }, NOW)).rejects.toThrow("own teams");
    await expect(sales(leadActor, { ...YTD, memberId: t.b1.id }, NOW)).rejects.toThrow("own teams");
    await expect(sales(leadActor, { ...YTD, teamId: t.alpha, memberId: t.solo.id }, NOW)).rejects.toThrow("own teams");
    expect(await auditEntries({ action: "command.tab", outcome: "denied" })).toHaveLength(3);
  });

  it("loses the tab as soon as the team is closed or handed over", async () => {
    const t = await team();
    const row = await prisma.salesTeam.findUniqueOrThrow({ where: { id: t.alpha } });
    await saveSalesTeam(t.owner.actor, { name: row.name, leadId: t.a2.id, memberIds: [t.a1.id] }, { id: row.id, version: row.version }, NOW);
    expect(await visibleTabs(await actorFor(t.a1.id, { now: NOW }))).toEqual([]);
    expect(await visibleTabs(await actorFor(t.a2.id, { now: NOW }))).toEqual(["business"]);
    await saveSalesTeam(t.owner.actor, { name: row.name, leadId: t.a2.id, memberIds: [], active: false }, { id: row.id, version: row.version + 1 }, NOW);
    expect(await visibleTabs(await actorFor(t.a2.id, { now: NOW }))).toEqual([]);
  });

  it("a bad period is a message for the person, not a crash", async () => {
    const t = await team();
    await expect(sales(t.owner.actor, { period: "2026-99" }, NOW)).rejects.toThrow(ValidationError);
    await expect(operation(t.owner.actor, { period: "custom" }, NOW)).rejects.toThrow(ValidationError);
  });
});

describe("16A exports", () => {
  it("the file holds the same numbers as the screen, as plain numbers", async () => {
    const t = await team();
    await world(t);
    const report = await tabReport(t.owner.actor, "business", "sales", YTD, NOW);
    const csv = reportCsv(report);
    expect(csv).toContain("Total,240000,240000,,,3,80000");
    expect(csv).toContain("cumulative");
    expect(report.tables.map((x) => x.key)).toEqual(["monthly", "products", "products_monthly", "products_cumulative"]);
  });

  it.each([
    ["business", "performance"],
    ["business", "sales"],
    ["operation", "performance"],
    ["hr", "performance"],
  ] as const)("%s (%s) exports as a real PDF and a CSV", async (tab, view) => {
    const t = await team();
    await world(t);
    const pdf = await exportTab(t.owner.actor, tab, view, YTD, "pdf", NOW);
    expect(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    const csv = await exportTab(t.owner.actor, tab, view, YTD, "csv", NOW);
    expect(Buffer.from(csv.base64, "base64").toString("utf8").startsWith("﻿")).toBe(true);
    const audit = await auditEntries({ action: "export" });
    expect(audit).toHaveLength(2);
    expect(audit[0].sensitivity).toBe(tab === "hr" ? "hr" : "normal");
  });

  it("needs a fresh 2FA step-up and the tab's own access", async () => {
    const t = await team();
    const stale = await actorFor(t.owner.user.id, { now: NOW, verifiedAgoMs: 20 * 60_000 });
    await expect(exportTab(stale, "business", "sales", YTD, "csv", NOW)).rejects.toThrow(StepUpRequiredError);
    await expect(exportTab(t.finance.actor, "hr", "performance", YTD, "csv", NOW)).rejects.toThrow(ForbiddenError);
    await expect(exportTab(t.owner.actor, "hr", "performance", YTD, "xlsx", NOW)).rejects.toThrow(ValidationError);
    expect(await auditEntries({ action: "export" })).toHaveLength(0);
  });
});

describe("16I sales teams", () => {
  it("the Owner saves a team with a step-up; the lead joins it and the change is audited", async () => {
    const t = await team();
    const members = await prisma.user.findMany({ where: { salesTeamId: t.alpha }, select: { id: true } });
    expect(members.map((m) => m.id).sort()).toEqual([t.a1.id, t.a2.id].sort());
    expect(await auditEntries({ action: "sales_team.save", outcome: "success" })).toHaveLength(2);
    await expect(saveSalesTeam(t.ops.actor, { name: "X team", leadId: t.a1.id, memberIds: [] }, undefined, NOW)).rejects.toThrow(ForbiddenError);
    const stale = await actorFor(t.owner.user.id, { now: NOW, verifiedAgoMs: 20 * 60_000 });
    await expect(saveSalesTeam(stale, { name: "X team", leadId: t.a1.id, memberIds: [] }, undefined, NOW)).rejects.toThrow(StepUpRequiredError);
  });

  it("refuses people outside Sales, a duplicate name and a stale version", async () => {
    const t = await team();
    await expect(saveSalesTeam(t.owner.actor, { name: "Gamma", leadId: t.hr.user.id, memberIds: [] }, undefined, NOW)).rejects.toThrow(ValidationError);
    await expect(saveSalesTeam(t.owner.actor, { name: "Team Alpha", leadId: t.solo.id, memberIds: [] }, undefined, NOW)).rejects.toThrow("already has this name");
    await expect(saveSalesTeam(t.owner.actor, { name: "Team Alpha", leadId: t.a1.id, memberIds: [] }, { id: t.alpha, version: 99 }, NOW)).rejects.toThrow(ConflictError);
  });

  it("a person is in one team: adding them to another moves them", async () => {
    const t = await team();
    const row = await prisma.salesTeam.findUniqueOrThrow({ where: { id: t.beta } });
    await saveSalesTeam(t.owner.actor, { name: row.name, leadId: t.b1.id, memberIds: [t.a2.id] }, { id: row.id, version: row.version }, NOW);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: t.a2.id } })).salesTeamId).toBe(t.beta);
  });
});

describe("16I lead source and invoice kind", () => {
  it("every seeded source has a group, and Observation exists", async () => {
    const groups = Object.fromEntries((await prisma.leadSource.findMany()).map((s) => [s.key, s.group]));
    expect(groups).toMatchObject({ observation: "observation", referral: "referral", website: "contact", cold_outreach: "contact" });
  });

  it("stores who referred a lead", async () => {
    const t = await team();
    const r = await createLead(t.owner.actor, { companyName: "Referred Co", contactName: "Amal", position: "Director", industry: "Retail", phone: "+94771234567", sourceKey: "referral", referredBy: "Lanka Tiles", ownerId: t.a1.id }, { now: NOW });
    if (r.status !== "created") throw new Error("not created");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: r.leadId } })).referredBy).toBe("Lanka Tiles");
  });

  it.each([
    ["100_advance", ["final"]],
    ["50_50", ["advance", "final"]],
    ["30_40_30", ["advance", "interim", "final"]],
    ["net_30", ["final"]],
  ])("a deal won on %s drafts invoices of kind %j", async (terms, kinds) => {
    const t = await team();
    const { opp } = await lead(t.a1.id, { sent: true });
    const deal = await prisma.deal.create({ data: { number: n("DEAL"), opportunityId: opp.id, outcome: "won", finalValue: "100000", paymentTerms: terms, paymentSchedule: PAYMENT_TERMS[terms].schedule, wonAt: NOW, lines: { create: { description: "Website", quantity: 1, unitPrice: "100000", lineTotal: "100000", catalogItemId: await product("website") } } } });
    await prisma.$transaction(async (tx) => {
      const id = await emitEvent(tx, { type: "deal.won", entityType: "Deal", entityId: deal.id, actor: null });
      await onboardDeal(tx, await tx.domainEvent.findUniqueOrThrow({ where: { id } }), NOW);
    });
    const drafts = await prisma.invoice.findMany({ where: { dealId: deal.id }, orderBy: { createdAt: "asc" } });
    expect(drafts.map((i) => i.kind).sort()).toEqual([...kinds].sort());
  });

  it("an invoice made by hand is final, and one for a renewal is recurring", async () => {
    const t = await team();
    const { company } = await lead(t.a1.id);
    const line = [{ description: "Hosting", quantity: "1", unitPrice: "1000" }];
    expect((await createInvoiceDraft(t.finance.actor, { companyId: company.id, dueDate: "2026-12-10", lines: line }, NOW)).kind).toBe("final");
    const renewal = await prisma.renewalItem.create({ data: { kind: "hosting", name: "Hosting", provider: "Host", cost: "1000", billingCycle: "annual", renewalDate: day("2027-01-01"), ownership: "client_billable", clientCompanyId: company.id, ownerId: t.a1.id, ...NEXT } });
    expect((await createInvoiceDraft(t.finance.actor, { companyId: company.id, dueDate: "2026-12-10", lines: line, renewalId: renewal.id }, NOW)).kind).toBe("recurring");
  });
});
