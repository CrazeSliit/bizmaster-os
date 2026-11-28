/**
 * CRM pure rules: canonical stages (C-1), stage exit criteria (CRM-EXIT),
 * weighted probabilities (7.9), duplicate detection helpers (CRM-11).
 */
import type { OpportunityStage } from "@prisma/client";

export const STAGES: OpportunityStage[] = [
  "NEW_LEAD",
  "CONTACTED",
  "QUALIFIED",
  "MEETING_VISIT",
  "REQUIREMENT",
  "PROPOSAL_QUOTATION",
  "NEGOTIATION",
  "WON",
  "LOST",
];
export const OPEN_STAGES = STAGES.slice(0, 7);

export const STAGE_LABELS: Record<OpportunityStage, string> = {
  NEW_LEAD: "New lead",
  CONTACTED: "Contacted",
  QUALIFIED: "Qualified",
  MEETING_VISIT: "Meeting / visit",
  REQUIREMENT: "Requirement",
  PROPOSAL_QUOTATION: "Proposal / quotation",
  NEGOTIATION: "Negotiation",
  WON: "Won",
  LOST: "Lost",
};

/** 7.9 default stage probabilities (configurable) for the weighted pipeline. */
export const DEFAULT_PROBABILITY: Record<OpportunityStage, number> = {
  NEW_LEAD: 5,
  CONTACTED: 10,
  QUALIFIED: 20,
  MEETING_VISIT: 30,
  REQUIREMENT: 40,
  PROPOSAL_QUOTATION: 55,
  NEGOTIATION: 75,
  WON: 100,
  LOST: 0,
};

/** C-1: the CEO chart groups Lead = New lead + Contacted; Meeting = Meeting/visit + Requirement. */
export const CHART_GROUPS: { label: string; stages: OpportunityStage[] }[] = [
  { label: "Lead", stages: ["NEW_LEAD", "CONTACTED"] },
  { label: "Qualified", stages: ["QUALIFIED"] },
  { label: "Meeting", stages: ["MEETING_VISIT", "REQUIREMENT"] },
  { label: "Proposal", stages: ["PROPOSAL_QUOTATION"] },
  { label: "Negot.", stages: ["NEGOTIATION"] },
  { label: "Won", stages: ["WON"] },
  { label: "Lost", stages: ["LOST"] },
];

export const stageIndex = (s: OpportunityStage) => STAGES.indexOf(s);

/** Facts the exit criteria need about one opportunity. */
export interface StageFacts {
  hasTwoWayActivity: boolean;
  needKnown: boolean;
  needText?: string | null;
  budgetKnown: boolean;
  budgetText?: string | null;
  decisionMakerKnown: boolean;
  decisionMakerText?: string | null;
  timelineKnown: boolean;
  timelineText?: string | null;
  hasMeeting: boolean;
  requirement?: string | null;
  potentialValue?: string | null;
  expectedCloseDate?: string | null;
  hasSentProposal: boolean;
  /** For WON (checked by the deal form). */
  contractCaptured?: boolean;
  paymentTermsCaptured?: boolean;
  finalValueCaptured?: boolean;
  linesCaptured?: boolean;
  /** For LOST. */
  lostReasonCaptured?: boolean;
}

export interface MissingItem {
  key: string;
  message: string;
}

/** What entering `stage` requires (CRM-EXIT table). */
export function entryRequirements(stage: OpportunityStage, f: StageFacts): MissingItem[] {
  const m: MissingItem[] = [];
  switch (stage) {
    case "CONTACTED":
      if (!f.hasTwoWayActivity) m.push({ key: "twoWay", message: "Log a two-way conversation (outcome other than no answer / no reply)." });
      break;
    case "QUALIFIED":
      if (!f.needKnown || !f.needText?.trim()) m.push({ key: "need", message: "Need known — describe it." });
      if (!f.budgetKnown || !f.budgetText?.trim()) m.push({ key: "budget", message: "Budget known — describe it." });
      if (!f.decisionMakerKnown || !f.decisionMakerText?.trim()) m.push({ key: "decisionMaker", message: "Decision-maker known — who is it?" });
      if (!f.timelineKnown || !f.timelineText?.trim()) m.push({ key: "timeline", message: "Timeline known — when?" });
      break;
    case "MEETING_VISIT":
      if (!f.hasMeeting) m.push({ key: "meeting", message: "Schedule or log a meeting / visit (with a date)." });
      break;
    case "REQUIREMENT":
      if (!f.requirement || f.requirement.trim().length < 30) m.push({ key: "requirement", message: "Capture the requirement (at least 30 characters)." });
      if (!f.potentialValue) m.push({ key: "potentialValue", message: "Enter the potential value." });
      if (!f.expectedCloseDate) m.push({ key: "expectedCloseDate", message: "Enter the expected close date." });
      break;
    case "PROPOSAL_QUOTATION":
      if (!f.hasSentProposal) m.push({ key: "proposal", message: "Send a proposal with version, amount and validity." });
      break;
    case "WON":
      if (!f.contractCaptured) m.push({ key: "contract", message: "Link the signed contract." });
      if (!f.paymentTermsCaptured) m.push({ key: "paymentTerms", message: "Select the payment terms." });
      if (!f.finalValueCaptured) m.push({ key: "finalValue", message: "Enter the final value." });
      if (!f.linesCaptured) m.push({ key: "lines", message: "List the products / services sold." });
      break;
    case "LOST":
      if (!f.lostReasonCaptured) m.push({ key: "lostReason", message: "Choose the lost reason and add notes." });
      break;
    default:
      break;
  }
  return m;
}

/**
 * CRM-EXIT: forward moves must satisfy the target's criteria and every
 * skipped stage's criteria (skipping is only allowed when those are already
 * met). Backward moves are allowed (and logged). WON/LOST are terminal.
 */
export function checkStageMove(from: OpportunityStage, to: OpportunityStage, f: StageFacts): { allowed: boolean; missing: MissingItem[]; backward: boolean } {
  if (from === to) return { allowed: false, missing: [{ key: "same", message: "It is already in that stage." }], backward: false };
  if (from === "WON" || from === "LOST") {
    return { allowed: false, missing: [{ key: "closed", message: "Closed opportunities can't move — reopen it as a new opportunity." }], backward: false };
  }
  if (to === "LOST") {
    const missing = entryRequirements("LOST", f);
    return { allowed: missing.length === 0, missing, backward: false };
  }
  const fi = stageIndex(from);
  const ti = stageIndex(to);
  if (ti < fi) return { allowed: true, missing: [], backward: true };
  const missing: MissingItem[] = [];
  const seen = new Set<string>();
  for (let i = fi + 1; i <= ti; i++) {
    for (const item of entryRequirements(STAGES[i], f)) {
      if (!seen.has(item.key)) {
        seen.add(item.key);
        missing.push(item);
      }
    }
  }
  return { allowed: missing.length === 0, missing, backward: false };
}

/** Outcomes that do NOT count as a two-way conversation (→ CONTACTED). */
export const ONE_WAY_OUTCOMES = ["no answer", "no reply", "voicemail", "busy", "wrong number"];

export function isTwoWay(outcome: string | null | undefined, flagged: boolean): boolean {
  if (!flagged) return false;
  const o = (outcome ?? "").trim().toLowerCase();
  return !ONE_WAY_OUTCOMES.some((x) => o === x || o.startsWith(`${x} `) || o.startsWith(`${x},`));
}

// ─── Duplicate detection (CRM-11) ───────────────────────────────────────────

const COMPANY_SUFFIXES = /\b(pvt|private|ltd|limited|llc|inc|plc|co|company|holdings|group|\(pvt\)|lanka|sl)\b/g;

export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(COMPANY_SUFFIXES, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** +94 normalisation: 077 123 4567 / 0094771234567 / 771234567 → +94771234567. Other countries: digits with +. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (trimmed.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("0094")) return `+94${digits.slice(4)}`;
  if (digits.startsWith("94") && digits.length === 11) return `+${digits}`;
  if (digits.startsWith("0") && digits.length === 10) return `+94${digits.slice(1)}`;
  if (digits.length === 9 && digits.startsWith("7")) return `+94${digits}`;
  return digits.length >= 7 ? `+${digits}` : null;
}

/** Display a Sri Lankan mobile as +94 7X XXX XXXX (Section 12). */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  const m = /^\+94(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+94 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  const e = raw?.trim().toLowerCase();
  return e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : null;
}

function bigrams(s: string): string[] {
  const t = ` ${s} `;
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/** Dice similarity on character bigrams of normalised names (0–1). */
export function nameSimilarity(a: string, b: string): number {
  const x = normalizeCompanyName(a);
  const y = normalizeCompanyName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = bigrams(x);
  const B = bigrams(y);
  const counts = new Map<string, number>();
  for (const g of A) counts.set(g, (counts.get(g) ?? 0) + 1);
  let overlap = 0;
  for (const g of B) {
    const n = counts.get(g) ?? 0;
    if (n > 0) {
      overlap++;
      counts.set(g, n - 1);
    }
  }
  return (2 * overlap) / (A.length + B.length);
}

export const SIMILAR_COMPANY_THRESHOLD = 0.85;
