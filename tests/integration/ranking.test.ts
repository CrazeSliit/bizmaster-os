/** E-75 sales ranking: a success is a won deal whose advance the client has paid; everyone sees the list, nobody sees a client in it. */
import type { InvoiceKind, InvoiceStatus } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { systemActor } from "@/server/policies/actor";
import { salesRanking, type RankingView } from "@/server/services/ranking";
import { dec } from "@/lib/money";
import { createUser, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const NOW = new Date("2026-12-10T10:00:00+05:30");
const day = (key: string) => new Date(`${key}T00:00:00Z`);
const NEXT = { nextAction: "Collect", nextActionDueAt: new Date("2026-12-20T10:00:00+05:30") };
let seq = 0;

type Bill = { kind: InvoiceKind; amount: string; status: InvoiceStatus; paid?: string; on?: string; bounced?: boolean };
const paid = (kind: InvoiceKind, amount: string, on: string): Bill => ({
  kind,
  amount,
  status: "paid",
  paid: amount,
  on,
});
const unpaid = (kind: InvoiceKind, amount: string): Bill => ({ kind, amount, status: "sent" });

async function deal(ownerId: string, bills: Bill[], over: { cancelled?: boolean; fxRate?: string } = {}) {
  const id = ++seq;
  const company = await prisma.company.create({
    data: { name: `SecretClient${id}`, normalizedName: `secretclient${id}` },
  });
  const opp = await prisma.opportunity.create({
    data: { number: `OPP-R-${id}`, companyId: company.id, title: "Work", ownerId, stage: "WON" },
  });
  const d = await prisma.deal.create({
    data: {
      number: `DEAL-R-${id}`,
      opportunityId: opp.id,
      outcome: "won",
      finalValue: bills.filter((b) => b.kind !== "recurring").reduce((t, b) => t.plus(b.amount), dec(0)),
      paymentTerms: "50_50",
      wonAt: day("2026-11-01"),
      fxRate: over.fxRate ?? "1",
      currency: over.fxRate ? "USD" : "LKR",
      cancelledAt: over.cancelled ? NOW : null,
    },
  });
  for (const b of bills) {
    const inv = await prisma.invoice.create({
      data: {
        companyId: company.id,
        dealId: d.id,
        kind: b.kind,
        dueDate: day("2026-12-31"),
        issueDate: day("2026-11-01"),
        subtotal: b.amount,
        total: b.amount,
        status: b.status,
        amountPaid: b.paid ?? "0",
        ownerId,
        ...(b.status === "paid" ? {} : NEXT),
      },
    });
    if (b.on)
      await prisma.payment.create({
        data: {
          number: `PAY-R-${id}-${inv.id}`,
          companyId: company.id,
          amount: b.paid ?? b.amount,
          method: "bank",
          receivedOn: day(b.on),
          status: b.bounced ? "bounced" : "recorded",
          recordedById: ownerId,
          allocations: { create: { invoiceId: inv.id, amount: b.paid ?? b.amount } },
        },
      });
  }
  return { deal: d, opp };
}

async function board(view: RankingView = "all") {
  const { actor } = await userWithActor(["owner"]);
  return Object.fromEntries(
    (await salesRanking(actor, view, NOW)).rows.map((r) => [r.name, [r.rank, r.successes, r.value]]),
  );
}
const seller = (name: string) => createUser(["sales"], { name });

describe("E-75 what counts as a success", () => {
  it("counts a deal once its advance is fully paid, with the deal's whole value — not before, and not twice", async () => {
    const [a, b, c] = [await seller("Amal"), await seller("Bimal"), await seller("Chamari")];
    await deal(a.id, [paid("advance", "50000", "2026-12-02"), unpaid("final", "50000")]);
    await deal(a.id, [paid("advance", "20000", "2026-12-01"), paid("final", "20000", "2026-12-05")]);
    await deal(b.id, [unpaid("advance", "90000"), unpaid("final", "90000")]);
    await deal(b.id, [
      { kind: "advance", amount: "90000", status: "partly_paid", paid: "10000", on: "2026-12-03" },
      unpaid("final", "1000"),
    ]);
    // The balance arrived but the advance did not.
    await deal(b.id, [unpaid("advance", "1000"), paid("final", "1000", "2026-12-03")]);
    // Paid in one go (100% up front, net 30): one instalment, so it is the first one too.
    await deal(c.id, [paid("final", "30000", "2026-12-04")]);
    expect(await board()).toEqual({ Amal: [1, 2, "140000.00"], Chamari: [2, 1, "30000.00"], Bimal: [null, 0, "0.00"] });
  });

  it("a cancelled deal, a bounced payment, a service invoice or a voided one is no success; foreign currency counts in LKR", async () => {
    const [a, b] = [await seller("Amal"), await seller("Bimal")];
    await deal(a.id, [paid("advance", "50000", "2026-12-02")], { cancelled: true });
    await deal(a.id, [{ ...paid("advance", "50000", "2026-12-02"), bounced: true }]);
    await deal(a.id, [paid("recurring", "5000", "2026-12-02"), unpaid("advance", "10000")]);
    await deal(a.id, [{ kind: "advance", amount: "5000", status: "void", on: "2026-12-02" }]);
    await deal(b.id, [paid("advance", "100", "2026-12-02"), unpaid("final", "100")], { fxRate: "300" });
    expect(await board()).toEqual({ Bimal: [1, 1, "60000.00"], Amal: [null, 0, "0.00"] });
  });

  it("counts in the month, quarter and year the advance came in", async () => {
    const a = await seller("Amal");
    await deal(a.id, [paid("advance", "1000", "2026-12-01")]);
    await deal(a.id, [paid("advance", "1000", "2026-11-30")]);
    await deal(a.id, [paid("advance", "1000", "2026-03-01")]);
    await deal(a.id, [paid("advance", "1000", "2025-12-31")]);
    const { actor } = await userWithActor(["hr"]);
    const counts = async () =>
      Object.fromEntries(
        await Promise.all(
          (["month", "quarter", "year", "all"] as const).map(async (v) => [
            v,
            (await salesRanking(actor, v, NOW)).rows[0].successes,
          ]),
        ),
      );
    expect(await counts()).toEqual({ month: 1, quarter: 2, year: 3, all: 4 });
  });
});

describe("E-75 the order, and who sees it", () => {
  it("more successes first, then the higher value; equal on both share a place; a former salesperson is not listed", async () => {
    const [a, b, c, d, gone] = [
      await seller("Amal"),
      await seller("Bimal"),
      await seller("Chamari"),
      await seller("Dilini"),
      await seller("Gone"),
    ];
    await deal(a.id, [paid("advance", "900000", "2026-12-02")]);
    for (const s of [b, c]) for (let i = 0; i < 2; i++) await deal(s.id, [paid("advance", "1000", "2026-12-02")]);
    await deal(d.id, [paid("advance", "5000", "2026-12-02")]);
    await deal(gone.id, [paid("advance", "5000", "2026-12-02")]);
    await prisma.user.update({ where: { id: gone.id }, data: { status: "deactivated" } });
    expect(await board()).toEqual({
      Bimal: [1, 2, "2000.00"],
      Chamari: [1, 2, "2000.00"],
      Amal: [3, 1, "900000.00"],
      Dilini: [4, 1, "5000.00"],
    });
  });

  it("P-5 every role sees the same list with their own row marked, and no client or deal in it (E-73)", async () => {
    const me = await userWithActor(["sales"]);
    const other = await seller("Other");
    await deal(me.user.id, [paid("advance", "1000", "2026-12-02")]);
    const theirs = await deal(other.id, [paid("advance", "2000", "2026-12-02")]);
    const mine = await salesRanking(me.actor, "all", NOW);
    expect(mine.rows.map((r) => [r.rank, r.isYou])).toEqual([
      [1, false],
      [2, true],
    ]);
    for (const role of ["owner", "admin_ops", "finance", "hr", "project_team"] as const) {
      const { rows } = await salesRanking((await userWithActor([role])).actor, "all", NOW);
      expect(
        rows.map((r) => ({ ...r, isYou: false })),
        role,
      ).toEqual(mine.rows.map((r) => ({ ...r, isYou: false })));
    }
    const text = JSON.stringify(mine);
    expect(text).not.toMatch(/SecretClient|DEAL-R|OPP-R/);
    expect(text).not.toContain(theirs.deal.id);
    expect(Object.keys(mine.rows[0]).sort()).toEqual(["isYou", "name", "rank", "successes", "value"]);
    await expect(salesRanking(systemActor("job"), "all", NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a handed-over opportunity's success moves to its new owner", async () => {
    const [a, b] = [await seller("Amal"), await seller("Bimal")];
    const x = await deal(a.id, [paid("advance", "1000", "2026-12-02")]);
    await prisma.opportunity.update({ where: { id: x.opp.id }, data: { ownerId: b.id } });
    expect(await board()).toEqual({ Bimal: [1, 1, "1000.00"], Amal: [null, 0, "0.00"] });
  });
});
