/** Partners (v1.1 guide 16G, page 21, E-69): terms, cash-based commission, append-only ledger, payouts, access. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { dispatchPendingEvents } from "@/server/events/dispatcher";
import { visibleTabs } from "@/server/policies/command";
import { operation } from "@/server/services/command-centre/operation";
import { partnerPayable, partners, partnersTables } from "@/server/services/command-centre/partners";
import { pay } from "@/server/services/command-centre/pay";
import { exportTab, reportCsv, tabReport } from "@/server/services/command-centre/report";
import { sales } from "@/server/services/command-centre/sales";
import { today } from "@/server/services/command-centre/today";
import { approveInvoice, createInvoiceDraft, sendInvoice } from "@/server/services/finance/invoices";
import { markChequeBounced, recordPayment } from "@/server/services/finance/payments";
import { createStaffPayment, approveStaffPayment } from "@/server/services/finance/staff-payments";
import {
  addPartnerTerm,
  adjustPartnerLedger,
  approvePartnerPayout,
  createPartnerOrder,
  createPartnerPayout,
  fullDue,
  holdPartnerEntry,
  markPartnerPayoutPaid,
  paidShare,
  reconcilePartnerOrders,
  rejectPartnerPayout,
  savePartner,
  setPartnerOrderStatus,
} from "@/server/services/partners";
import { updateSetting } from "@/server/services/settings";
import { dec } from "@/lib/money";
import { actorFor, auditEntries, createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const day = (key: string) => new Date(`${key}T00:00:00Z`);
const NOW = at("2026-11-27T10:00:00");
const YTD = { period: "ytd" };
let seq = 0;

async function team() {
  const owner = await userWithActor(["owner"], { now: NOW });
  const ops = await userWithActor(["admin_ops"], { now: NOW });
  const f1 = await userWithActor(["finance"], { now: NOW });
  const f2 = await userWithActor(["finance"], { now: NOW });
  const rep = await createUser(["sales"], { name: "Nimal" });
  const partnerId = await savePartner(
    owner.actor,
    { name: "Partner One", services: "Websites", apiStatus: "live", slaDays: 10 },
    undefined,
    NOW,
  );
  return { owner, ops, f1, f2, rep, partnerId };
}
type Team = Awaited<ReturnType<typeof team>>;

const percent = (t: Team, pct: string, o: { from?: string; catalogItemId?: string } = {}) =>
  addPartnerTerm(
    t.owner.actor,
    {
      partnerId: t.partnerId,
      kind: "percent_of_sale",
      pct,
      effectiveFrom: o.from ?? "2026-01-01",
      catalogItemId: o.catalogItemId,
    },
    NOW,
  );
const item = async (key: string) => (await prisma.serviceCatalogItem.findUniqueOrThrow({ where: { key } })).id;

/** A won deal with one invoice per amount, all sent. Lines are [service key, LKR]. */
async function deal(
  t: Team,
  invoices: string[],
  o: { lines?: [string, string][]; wonAt?: Date; fxRate?: string } = {},
) {
  const name = `Client ${++seq}`;
  const total = invoices.reduce((s, a) => s.plus(a), dec(0));
  const company = await prisma.company.create({ data: { name, normalizedName: name.toLowerCase(), email: "a@b.lk" } });
  const opp = await prisma.opportunity.create({
    data: { number: `OPP-X-${++seq}`, companyId: company.id, title: "Work", ownerId: t.rep.id, stage: "WON" },
  });
  const lines = o.lines ?? [["website", total.toFixed(2)]];
  const d = await prisma.deal.create({
    data: {
      number: `DEAL-X-${++seq}`,
      opportunityId: opp.id,
      outcome: "won",
      finalValue: total,
      currency: o.fxRate ? "USD" : "LKR",
      fxRate: o.fxRate ?? "1",
      paymentTerms: "50_50",
      wonAt: o.wonAt ?? at("2026-11-02T10:00:00"),
      lines: {
        create: await Promise.all(
          lines.map(async ([k, a]) => ({
            catalogItemId: await item(k),
            description: k,
            quantity: 1,
            unitPrice: a,
            lineTotal: a,
          })),
        ),
      },
    },
    include: { lines: true },
  });
  const fin = await actorFor(t.f1.user.id, { now: NOW });
  const ids: string[] = [];
  for (const [i, amount] of invoices.entries()) {
    const draft = await createInvoiceDraft(
      fin,
      {
        companyId: company.id,
        dealId: d.id,
        dueDate: "2026-12-20",
        kind: i === invoices.length - 1 ? "final" : "advance",
        lines: [{ description: `Part ${i + 1}`, quantity: "1", unitPrice: amount }],
      },
      NOW,
    );
    const ok = await approveInvoice(fin, draft.id, draft.version, NOW);
    await sendInvoice(fin, ok.id, ok.version, NOW);
    ids.push(draft.id);
  }
  return { deal: d, company, invoices: ids };
}

/** Events carry the real clock; pin them to the test date so the ledger month never depends on today. */
async function dispatch() {
  await prisma.domainEvent.updateMany({ data: { occurredAt: NOW } });
  await dispatchPendingEvents({ now: new Date(Date.now() + 1000) });
}

const payInvoice = async (
  t: Team,
  companyId: string,
  invoiceId: string,
  amount: string,
  method: "bank" | "cheque" = "bank",
) => {
  const { payment } = await recordPayment(
    await actorFor(t.f1.user.id, { now: NOW }),
    {
      companyId,
      amount,
      method,
      receivedOn: "2026-11-26",
      ...(method === "cheque" ? { reference: "CHQ1" } : {}),
      allocations: [{ invoiceId, amount }],
    },
    NOW,
  );
  await dispatch();
  return payment;
};
const order = (t: Team, dealLineId: string) =>
  createPartnerOrder(t.ops.actor, { partnerId: t.partnerId, dealLineId }, NOW);
const ledger = async (t: Team) =>
  (await prisma.partnerLedgerEntry.findMany({ where: { partnerId: t.partnerId }, orderBy: { createdAt: "asc" } })).map(
    (l) => [l.type, l.amount.toFixed(2)],
  );
const row = async (t: Team) => (await partners(t.owner.actor, YTD, NOW)).partners.find((p) => p.id === t.partnerId)!;

describe("page 21 rules", () => {
  it("works out the full due for each kind of terms, including the guide's worked example", () => {
    const base = { pct: null, fixedAmount: null, baseCost: null, directCost: null };
    expect(fullDue({ ...base, kind: "percent_of_sale", pct: dec("28") }, dec(1840000)).toFixed(2)).toBe("515200.00");
    expect(fullDue({ ...base, kind: "fixed", fixedAmount: dec(5000) }, dec(1)).toFixed(2)).toBe("5000.00");
    expect(
      fullDue(
        { ...base, kind: "profit_share", pct: dec(50), baseCost: dec(60000), directCost: dec(3000) },
        dec(100000),
      ).toFixed(2),
    ).toBe("78500.00");
    // A loss is not shared; the base cost is still due.
    expect(
      fullDue(
        { ...base, kind: "profit_share", pct: dec(50), baseCost: dec(60000), directCost: dec(3000) },
        dec(50000),
      ).toFixed(2),
    ).toBe("60000.00");
  });

  it("the paid share is between 0 and 1, and a credit note lowers what is billed", () => {
    const i = (total: number, paid: number, credited = 0) => ({
      total: dec(total),
      amountPaid: dec(paid),
      credited: dec(credited),
    });
    expect(paidShare([]).toString()).toBe("0");
    expect(paidShare([i(100, 50), i(100, 0)]).toString()).toBe("0.25");
    expect(paidShare([i(100, 80, 20)]).toString()).toBe("1");
    expect(paidShare([i(100, 150)]).toString()).toBe("1");
    expect(paidShare([i(100, 0, 100)]).toString()).toBe("0");
  });
});

describe("16G commission is earned only as cash arrives", () => {
  it("accrues with each payment and reaches the full due when everything is paid", async () => {
    const t = await team();
    await percent(t, "30");
    const d = await deal(t, ["40000", "60000"]);
    await order(t, d.deal.lines[0].id);
    expect(await ledger(t)).toEqual([]);
    await payInvoice(t, d.company.id, d.invoices[0], "40000");
    expect(await ledger(t)).toEqual([["accrual", "12000.00"]]);
    await payInvoice(t, d.company.id, d.invoices[1], "60000");
    expect(await ledger(t)).toEqual([
      ["accrual", "12000.00"],
      ["accrual", "18000.00"],
    ]);
  });

  it("tax on the invoice changes nothing: commission is on the value before tax", async () => {
    const t = await team();
    await percent(t, "10");
    const d = await deal(t, ["100000"]);
    await prisma.invoice.update({ where: { id: d.invoices[0] }, data: { taxTotal: "18000", total: "118000" } });
    await order(t, d.deal.lines[0].id);
    await payInvoice(t, d.company.id, d.invoices[0], "118000");
    expect(await ledger(t)).toEqual([["accrual", "10000.00"]]);
  });

  it("a bounced cheque takes it back, and running it again changes nothing", async () => {
    const t = await team();
    await percent(t, "30");
    const d = await deal(t, ["100000"]);
    await order(t, d.deal.lines[0].id);
    const p = await payInvoice(t, d.company.id, d.invoices[0], "100000", "cheque");
    await markChequeBounced(await actorFor(t.f1.user.id, { now: NOW }), p.id, "Insufficient funds", NOW);
    await dispatch();
    expect(await ledger(t)).toEqual([
      ["accrual", "30000.00"],
      ["reversal", "-30000.00"],
    ]);
    expect(await prisma.$transaction((tx) => reconcilePartnerOrders(tx, [d.deal.id, d.deal.id], NOW))).toBe(0);
    expect((await row(t)).payable.toString()).toBe("0");
  });

  it("pays only for the partner's own line, in LKR, and catches up when the client had paid already", async () => {
    const t = await team();
    await percent(t, "50");
    const d = await deal(t, ["100"], {
      lines: [
        ["website", "75"],
        ["ecommerce", "25"],
      ],
      fxRate: "300",
    });
    await payInvoice(t, d.company.id, d.invoices[0], "100");
    await order(t, d.deal.lines.find((l) => l.description === "ecommerce")!.id);
    expect(await ledger(t)).toEqual([["accrual", "3750.00"]]);
  });

  it("a written-off balance earns nothing, and cancelling the order or the deal reverses what was earned", async () => {
    const t = await team();
    await percent(t, "10");
    const d = await deal(t, ["50000", "50000"]);
    const o = await order(t, d.deal.lines[0].id);
    await payInvoice(t, d.company.id, d.invoices[0], "50000");
    await prisma.invoice.update({ where: { id: d.invoices[1] }, data: { status: "written_off" } });
    await prisma.$transaction((tx) => reconcilePartnerOrders(tx, [d.deal.id], NOW));
    expect(await ledger(t)).toEqual([["accrual", "5000.00"]]);
    await setPartnerOrderStatus(t.ops.actor, o.id, { status: "cancelled", version: o.version }, NOW);
    expect((await ledger(t)).at(-1)).toEqual(["reversal", "-5000.00"]);
  });
});

describe("page 21 terms", () => {
  it("an order keeps the rule it was sold under, whatever is agreed later", async () => {
    const t = await team();
    await percent(t, "20");
    await percent(t, "40", { from: "2026-11-10" });
    const before = await deal(t, ["1000"]);
    const after = await deal(t, ["1000"], { wonAt: at("2026-11-10T09:00:00") });
    expect((await order(t, before.deal.lines[0].id)).pct?.toString()).toBe("20");
    expect((await order(t, after.deal.lines[0].id)).pct?.toString()).toBe("40");
    await percent(t, "99", { from: "2026-11-01" });
    await payInvoice(t, before.company.id, before.invoices[0], "1000");
    expect(await ledger(t)).toEqual([["accrual", "200.00"]]);
  });

  it("a service's own terms win over the general ones, and without any terms there is no order", async () => {
    const t = await team();
    const d = await deal(t, ["2000"], {
      lines: [
        ["website", "1000"],
        ["ecommerce", "1000"],
      ],
    });
    await expect(order(t, d.deal.lines[0].id)).rejects.toThrow("no terms");
    await percent(t, "10", { catalogItemId: await item("website") });
    const web = d.deal.lines.find((l) => l.description === "website")!;
    const eco = d.deal.lines.find((l) => l.description === "ecommerce")!;
    expect((await order(t, web.id)).pct?.toString()).toBe("10");
    await expect(order(t, eco.id)).rejects.toThrow("no terms");
    await percent(t, "25");
    expect((await order(t, eco.id)).pct?.toString()).toBe("25");
  });

  it.each([
    [{ kind: "percent_of_sale" as const }],
    [{ kind: "percent_of_sale" as const, pct: "0" }],
    [{ kind: "percent_of_sale" as const, pct: "101" }],
    [{ kind: "fixed" as const }],
    [{ kind: "profit_share" as const, pct: "50" }],
    [{ kind: "other" as never, pct: "5" }],
    [{ kind: "percent_of_sale" as const, pct: "5", effectiveFrom: "2026-02-30" }],
    [{ kind: "percent_of_sale" as const, pct: "5", catalogItemId: "nope" }],
  ])("refuses terms %j", async (o) => {
    const t = await team();
    await expect(
      addPartnerTerm(t.owner.actor, { partnerId: t.partnerId, effectiveFrom: "2026-01-01", ...o }, NOW),
    ).rejects.toThrow(ValidationError);
  });

  it("one partner per sold line, and only for a deal that is still on", async () => {
    const t = await team();
    await percent(t, "10");
    const d = await deal(t, ["1000"]);
    const o = await order(t, d.deal.lines[0].id);
    await expect(order(t, d.deal.lines[0].id)).rejects.toThrow("already has a partner");
    await setPartnerOrderStatus(t.ops.actor, o.id, { status: "cancelled", version: o.version }, NOW);
    await order(t, d.deal.lines[0].id);
    await prisma.deal.update({ where: { id: d.deal.id }, data: { cancelledAt: NOW } });
    await expect(order(t, d.deal.lines[0].id)).rejects.toThrow("still on");
  });
});

/** A partner who is owed `due` LKR. */
async function owed(t: Team, due: string) {
  await percent(t, "100");
  const d = await deal(t, [due]);
  await order(t, d.deal.lines[0].id);
  await payInvoice(t, d.company.id, d.invoices[0], due);
  return d;
}
const limit = async (t: Team, approvalLimit: number) =>
  updateSetting(
    t.owner.actor,
    "finance.staffPay",
    { commissionPct: 0, approvalLimit },
    (await prisma.setting.findUnique({ where: { key: "finance.staffPay" } }))?.version ?? 0,
  );

describe("16G payouts", () => {
  it("payable = earned − paid, through a whole payout", async () => {
    const t = await team();
    await limit(t, 1_000_000);
    await owed(t, "50000");
    const p = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    expect([p.amount.toFixed(2), p.ownerRequired]).toEqual(["50000.00", false]);
    await expect(approvePartnerPayout(t.f1.actor, p.id, p.version, NOW)).rejects.toThrow("you made");
    expect(await approvePartnerPayout(t.f2.actor, p.id, p.version, NOW)).toBe("approved");
    // Approving pays nothing.
    expect((await row(t)).payable.toFixed(2)).toBe("50000.00");
    await markPartnerPayoutPaid(
      t.f1.actor,
      p.id,
      { paidOn: "2026-11-27", reference: "BANK-1", version: p.version + 1 },
      NOW,
    );
    const r = await row(t);
    expect([r.earned, r.paid, r.payable].map((x) => x.toFixed(2))).toEqual(["50000.00", "50000.00", "0.00"]);
    expect(r.earned.minus(r.paid).eq(r.payable)).toBe(true);
    expect((await partnerPayable()).toFixed(2)).toBe("0.00");
    await expect(createPartnerPayout(t.f1.actor, t.partnerId, NOW)).rejects.toThrow("nothing to pay");
  });

  it("above the limit it needs Finance and then the CEO; with no limit set, always", async () => {
    const t = await team();
    await owed(t, "1000");
    const p = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    expect(await approvePartnerPayout(t.f2.actor, p.id, p.version, NOW)).toBe("pending_owner");
    await expect(approvePartnerPayout(t.f2.actor, p.id, p.version + 1, NOW)).rejects.toThrow("needs the CEO");
    await expect(
      rejectPartnerPayout(t.f2.actor, p.id, { reason: "Not mine to reject", version: p.version + 1 }, NOW),
    ).rejects.toThrow("needs the CEO");
    expect(await approvePartnerPayout(t.owner.actor, p.id, p.version + 1, NOW)).toBe("approved");
  });

  it("one open payout at a time; a rejected one frees its lines, none is ever paid twice", async () => {
    const t = await team();
    await owed(t, "1000");
    const first = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    await expect(createPartnerPayout(t.f2.actor, t.partnerId, NOW)).rejects.toThrow("open payout");
    await rejectPartnerPayout(t.f2.actor, first.id, { reason: "Wrong amount", version: first.version }, NOW);
    const second = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    expect(second.amount.toFixed(2)).toBe("1000.00");
    await approvePartnerPayout(t.owner.actor, second.id, second.version, NOW);
    await markPartnerPayoutPaid(
      t.f1.actor,
      second.id,
      { paidOn: "2026-11-27", reference: "B2", version: second.version + 1 },
      NOW,
    );
    await expect(
      markPartnerPayoutPaid(
        t.f1.actor,
        second.id,
        { paidOn: "2026-11-27", reference: "B2", version: second.version + 2 },
        NOW,
      ),
    ).rejects.toThrow("Only an approved");
    expect((await row(t)).paid.toFixed(2)).toBe("1000.00");
  });

  it("a held line stays out of the payout, keeps its amount, and is paid after its release", async () => {
    const t = await team();
    await owed(t, "1000");
    await adjustPartnerLedger(
      t.f1.actor,
      { partnerId: t.partnerId, amount: "250.50", reason: "Agreed extra work" },
      NOW,
    );
    const extra = await prisma.partnerLedgerEntry.findFirstOrThrow({ where: { type: "adjustment" } });
    await holdPartnerEntry(t.f1.actor, extra.id, { hold: true, reason: "Partner disputes it" }, NOW);
    const r = await row(t);
    expect([r.payable.toFixed(2), r.held.toFixed(2)]).toEqual(["1250.50", "250.50"]);
    const p = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    expect(p.amount.toFixed(2)).toBe("1000.00");
    const tied = await prisma.partnerLedgerEntry.findFirstOrThrow({ where: { payoutId: p.id } });
    await expect(holdPartnerEntry(t.f1.actor, tied.id, { hold: true, reason: "Too late now" }, NOW)).rejects.toThrow(
      "already in a payout",
    );
    await approvePartnerPayout(t.owner.actor, p.id, p.version, NOW);
    await markPartnerPayoutPaid(
      t.f1.actor,
      p.id,
      { paidOn: "2026-11-27", reference: "B3", version: p.version + 1 },
      NOW,
    );
    await holdPartnerEntry(t.f1.actor, extra.id, { hold: false, reason: "Settled with them" }, NOW);
    expect((await createPartnerPayout(t.f1.actor, t.partnerId, NOW)).amount.toFixed(2)).toBe("250.50");
    expect((await prisma.partnerLedgerEntry.findUniqueOrThrow({ where: { id: extra.id } })).amount.toFixed(2)).toBe(
      "250.50",
    );
  });

  it("a reversal after a payout is taken off the next one, never paid out", async () => {
    const t = await team();
    const d = await owed(t, "1000");
    const p = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    await approvePartnerPayout(t.owner.actor, p.id, p.version, NOW);
    await markPartnerPayoutPaid(
      t.f1.actor,
      p.id,
      { paidOn: "2026-11-27", reference: "B4", version: p.version + 1 },
      NOW,
    );
    await prisma.deal.update({ where: { id: d.deal.id }, data: { cancelledAt: NOW } });
    await expect(createPartnerPayout(t.f1.actor, t.partnerId, NOW)).rejects.toThrow("nothing to pay");
    await prisma.$transaction((tx) => reconcilePartnerOrders(tx, [d.deal.id], NOW));
    expect((await row(t)).payable.toFixed(2)).toBe("-1000.00");
  });

  it("the automation engine can take no money step (P-4)", async () => {
    const t = await team();
    await owed(t, "1000");
    const p = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    const robot = { kind: "system", job: "test" } as const;
    for (const run of [
      () => approvePartnerPayout(robot, p.id, p.version, NOW),
      () => createPartnerPayout(robot, t.partnerId, NOW),
      () => markPartnerPayoutPaid(robot, p.id, { paidOn: "2026-11-27", reference: "R", version: p.version }, NOW),
      () => adjustPartnerLedger(robot, { partnerId: t.partnerId, amount: "5", reason: "Robot here" }, NOW),
    ])
      await expect(run()).rejects.toThrow(ForbiddenError);
  });

  it("refuses a bad date, a missing reference and a closed month", async () => {
    const t = await team();
    await owed(t, "1000");
    const p = await createPartnerPayout(t.f1.actor, t.partnerId, NOW);
    await approvePartnerPayout(t.owner.actor, p.id, p.version, NOW);
    const go = (o: { paidOn?: string; reference?: string }) =>
      markPartnerPayoutPaid(
        t.f1.actor,
        p.id,
        { paidOn: "2026-11-27", reference: "B5", version: p.version + 1, ...o },
        NOW,
      );
    await expect(go({ paidOn: "2026-11-28" })).rejects.toThrow(ValidationError);
    await expect(go({ reference: " " })).rejects.toThrow(ValidationError);
    await prisma.monthClose.create({ data: { period: "2026-10", status: "closed" } });
    await expect(go({ paidOn: "2026-10-30" })).rejects.toThrow("closed");
  });
});

describe("16G access", () => {
  it("Owner, Admin and Finance open it; sales, HR and the project team don't", async () => {
    const t = await team();
    for (const a of [t.owner, t.ops, t.f1]) expect(await visibleTabs(a.actor)).toContain("partners");
    for (const role of ["sales", "hr", "project_team"] as const) {
      const o = await userWithActor([role], { now: NOW });
      await expect(partners(o.actor, YTD, NOW)).rejects.toThrow(ForbiddenError);
    }
    expect(await auditEntries({ action: "command.tab", outcome: "denied" })).toHaveLength(3);
  });

  it("terms are the Owner's, orders Operations', money Finance's", async () => {
    const t = await team();
    await percent(t, "10");
    const d = await deal(t, ["1000"]);
    for (const a of [t.ops, t.f1]) {
      await expect(
        addPartnerTerm(
          a.actor,
          { partnerId: t.partnerId, kind: "fixed", fixedAmount: "5", effectiveFrom: "2026-01-01" },
          NOW,
        ),
      ).rejects.toThrow(ForbiddenError);
      await expect(savePartner(a.actor, { name: "Other", services: "Hosting" }, undefined, NOW)).rejects.toThrow(
        ForbiddenError,
      );
    }
    await expect(
      createPartnerOrder(t.f1.actor, { partnerId: t.partnerId, dealLineId: d.deal.lines[0].id }, NOW),
    ).rejects.toThrow("Only Operations");
    await expect(createPartnerPayout(t.ops.actor, t.partnerId, NOW)).rejects.toThrow("Only Finance");
    await expect(
      adjustPartnerLedger(t.ops.actor, { partnerId: t.partnerId, amount: "5", reason: "Not allowed" }, NOW),
    ).rejects.toThrow("Only Finance");
  });
});

describe("partners in the other tabs", () => {
  it("the Operation tab names the partner, or In-house", async () => {
    const t = await team();
    await percent(t, "10");
    const a = await deal(t, ["1000"]);
    const b = await deal(t, ["1000"]);
    await order(t, a.deal.lines[0].id);
    for (const x of [a, b]) {
      const client = await prisma.client.create({
        data: { companyId: x.company.id, accountManagerId: t.rep.id, status: "active" },
      });
      await prisma.project.create({
        data: {
          number: `PRJ-X-${++seq}`,
          clientId: client.id,
          dealId: x.deal.id,
          name: "Project",
          startDate: day("2026-11-02"),
          pmId: t.rep.id,
          stage: "execution",
          nextAction: "Go",
          nextActionDueAt: NOW,
        },
      });
    }
    expect((await operation(t.owner.actor, YTD, NOW)).projects.map((p) => p.partner).sort()).toEqual([
      "In-house",
      "Partner One",
    ]);
  });

  it("the Sales partner filter takes only the partner's lines, and agrees with the Partners tab", async () => {
    const t = await team();
    await percent(t, "10");
    const d = await deal(t, ["100000"], {
      lines: [
        ["website", "70000"],
        ["ecommerce", "30000"],
      ],
    });
    await order(t, d.deal.lines.find((l) => l.description === "ecommerce")!.id);
    await payInvoice(t, d.company.id, d.invoices[0], "100000");
    const s = await sales(t.owner.actor, { ...YTD, partnerId: t.partnerId }, NOW);
    expect([s.total.toFixed(2), s.deals]).toEqual(["30000.00", 1]);
    expect((await sales(t.owner.actor, YTD, NOW)).total.toFixed(2)).toBe("100000.00");
    expect((await row(t)).sales.toFixed(2)).toBe("30000.00");
  });

  it("the Finance tab's partner team shows the ledger balance plus incentive and bonus entries", async () => {
    const t = await team();
    await owed(t, "40000");
    await expect(
      createStaffPayment(
        t.f1.actor,
        { partnerId: t.partnerId, type: "commission", month: "2026-11", amount: "1", reason: "Not from here" },
        NOW,
      ),
    ).rejects.toThrow("partner ledger");
    await expect(
      createStaffPayment(t.f1.actor, { type: "bonus", month: "2026-11", amount: "1", reason: "Nobody chosen" }, NOW),
    ).rejects.toThrow("Choose the person");
    await expect(
      createStaffPayment(
        t.f1.actor,
        {
          partnerId: t.partnerId,
          employeeId: "x",
          type: "bonus",
          month: "2026-11",
          amount: "1",
          reason: "Both chosen",
        },
        NOW,
      ),
    ).rejects.toThrow("Choose the person");
    const e = await createStaffPayment(
      t.f1.actor,
      { partnerId: t.partnerId, type: "incentive", month: "2026-11", amount: "5000", reason: "Quarter target" },
      NOW,
    );
    await approveStaffPayment(t.owner.actor, e.id, e.version, NOW);
    const p = await pay(t.f1.actor, {}, NOW);
    const team3 = p.teams.find((x) => x.key === "partner")!;
    expect(team3.rows.map((r) => [r.name, r.salary, r.commission, r.incentive, r.total].map(String))).toEqual([
      ["Partner One", "0", "40000", "5000", "45000"],
    ]);
    expect(p.payable.toString()).toBe("45000");
    expect(
      (await pay(t.f1.actor, { period: "2026-10" }, NOW)).teams
        .find((x) => x.key === "partner")!
        .rows.map((r) => r.commission.toString()),
    ).toEqual(["0"]);
  });

  it("Today for Admin has no revenue and only their own list; the Owner keeps the CEO dashboard", async () => {
    const t = await team();
    await owed(t, "1000");
    const x = await today(t.ops.actor, NOW);
    expect(x.partnerPayable?.toFixed(2)).toBe("1000.00");
    expect(JSON.stringify(Object.keys(x))).not.toContain("revenue");
    await expect(today(t.owner.actor, NOW)).rejects.toThrow(ForbiddenError);
    await expect(today(t.f1.actor, NOW)).rejects.toThrow(ForbiddenError);
  });

  it("totals are the sum of the partners, and the export matches the screen", async () => {
    const t = await team();
    await owed(t, "1000");
    const other = await savePartner(t.owner.actor, { name: "Partner Two", services: "Hosting" }, undefined, NOW);
    await adjustPartnerLedger(t.f1.actor, { partnerId: other, amount: "500", reason: "Opening balance" }, NOW);
    const [table] = partnersTables(await partners(t.f1.actor, YTD, NOW));
    expect(table.total).toEqual(["Total", "", "", "1", "0", "1,000", "1,500", "0", "1,500"]);
    expect(reportCsv(await tabReport(t.f1.actor, "partners", "performance", YTD, NOW))).toContain(
      "Total,,,1,0,1000,1500,0,1500",
    );
    for (const [a, tab] of [
      [t.f1.actor, "partners"],
      [t.ops.actor, "today"],
    ] as const) {
      const pdf = await exportTab(a, tab, "performance", YTD, "pdf", NOW);
      expect(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    }
  });

  it("counts delivery days against the SLA", async () => {
    const t = await team();
    await percent(t, "10");
    const d = await deal(t, ["1000"]);
    const o = await order(t, d.deal.lines[0].id);
    const later = new Date(NOW.getTime() + 12 * 86400_000);
    const ops = await actorFor(t.ops.user.id, { now: later });
    await expect(setPartnerOrderStatus(ops, o.id, { status: "active", version: o.version }, later)).rejects.toThrow(
      "can't become",
    );
    await setPartnerOrderStatus(ops, o.id, { status: "in_progress", version: o.version }, later);
    await setPartnerOrderStatus(ops, o.id, { status: "active", version: o.version + 1 }, later);
    const r = (await partners(await actorFor(t.owner.user.id, { now: later }), YTD, later)).partners[0];
    expect([r.average, r.late, r.counts.active]).toEqual([12, true, 1]);
  });
});
