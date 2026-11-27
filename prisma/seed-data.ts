/**
 * Reference data for the seed (BUILD_PROMPT Section 13) — M1 entities only.
 * Later milestones append their reference data (lost reasons, leave types …)
 * alongside the models they need.
 */
import type { ApprovalType, HolidayKind } from "@prisma/client";
import type { RuleConditions } from "../src/server/services/approval-routing";

/** 5.3 business units. */
export const BUSINESS_UNITS = [
  { key: "tech_hub", name: "BIZ Tech Hub" },
  { key: "creative_forge", name: "BIZ Creative Forge" },
  { key: "strategic_growth", name: "BIZ Strategic Growth Center" },
  { key: "advisor", name: "BIZ Advisor" },
  { key: "investor_venture", name: "BIZ Investor & Venture Hub" },
  { key: "academy_forum", name: "BIZ Academy & Forum" },
  { key: "bizny", name: "BIZny (AI agents)" },
];

export interface SeedRule {
  id: string;
  name: string;
  type: ApprovalType;
  priority: number;
  approverRoleKey: string;
  conditions: RuleConditions;
}

/** D-01: one-off / new-vendor threshold, LKR. Owner to confirm (DECISIONS.md). */
export const OWNER_THRESHOLD_LKR = "50000";

/** 5.6 approval rules from blueprint p.10 / p.14. Lower priority number = checked first. */
export const APPROVAL_RULES: SeedRule[] = [
  {
    id: "seed-rule-recurring-in-budget",
    name: "Recurring cost within budget → Finance",
    type: "expense_recurring",
    priority: 10,
    approverRoleKey: "finance",
    conditions: { withinBudget: true, newVendor: false },
  },
  {
    id: "seed-rule-recurring-other",
    name: "Recurring cost over budget or new vendor → Owner",
    type: "expense_recurring",
    priority: 20,
    approverRoleKey: "owner",
    conditions: {},
  },
  {
    id: "seed-rule-one-off-new-vendor",
    name: "One-off with a new vendor → Owner",
    type: "expense_one_off",
    priority: 5,
    approverRoleKey: "owner",
    conditions: { newVendor: true },
  },
  {
    id: "seed-rule-one-off-small",
    name: `One-off below LKR ${Number(OWNER_THRESHOLD_LKR).toLocaleString("en-US")} → Finance`,
    type: "expense_one_off",
    priority: 10,
    approverRoleKey: "finance",
    conditions: { maxAmount: OWNER_THRESHOLD_LKR },
  },
  {
    id: "seed-rule-one-off-large",
    name: `One-off LKR ${Number(OWNER_THRESHOLD_LKR).toLocaleString("en-US")} or more → Owner`,
    type: "expense_one_off",
    priority: 20,
    approverRoleKey: "owner",
    conditions: { minAmount: OWNER_THRESHOLD_LKR },
  },
  {
    id: "seed-rule-new-vendor",
    name: "New vendor → Owner",
    type: "new_vendor",
    priority: 10,
    approverRoleKey: "owner",
    conditions: {},
  },
  {
    id: "seed-rule-salary",
    name: "Salary change → Owner only",
    type: "salary_change",
    priority: 10,
    approverRoleKey: "owner",
    conditions: {},
  },
  {
    id: "seed-rule-contract",
    name: "Contract → Owner only",
    type: "contract",
    priority: 10,
    approverRoleKey: "owner",
    conditions: {},
  },
  {
    id: "seed-rule-discount",
    name: "Pricing / discount exception → Owner",
    type: "pricing_discount_exception",
    priority: 10,
    approverRoleKey: "owner",
    conditions: {},
  },
  {
    id: "seed-rule-payment-small",
    name: `Payment below LKR ${Number(OWNER_THRESHOLD_LKR).toLocaleString("en-US")} → Finance`,
    type: "payment",
    priority: 10,
    approverRoleKey: "finance",
    conditions: { maxAmount: OWNER_THRESHOLD_LKR },
  },
  {
    id: "seed-rule-payment-large",
    name: `Payment LKR ${Number(OWNER_THRESHOLD_LKR).toLocaleString("en-US")} or more → Owner`,
    type: "payment",
    priority: 20,
    approverRoleKey: "owner",
    conditions: { minAmount: OWNER_THRESHOLD_LKR },
  },
  {
    id: "seed-rule-refund",
    name: "Refund → Owner",
    type: "refund",
    priority: 10,
    approverRoleKey: "owner",
    conditions: {},
  },
  {
    id: "seed-rule-payroll",
    name: "Payroll run → Owner",
    type: "payroll_run",
    priority: 10,
    approverRoleKey: "owner",
    conditions: {},
  },
  {
    id: "seed-rule-tool",
    name: "New tool request → Owner (ADP-06)",
    type: "tool_request",
    priority: 10,
    approverRoleKey: "owner",
    conditions: {},
  },
];

/**
 * Sri Lankan holidays 2026 — PLACEHOLDER list (Section 13: "flagged verify").
 * Every row is seeded with verified = false; replace it with the gazetted list
 * via Settings → Holidays → Import CSV.
 */
export const HOLIDAYS_2026: { date: string; name: string; kind: HolidayKind }[] = [
  { date: "2026-01-03", name: "Duruthu Full Moon Poya Day", kind: "poya" },
  { date: "2026-01-15", name: "Tamil Thai Pongal Day", kind: "public" },
  { date: "2026-02-01", name: "Navam Full Moon Poya Day", kind: "poya" },
  { date: "2026-02-04", name: "National Day", kind: "public" },
  { date: "2026-02-15", name: "Mahasivarathri Day", kind: "public" },
  { date: "2026-03-02", name: "Medin Full Moon Poya Day", kind: "poya" },
  { date: "2026-03-21", name: "Id-Ul-Fitr (Ramazan Festival Day)", kind: "public" },
  { date: "2026-04-01", name: "Bak Full Moon Poya Day", kind: "poya" },
  { date: "2026-04-03", name: "Good Friday", kind: "public" },
  { date: "2026-04-13", name: "Day prior to Sinhala and Tamil New Year Day", kind: "public" },
  { date: "2026-04-14", name: "Sinhala and Tamil New Year Day", kind: "public" },
  { date: "2026-05-01", name: "May Day", kind: "mercantile" },
  { date: "2026-05-01", name: "Vesak Full Moon Poya Day", kind: "poya" },
  { date: "2026-05-02", name: "Day following Vesak Full Moon Poya Day", kind: "public" },
  { date: "2026-05-27", name: "Id-Ul-Alha (Hajj Festival Day)", kind: "public" },
  { date: "2026-06-29", name: "Poson Full Moon Poya Day", kind: "poya" },
  { date: "2026-07-29", name: "Esala Full Moon Poya Day", kind: "poya" },
  { date: "2026-08-26", name: "Milad-Un-Nabi (Holy Prophet's Birthday)", kind: "public" },
  { date: "2026-08-27", name: "Nikini Full Moon Poya Day", kind: "poya" },
  { date: "2026-09-26", name: "Binara Full Moon Poya Day", kind: "poya" },
  { date: "2026-10-25", name: "Vap Full Moon Poya Day", kind: "poya" },
  { date: "2026-11-08", name: "Deepavali Festival Day", kind: "public" },
  { date: "2026-11-24", name: "Il Full Moon Poya Day", kind: "poya" },
  { date: "2026-12-23", name: "Unduvap Full Moon Poya Day", kind: "poya" },
  { date: "2026-12-25", name: "Christmas Day", kind: "public" },
];

/** Demo team (Section 13) — demo environment only, never production. */
export const DEMO_USERS: { email: string; name: string; roleKeys: string[] }[] = [
  { email: "owner@demo.bizmaster.local", name: "Demo Owner", roleKeys: ["owner"] },
  { email: "admin@demo.bizmaster.local", name: "Demo Admin", roleKeys: ["admin_ops"] },
  { email: "sales1@demo.bizmaster.local", name: "Demo Sales One", roleKeys: ["sales"] },
  { email: "sales2@demo.bizmaster.local", name: "Demo Sales Two", roleKeys: ["sales"] },
  { email: "finance@demo.bizmaster.local", name: "Demo Finance", roleKeys: ["finance"] },
  { email: "hr@demo.bizmaster.local", name: "Demo HR", roleKeys: ["hr"] },
  { email: "pm1@demo.bizmaster.local", name: "Demo Project One", roleKeys: ["project_team"] },
  { email: "pm2@demo.bizmaster.local", name: "Demo Project Two", roleKeys: ["project_team"] },
  { email: "pm3@demo.bizmaster.local", name: "Demo Project Three", roleKeys: ["project_team"] },
];
