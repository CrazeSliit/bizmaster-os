/** Command Centre v2 pure rules (v1.1 guide, pages 16A–16G). */
import { describe, expect, it } from "vitest";
import {
  PIPELINE_STEPS,
  PIPELINE_STEP_STAGES,
  RENEWAL_WINDOWS,
  TEN_STAGES,
  allocate,
  payTeam,
  pipelineStep,
  splitEvenly,
  daysBetween,
  expenseState,
  funnelStep,
  hrTeam,
  instalmentKind,
  isSaleDone,
  monthsIn,
  percent,
  projectState,
  reached,
  renewalWindow,
  resolveRange,
  rupees,
  splitAddsUp,
  splitStatus,
  tenStage,
  yearToDate,
  type FunnelFacts,
  type FunnelInvoice,
  type StageEvents,
} from "@/lib/command";
import { dec } from "@/lib/money";
import { commissionShares } from "@/server/services/finance/auto-commission";

const NOW = new Date("2026-11-27T10:00:00+05:30");
const inv = (kind: FunnelInvoice["kind"], status: string, issued = true): FunnelInvoice => ({ kind, status, issued });
const facts = (f: Partial<FunnelFacts> = {}): FunnelFacts => ({
  firstSentAt: null,
  activityAt: [],
  dealCancelled: false,
  invoices: [],
  ...f,
});

describe("p.14 the ten stages move on events", () => {
  const events = (e: Partial<StageEvents> = {}): StageEvents => ({
    twoWay: false,
    qualified: false,
    visitDone: false,
    sentAmounts: [],
    won: false,
    invoices: [],
    delivered: false,
    ...e,
  });

  it("each event moves it one stage on, and the last one closes the sale", () => {
    const steps: Partial<StageEvents>[] = [
      {},
      { twoWay: true },
      { qualified: true },
      { visitDone: true },
      { sentAmounts: [dec(0)] },
      { sentAmounts: [dec(0), dec(100)] },
      { won: true },
      { invoices: [inv("advance", "paid"), inv("final", "draft", false)] },
      { delivered: true },
      { invoices: [inv("advance", "paid"), inv("final", "paid")] },
    ];
    let e = events();
    const reachedStages = steps.map((s) => tenStage((e = { ...e, ...s })));
    expect(reachedStages).toEqual([...TEN_STAGES]);
  });

  it("is the furthest event: a proposal sent before qualifying is still a quotation sent", () => {
    expect(tenStage(events({ sentAmounts: [dec("1500.50")] }))).toBe("quotation_sent");
  });

  it("goes back when an event is undone, and a recurring invoice is never a payment for the deal", () => {
    expect(tenStage(events({ won: true, invoices: [inv("advance", "sent"), inv("final", "draft", false)] }))).toBe(
      "accepted",
    );
    expect(tenStage(events({ won: true, invoices: [inv("recurring", "paid"), inv("final", "sent")] }))).toBe(
      "accepted",
    );
  });

  it("payment and delivery count only for a won deal", () => {
    expect(tenStage(events({ delivered: true, invoices: [inv("final", "paid")] }))).toBe("new_lead");
  });
});

describe("16I renewals and expenses", () => {
  it("every number of days is in exactly one window", () => {
    expect([-1, 0, 7, 8, 30, 31, 60, 61, 90, 91].map(renewalWindow)).toEqual([
      "overdue",
      "d7",
      "d7",
      "d30",
      "d30",
      "d60",
      "d60",
      "d90",
      "d90",
      "later",
    ]);
    expect(new Set([-1, 7, 30, 60, 90, 91].map(renewalWindow))).toEqual(new Set(RENEWAL_WINDOWS));
  });

  it("counts whole days across a month end", () => {
    expect(daysBetween("2026-11-27", "2026-12-04")).toBe(7);
    expect(daysBetween("2026-11-27", "2026-11-20")).toBe(-7);
  });

  it("puts every expense status in one group", () => {
    expect(["draft", "pending_approval", "approved", "paid", "rejected", "void"].map(expenseState)).toEqual([
      "pending",
      "pending",
      "approved",
      "paid",
      "rejected",
      "rejected",
    ]);
  });
});

describe("16A shared period filter", () => {
  it("opens on the financial year to date, January by default", () => {
    const r = resolveRange({}, NOW, 1);
    expect([r.key, r.fromKey, r.toKey, r.label]).toEqual(["ytd", "2026-01-01", "2026-12-01", "Jan – Nov 2026"]);
    expect(monthsIn(r)).toHaveLength(11);
  });

  it("resets at the start of a financial year that doesn't start in January", () => {
    expect(yearToDate(NOW, 4).fromKey).toBe("2026-04-01");
    expect(yearToDate(new Date("2026-02-10T10:00:00+05:30"), 4).fromKey).toBe("2025-04-01");
  });

  it("uses the Colombo calendar at the month boundary", () => {
    // 20:00 UTC on 31 October is already 1 November in Colombo.
    expect(yearToDate(new Date("2026-10-31T20:00:00Z"), 1).toKey).toBe("2026-12-01");
  });

  it("takes months, quarters and inclusive custom dates", () => {
    expect(resolveRange({ period: "2026-Q4" }, NOW, 1).fromKey).toBe("2026-10-01");
    expect(resolveRange({ period: "2026-02" }, NOW, 1).toKey).toBe("2026-03-01");
    const c = resolveRange({ period: "custom", from: "2026-11-05", to: "2026-11-05" }, NOW, 1);
    expect([c.fromKey, c.toKey]).toEqual(["2026-11-05", "2026-11-06"]);
  });

  it.each([
    [{ period: "custom", from: "2026-11-05" }],
    [{ period: "custom", from: "2026-02-30", to: "2026-03-01" }],
    [{ period: "custom", from: "2026-11-06", to: "2026-11-05" }],
    [{ period: "custom", from: "2000-01-01", to: "2026-11-05" }],
    [{ period: "2026-13" }],
    [{ period: "2026" }],
    [{ period: "nonsense" }],
  ])("refuses %j", (input) => {
    expect(() => resolveRange(input, NOW, 1)).toThrow();
  });
});

describe("16I invoice kind", () => {
  it("classifies every payment schedule the CRM offers", () => {
    const kinds = (n: number) => Array.from({ length: n }, (_, i) => instalmentKind(i, n));
    expect(kinds(1)).toEqual(["final"]);
    expect(kinds(2)).toEqual(["advance", "final"]);
    expect(kinds(3)).toEqual(["advance", "interim", "final"]);
  });
});

describe("16B funnel", () => {
  const sent = new Date("2026-11-01T09:00:00Z");
  const after = new Date("2026-11-04T09:00:00Z");
  const before = new Date("2026-10-28T09:00:00Z");

  it("moves a lead through the six steps", () => {
    expect(funnelStep(facts())).toBe("prospect");
    expect(funnelStep(facts({ firstSentAt: sent }))).toBe("quoted");
    expect(funnelStep(facts({ firstSentAt: sent, activityAt: [after] }))).toBe("followed_up");
    const deal = facts({ firstSentAt: sent, activityAt: [after] });
    expect(funnelStep({ ...deal, invoices: [inv("advance", "paid"), inv("final", "draft", false)] })).toBe("advance");
    expect(funnelStep({ ...deal, invoices: [inv("advance", "paid"), inv("final", "sent")] })).toBe("final");
    expect(funnelStep({ ...deal, invoices: [inv("advance", "paid"), inv("final", "paid")] })).toBe("done");
  });

  it("counts a follow-up only after the proposal was sent", () => {
    expect(funnelStep(facts({ firstSentAt: sent, activityAt: [before] }))).toBe("quoted");
  });

  it("needs the advance to be paid, not just issued", () => {
    expect(
      funnelStep(facts({ firstSentAt: sent, invoices: [inv("advance", "sent"), inv("final", "draft", false)] })),
    ).toBe("quoted");
    expect(
      funnelStep(facts({ firstSentAt: sent, invoices: [inv("advance", "partly_paid"), inv("final", "draft", false)] })),
    ).toBe("quoted");
  });

  it("is not done while an instalment is unpaid or written off; void and recurring invoices don't count", () => {
    expect(isSaleDone([])).toBe(false);
    expect(isSaleDone([inv("advance", "paid"), inv("interim", "draft", false), inv("final", "paid")])).toBe(false);
    expect(isSaleDone([inv("advance", "paid"), inv("final", "written_off")])).toBe(false);
    expect(isSaleDone([inv("final", "paid"), inv("final", "void"), inv("recurring", "sent")])).toBe(true);
    expect(isSaleDone([inv("recurring", "paid")])).toBe(false);
  });

  it("a cancelled deal goes back to its quotation step", () => {
    expect(funnelStep(facts({ firstSentAt: sent, dealCancelled: true, invoices: [inv("final", "paid")] }))).toBe(
      "quoted",
    );
  });

  it("is cumulative: a net-30 sale counts in the advance column too", () => {
    const done = funnelStep(facts({ firstSentAt: sent, invoices: [inv("final", "paid")] }));
    expect(reached(done, "advance")).toBe(true);
    expect(reached("quoted", "followed_up")).toBe(false);
  });

  it("matches the conversion figures in the guide", () => {
    expect(percent(20, 325)).toBe("6.2%");
    expect(percent(47, 812)).toBe("5.8%");
    expect(percent(20, 69, 0)).toBe("29%");
    expect(percent(0, 0)).toBe("—");
  });
});

describe("16F project states", () => {
  it("puts every project in exactly one state and a cancelled one in none", () => {
    expect(projectState("planning", false)).toBe("received");
    expect(projectState("execution", false)).toBe("ongoing");
    expect(projectState("go_live", false)).toBe("ongoing");
    expect(projectState("go_live", true)).toBe("completed");
    expect(projectState("support", true)).toBe("servicing");
    expect(projectState("renewal", true)).toBe("servicing");
    expect(projectState("closed", true)).toBe("completed");
    expect(projectState("cancelled", false)).toBeNull();
  });
});

describe("p.14 E-78 the owner's pipeline steps", () => {
  it("puts each of the ten stages in exactly one step, in order", () => {
    expect(TEN_STAGES.map((s) => pipelineStep(s, false))).toEqual([
      "lead",
      "lead",
      "qualified_lead",
      "qualified_lead",
      "follow_up",
      "follow_up",
      "sale_confirmed",
      "advance_paid",
      "advance_paid",
      "full_payment",
    ]);
    for (const s of TEN_STAGES)
      expect(
        PIPELINE_STEPS.filter((k) => k !== "payment_follow_up" && PIPELINE_STEP_STAGES[k].includes(s)),
      ).toHaveLength(1);
  });

  it("a won deal with nothing paid and an invoice past due needs a payment follow-up; nothing else does", () => {
    expect(pipelineStep("accepted", true)).toBe("payment_follow_up");
    expect(pipelineStep("accepted", false)).toBe("sale_confirmed");
    expect(pipelineStep("payment_done", true)).toBe("advance_paid");
    expect(pipelineStep("quotation_sent", true)).toBe("follow_up");
  });
});

describe("16H E-81 automatic commission rules", () => {
  it("splits an amount equally to the cent, the parts adding up exactly", () => {
    expect(splitEvenly(dec("1000"), 3).map(String)).toEqual(["333.34", "333.33", "333.33"]);
    expect(splitEvenly(dec("0.05"), 2).map(String)).toEqual(["0.03", "0.02"]);
    expect(splitEvenly(dec("10"), 0)).toEqual([]);
  });

  it("puts management in its own pay team and everyone else outside sales in operation", () => {
    expect(payTeam(true, "Management")).toBe("sales");
    expect(payTeam(false, "Management")).toBe("management");
    expect(payTeam(false, "Admin")).toBe("operation");
    expect(payTeam(false, "Development")).toBe("operation");
  });

  it("gives the salesperson their %, shares the management and operation % equally, and skips 0 %", () => {
    const people = {
      salesperson: { id: "s", userId: "u" },
      management: [
        { id: "m1", userId: null },
        { id: "m2", userId: null },
      ],
      operation: [{ id: "o1", userId: null }],
    };
    const shares = commissionShares(dec("100000"), { commissionPct: 5, managementOrPct: 2, operationPct: 0 }, people);
    expect(shares.map((s) => [s.employeeId, s.amount.toFixed(2)])).toEqual([
      ["s", "5000.00"],
      ["m1", "1000.00"],
      ["m2", "1000.00"],
    ]);
    expect(
      commissionShares(
        dec("100000"),
        { commissionPct: 5, managementOrPct: 0, operationPct: 0 },
        { ...people, salesperson: null },
      ),
    ).toEqual([]);
  });
});

describe("16H E-77 where sales go", () => {
  it("a split group adds up to 100 or is all 0", () => {
    expect(splitAddsUp([50, 30, 20])).toBe(true);
    expect(splitAddsUp([33.33, 33.33, 33.34])).toBe(true);
    expect(splitAddsUp([0, 0, 0])).toBe(true);
    expect(splitAddsUp([50, 30, 10])).toBe(false);
    expect(splitAddsUp([60, 30, 20])).toBe(false);
  });

  it("allocates to the cent and the shares add up to the whole", () => {
    const parts = allocate(dec("100000.01"), [33.33, 33.33, 33.34]);
    expect(parts.map(String)).toEqual(["33330", "33330", "33340.01"]);
    expect(parts.reduce((t, x) => t.plus(x), dec(0)).toString()).toBe("100000.01");
    expect(allocate(dec("1000"), [40, 20, 20, 20]).map(String)).toEqual(["400", "200", "200", "200"]);
    expect(allocate(dec("10"), [100, 0]).map(String)).toEqual(["10", "0"]);
    expect(allocate(dec("0.03"), [50, 50]).map(String)).toEqual(["0.02", "0.01"]);
  });

  it("says how the actual stands against the plan", () => {
    expect(splitStatus(null, dec(5))).toEqual({ text: "—", bad: false });
    expect(splitStatus(dec(1000), dec(400))).toEqual({ text: "LKR 600 left", bad: false });
    expect(splitStatus(dec(1000), dec(1500))).toEqual({ text: "LKR 500 over", bad: true });
    expect(splitStatus(dec(1000), dec(1000))).toEqual({ text: "On plan", bad: false });
    expect(splitStatus(dec(1000), dec(1200), "keep")).toEqual({ text: "LKR 200 more than planned", bad: false });
    expect(splitStatus(dec(1000), dec(700), "keep")).toEqual({ text: "LKR 300 less than planned", bad: true });
  });
});

describe("16G HR teams", () => {
  it("splits people into management, sales, back office and admin", () => {
    expect(hrTeam(true, "Engineering")).toBe("sales");
    expect(hrTeam(true, "Management")).toBe("sales");
    expect(hrTeam(false, "Sales")).toBe("sales");
    expect(hrTeam(false, "Management")).toBe("management");
    expect(hrTeam(false, "Executive office")).toBe("management");
    expect(hrTeam(false, "Board of Directors")).toBe("management");
    expect(hrTeam(false, "Administration")).toBe("admin");
    expect(hrTeam(false, "Admin")).toBe("admin");
    expect(hrTeam(false, "Accounts")).toBe("back_office");
    expect(hrTeam(false, "Wholesales support")).toBe("back_office");
  });
});

it("16D prints whole rupees with separators", () => {
  expect(rupees(dec("20275000"))).toBe("20,275,000");
  expect(rupees(dec("999.50"))).toBe("1,000");
  expect(rupees(dec("-1200.4"))).toBe("-1,200");
});
