/** Command Centre v2 pure rules (v1.1 guide, pages 16A–16G). */
import { describe, expect, it } from "vitest";
import { RENEWAL_WINDOWS, TEN_STAGES, daysBetween, expenseState, funnelStep, hrTeam, instalmentKind, isSaleDone, monthsIn, percent, projectState, reached, renewalWindow, resolveRange, rupees, tenStage, yearToDate, type FunnelFacts, type FunnelInvoice, type StageEvents } from "@/lib/command";
import { dec } from "@/lib/money";

const NOW = new Date("2026-11-27T10:00:00+05:30");
const inv = (kind: FunnelInvoice["kind"], status: string, issued = true): FunnelInvoice => ({ kind, status, issued });
const facts = (f: Partial<FunnelFacts> = {}): FunnelFacts => ({ firstSentAt: null, activityAt: [], dealCancelled: false, invoices: [], ...f });

describe("p.14 the ten stages move on events", () => {
  const events = (e: Partial<StageEvents> = {}): StageEvents => ({ twoWay: false, qualified: false, visitDone: false, sentAmounts: [], won: false, invoices: [], delivered: false, ...e });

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
    expect(tenStage(events({ won: true, invoices: [inv("advance", "sent"), inv("final", "draft", false)] }))).toBe("accepted");
    expect(tenStage(events({ won: true, invoices: [inv("recurring", "paid"), inv("final", "sent")] }))).toBe("accepted");
  });

  it("payment and delivery count only for a won deal", () => {
    expect(tenStage(events({ delivered: true, invoices: [inv("final", "paid")] }))).toBe("new_lead");
  });
});

describe("16I renewals and expenses", () => {
  it("every number of days is in exactly one window", () => {
    expect([-1, 0, 7, 8, 30, 31, 60, 61, 90, 91].map(renewalWindow)).toEqual(["overdue", "d7", "d7", "d30", "d30", "d60", "d60", "d90", "d90", "later"]);
    expect(new Set([-1, 7, 30, 60, 90, 91].map(renewalWindow))).toEqual(new Set(RENEWAL_WINDOWS));
  });

  it("counts whole days across a month end", () => {
    expect(daysBetween("2026-11-27", "2026-12-04")).toBe(7);
    expect(daysBetween("2026-11-27", "2026-11-20")).toBe(-7);
  });

  it("puts every expense status in one group", () => {
    expect(["draft", "pending_approval", "approved", "paid", "rejected", "void"].map(expenseState)).toEqual(["pending", "pending", "approved", "paid", "rejected", "rejected"]);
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
    expect(funnelStep(facts({ firstSentAt: sent, invoices: [inv("advance", "sent"), inv("final", "draft", false)] }))).toBe("quoted");
    expect(funnelStep(facts({ firstSentAt: sent, invoices: [inv("advance", "partly_paid"), inv("final", "draft", false)] }))).toBe("quoted");
  });

  it("is not done while an instalment is unpaid or written off; void and recurring invoices don't count", () => {
    expect(isSaleDone([])).toBe(false);
    expect(isSaleDone([inv("advance", "paid"), inv("interim", "draft", false), inv("final", "paid")])).toBe(false);
    expect(isSaleDone([inv("advance", "paid"), inv("final", "written_off")])).toBe(false);
    expect(isSaleDone([inv("final", "paid"), inv("final", "void"), inv("recurring", "sent")])).toBe(true);
    expect(isSaleDone([inv("recurring", "paid")])).toBe(false);
  });

  it("a cancelled deal goes back to its quotation step", () => {
    expect(funnelStep(facts({ firstSentAt: sent, dealCancelled: true, invoices: [inv("final", "paid")] }))).toBe("quoted");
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
