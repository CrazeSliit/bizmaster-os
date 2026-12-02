/** CRM stage rules (C-1, CRM-EXIT) with the board of E-79: New lead, Qualified, Proposal / quotation, Negotiation. */
import { describe, expect, it } from "vitest";
import type { OpportunityStage } from "@prisma/client";
import { BOARD_STAGES, CHART_GROUPS, OPEN_STAGES, STAGES, boardStage, checkStageMove, stageLabel, type StageFacts } from "@/lib/crm";

const none: StageFacts = { hasTwoWayActivity: false, needKnown: false, budgetKnown: false, decisionMakerKnown: false, timelineKnown: false, hasMeeting: false, hasSentProposal: false };
const qualified: StageFacts = {
  ...none,
  hasTwoWayActivity: true,
  needKnown: true,
  needText: "Website",
  budgetKnown: true,
  budgetText: "1M",
  decisionMakerKnown: true,
  decisionMakerText: "Nimal",
  timelineKnown: true,
  timelineText: "Q1",
  requirement: "An e-commerce website with a payment gateway and delivery.",
  potentialValue: "800000",
  expectedCloseDate: "2027-01-31",
};
const keys = (from: OpportunityStage, to: OpportunityStage, f: StageFacts) => checkStageMove(from, to, f).missing.map((m) => m.key);

describe("E-79 board stages", () => {
  it("drops Contacted, Meeting / visit and Requirement from the board, and puts their records in a column", () => {
    expect(BOARD_STAGES.map(stageLabel)).toEqual(["New lead", "Qualified", "Proposal / quotation", "Negotiation"]);
    expect(boardStage("CONTACTED")).toBe("NEW_LEAD");
    expect(boardStage("MEETING_VISIT")).toBe("QUALIFIED");
    expect(boardStage("REQUIREMENT")).toBe("QUALIFIED");
    expect(stageLabel("REQUIREMENT")).toBe("Qualified");
    // Every open record still counts as open, whatever stage it was saved in.
    expect(OPEN_STAGES).toEqual(STAGES.slice(0, 7));
    for (const s of OPEN_STAGES) expect(BOARD_STAGES).toContain(boardStage(s));
  });

  it("the CEO chart has no Meeting bar; each stage is in one bar", () => {
    expect(CHART_GROUPS.map((g) => g.label)).toEqual(["Lead", "Qualified", "Proposal", "Negot.", "Won", "Lost"]);
    for (const s of STAGES) expect(CHART_GROUPS.filter((g) => g.stages.includes(s))).toHaveLength(1);
  });
});

describe("E-79 CRM-EXIT on the board", () => {
  it("Qualified needs the conversation, need, budget, decision-maker, timeline and the requirement, but no meeting", () => {
    expect(keys("NEW_LEAD", "QUALIFIED", none)).toEqual(["twoWay", "need", "budget", "decisionMaker", "timeline", "requirement", "potentialValue", "expectedCloseDate"]);
    expect(checkStageMove("NEW_LEAD", "QUALIFIED", qualified)).toEqual({ allowed: true, missing: [], backward: false });
  });

  it("refuses the stages that left the board, and a move inside the same column", () => {
    for (const s of ["CONTACTED", "MEETING_VISIT", "REQUIREMENT"] as const) expect(keys("NEW_LEAD", s, qualified)).toEqual(["stage"]);
    expect(keys("CONTACTED", "NEW_LEAD", qualified)).toEqual(["same"]);
    expect(keys("REQUIREMENT", "QUALIFIED", qualified)).toEqual(["same"]);
  });

  it("a record saved before the change still meets the requirement check on its way forward", () => {
    // Moved to Qualified under the old rule, without the requirement.
    expect(keys("QUALIFIED", "PROPOSAL_QUOTATION", { ...qualified, requirement: null, hasSentProposal: true })).toEqual(["requirement"]);
    expect(keys("MEETING_VISIT", "PROPOSAL_QUOTATION", { ...qualified, hasSentProposal: true })).toEqual([]);
    expect(keys("REQUIREMENT", "PROPOSAL_QUOTATION", { ...qualified, requirement: null, hasSentProposal: true })).toEqual([]);
  });

  it("moves back freely, and won and lost stay terminal", () => {
    expect(checkStageMove("REQUIREMENT", "NEW_LEAD", none)).toEqual({ allowed: true, missing: [], backward: true });
    expect(checkStageMove("NEGOTIATION", "QUALIFIED", none).backward).toBe(true);
    expect(keys("WON", "NEW_LEAD", qualified)).toEqual(["closed"]);
    // E-82: the contract is optional.
    expect(keys("NEGOTIATION", "WON", { ...qualified, hasSentProposal: true })).toEqual(["paymentTerms", "finalValue", "lines"]);
  });
});
