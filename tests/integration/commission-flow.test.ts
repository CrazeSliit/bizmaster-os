/**
 * The owner's flow after Mark won (E-80, E-81): the salesperson issues the deal's invoice, Finance is told and
 * records the payment, and the advance and the full payment each put the sale's commission up for approval.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { InvoiceKind } from "@prisma/client";
import { prisma } from "@/server/db";
import { ForbiddenError, NotFoundError, StepUpRequiredError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { commissionsForPayment } from "@/server/services/finance/auto-commission";
import { approveInvoice, createInvoiceDraft, dealInvoices, issueDealInvoice } from "@/server/services/finance/invoices";
import { recordPayment } from "@/server/services/finance/payments";
import { AUTO_REASON, amountOf, approveStaffPayment, createStaffPayment } from "@/server/services/finance/staff-payments";
import { updateSetting } from "@/server/services/settings";
import { actorFor, createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const day = (key: string) => new Date(`${key}T00:00:00Z`);
const NOW = at("2026-11-27T10:00:00");
let seq = 0;

async function team() {
  const owner = await userWithActor(["owner"], { now: NOW });
  const f1 = await userWithActor(["finance"], { now: NOW });
  const f2 = await userWithActor(["finance"], { now: NOW });
  const rep = await userWithActor(["sales"], { now: NOW });
  const other = await userWithActor(["sales"], { now: NOW });
  const employee = (fullName: string, department: string, o: { userId?: string; status?: "active" | "exited" } = {}) =>
    prisma.employee.create({ data: { empNo: `EMP-C-${++seq}`, fullName, jobTitle: "Staff", department, joinDate: day("2025-01-06"), status: o.status ?? "active", userId: o.userId } });
  const nimal = await employee("Nimal Perera", "Sales", { userId: rep.user.id });
  const md1 = await employee("Director One", "Management");
  const md2 = await employee("Director Two", "Management");
  const dev = await employee("Yasas Developer", "Development");
  await employee("Gone Developer", "Development", { status: "exited" });
  const vat = await prisma.taxRate.findUniqueOrThrow({ where: { key: "vat" } });
  return { owner, f1, f2, rep, other, nimal, md1, md2, dev, vat };
}
type Team = Awaited<ReturnType<typeof team>>;

const setPay = async (t: Team, v: { commissionPct: number; managementOrPct: number; operationPct: number; approvalLimit: number }) => {
  const row = await prisma.setting.findUnique({ where: { key: "finance.staffPay" } });
  await updateSetting(t.owner.actor, "finance.staffPay", v, row?.version ?? 0);
};

/** A won deal of the rep with one draft invoice per instalment, as Mark won makes them. Amounts before tax; VAT on top. */
async function wonDeal(t: Team, instalments: [InvoiceKind, string][], ownerId = t.rep.user.id) {
  const name = `Client ${++seq}`;
  const company = await prisma.company.create({ data: { name, normalizedName: name.toLowerCase(), email: `accounts${seq}@client.lk` } });
  const opp = await prisma.opportunity.create({ data: { number: `OPP-C-${++seq}`, companyId: company.id, title: "Website", ownerId, stage: "WON" } });
  const value = instalments.reduce((s, [, a]) => s + Number(a), 0).toFixed(2);
  const deal = await prisma.deal.create({ data: { number: `DEAL-C-${++seq}`, opportunityId: opp.id, outcome: "won", finalValue: value, paymentTerms: "50_50", wonAt: NOW } });
  const invoices = [];
  for (const [kind, amount] of instalments) {
    invoices.push(await createInvoiceDraft(t.f1.actor, { companyId: company.id, dealId: deal.id, kind, scheduleLabel: kind, dueDate: "2026-12-10", lines: [{ description: `Website — ${kind}`, quantity: "1", unitPrice: amount, taxRateId: t.vat.id }] }, NOW));
  }
  return { company, opp, deal, invoices };
}

const issue = async (t: Team, id: string) => {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id } });
  return issueDealInvoice(t.rep.actor, id, inv.version, NOW);
};

/** Finance records the client's money against one invoice, in full (tax included), and the events run. */
async function pay(t: Team, invoiceId: string, by = t.f1.actor) {
  const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  const r = await recordPayment(by, { companyId: inv.companyId, amount: inv.total.toFixed(2), method: "bank", receivedOn: "2026-11-27", allocations: [{ invoiceId, amount: inv.total.toFixed(2) }] }, NOW);
  await dispatchPendingEvents();
  return r.payment;
}

const automatic = async () =>
  (await prisma.staffPayment.findMany({ where: { reason: { startsWith: AUTO_REASON } }, orderBy: { createdAt: "asc" }, include: { employee: { select: { fullName: true } } } })).map((p) => ({ name: p.employee!.fullName, amount: amountOf(p).toFixed(2), reason: p.reason, status: p.status, month: p.month, createdById: p.createdById }));

describe("E-80 the salesperson issues the deal's invoice", () => {
  it("E-80 issues the draft (number, PDF, sent) and tells Finance, with a task to confirm the money", async () => {
    const t = await team();
    const { deal, invoices } = await wonDeal(t, [["advance", "100000"], ["final", "100000"]]);
    const r = await issue(t, invoices[0].id);
    expect(r.number).toBe("INV-2026-0001");
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoices[0].id } });
    expect([inv.status, inv.approvedById, inv.fileId !== null]).toEqual(["sent", t.rep.user.id, true]);
    // Amounts are exactly as drafted from the payment terms.
    expect([inv.subtotal.toFixed(2), inv.total.toFixed(2)]).toEqual(["100000.00", "118000.00"]);
    const told = await prisma.notification.findMany({ where: { title: { startsWith: "Invoice issued" } }, select: { userId: true } });
    expect(told.map((n) => n.userId).sort()).toEqual([t.f1.user.id, t.f2.user.id].sort());
    const task = await prisma.task.findFirstOrThrow({ where: { relatedEntityType: "Invoice", relatedEntityId: inv.id, title: { startsWith: "Confirm the payment" } } });
    expect([t.f1.user.id, t.f2.user.id]).toContain(task.ownerId);
    const list = await dealInvoices(t.rep.actor, deal.id);
    expect(list.invoices.map((i) => [i.kind, i.issuable])).toEqual([["advance", false], ["final", true]]);
  });

  it("E-80 only the deal's own salesperson, with the authenticator code, and only a draft", async () => {
    const t = await team();
    const { deal, invoices } = await wonDeal(t, [["advance", "100000"], ["final", "100000"]]);
    const inv = invoices[0];
    await expect(issueDealInvoice(t.other.actor, inv.id, inv.version, NOW)).rejects.toBeInstanceOf(NotFoundError);
    expect((await dealInvoices(t.other.actor, deal.id)).invoices).toEqual([]);
    const stale = await actorFor(t.rep.user.id, { now: new Date(NOW.getTime() - 60 * 60_000) });
    await expect(issueDealInvoice(stale, inv.id, inv.version, NOW)).rejects.toBeInstanceOf(StepUpRequiredError);
    await issue(t, inv.id);
    await expect(issue(t, inv.id)).rejects.toBeInstanceOf(ValidationError);
    // An invoice with no deal (a renewal, a one-off) stays with Finance.
    const loose = await createInvoiceDraft(t.f1.actor, { companyId: inv.companyId, dueDate: "2026-12-10", lines: [{ description: "Hosting", quantity: "1", unitPrice: "5000" }] }, NOW);
    await expect(issueDealInvoice(t.rep.actor, loose.id, loose.version, NOW)).rejects.toBeInstanceOf(NotFoundError);
    // Recording the money is still Finance's alone.
    await expect(recordPayment(t.rep.actor, { companyId: inv.companyId, amount: "1", method: "bank", receivedOn: "2026-11-27", allocations: [] }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("E-81 / AUT-17 commission when Finance confirms the money", () => {
  const RATES = { commissionPct: 5, managementOrPct: 2, operationPct: 1, approvalLimit: 0 };

  it("E-81 the advance and the full payment each put the commission up for approval, on the part paid before tax", async () => {
    const t = await team();
    await setPay(t, RATES);
    const { invoices } = await wonDeal(t, [["advance", "100000"], ["final", "60000"]]);
    await issue(t, invoices[0].id);
    await pay(t, invoices[0].id);
    const advance = await automatic();
    expect(advance.map((e) => [e.name, e.amount])).toEqual([
      ["Nimal Perera", "5000.00"],
      ["Director One", "1000.00"],
      ["Director Two", "1000.00"],
      ["Yasas Developer", "1000.00"],
    ]);
    expect(advance.every((e) => e.status === "pending_finance" && e.month === "2026-11" && e.createdById === t.f1.user.id)).toBe(true);
    expect(advance[0].reason).toContain("advance of DEAL-C-");

    await issue(t, invoices[1].id);
    await pay(t, invoices[1].id);
    const all = await automatic();
    // The full payment counts only what the advance didn't: 60,000.
    expect(all.slice(4).map((e) => [e.name, e.amount])).toEqual([
      ["Nimal Perera", "3000.00"],
      ["Director One", "600.00"],
      ["Director Two", "600.00"],
      ["Yasas Developer", "600.00"],
    ]);
    expect(all[4].reason).toContain("full payment of DEAL-C-");
  });

  it("E-81 the same payment never counts twice, and a middle instalment waits for the full payment", async () => {
    const t = await team();
    await setPay(t, { ...RATES, managementOrPct: 0, operationPct: 0 });
    const { invoices } = await wonDeal(t, [["advance", "30000"], ["interim", "40000"], ["final", "30000"]]);
    for (const i of invoices) await issue(t, i.id);
    const p = await pay(t, invoices[0].id);
    const event = await prisma.domainEvent.findFirstOrThrow({ where: { type: "payment.recorded", entityId: p.id } });
    await prisma.$transaction((tx) => commissionsForPayment(tx, event, NOW));
    expect((await automatic()).map((e) => e.amount)).toEqual(["1500.00"]);
    await pay(t, invoices[1].id);
    expect(await automatic()).toHaveLength(1);
    await pay(t, invoices[2].id);
    // 5% of the 70,000 not yet counted.
    expect((await automatic()).map((e) => e.amount)).toEqual(["1500.00", "3500.00"]);
  });

  it("E-81 with no percentage set nothing is entered, and the advance is still not counted again later", async () => {
    const t = await team();
    const { invoices } = await wonDeal(t, [["advance", "100000"], ["final", "100000"]]);
    for (const i of invoices) await issue(t, i.id);
    await pay(t, invoices[0].id);
    expect(await automatic()).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: "commission.run" } })).toBe(1);
    await setPay(t, RATES);
    await pay(t, invoices[1].id);
    expect((await automatic()).find((e) => e.name === "Nimal Perera")?.amount).toBe("5000.00");
  });

  it("E-81 an automatic entry needs two people: whoever recorded the payment is its maker and can't approve it", async () => {
    const t = await team();
    await setPay(t, { ...RATES, managementOrPct: 0, operationPct: 0 });
    const { invoices } = await wonDeal(t, [["advance", "100000"], ["final", "100000"]]);
    await issue(t, invoices[0].id);
    await pay(t, invoices[0].id);
    const [entry] = await prisma.staffPayment.findMany({ where: { reason: { startsWith: AUTO_REASON } } });
    expect(entry.createdById).toBe(t.f1.user.id);
    await expect(approveStaffPayment(t.f1.actor, entry.id, entry.version, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    // Above the limit (0 = every entry): Finance first, then the CEO.
    await approveStaffPayment(t.f2.actor, entry.id, entry.version, NOW);
    const waiting = await prisma.staffPayment.findUniqueOrThrow({ where: { id: entry.id } });
    expect(waiting.status).toBe("pending_owner");
    await approveStaffPayment(t.owner.actor, entry.id, waiting.version, NOW);
    expect((await prisma.staffPayment.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe("approved");
    // People can't make an entry look automatic.
    await expect(createStaffPayment(t.f1.actor, { employeeId: t.nimal.id, type: "commission", month: "2026-11", amount: "1", reason: `${AUTO_REASON} fake` }, NOW)).rejects.toThrow(/kept for the system/);
  });

  it("E-81 a salesperson without an employee record gets nothing; the teams still get their share", async () => {
    const t = await team();
    await setPay(t, RATES);
    const stranger = await createUser(["sales"], { name: "No Record" });
    const { invoices } = await wonDeal(t, [["final", "100000"]], stranger.id);
    // Finance issues it the usual way.
    await approveInvoice(t.f1.actor, invoices[0].id, invoices[0].version, NOW);
    await pay(t, invoices[0].id);
    expect((await automatic()).map((e) => e.name)).toEqual(["Director One", "Director Two", "Yasas Developer"]);
  });
});
