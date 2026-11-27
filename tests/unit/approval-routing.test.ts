import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import {
  OWNER_ONLY_TYPES,
  STEP_UP_TYPES,
  conditionsMatch,
  matchRule,
  ruleConditionsSchema,
  type RoutableRule,
} from "@/server/services/approval-routing";
import { APPROVAL_RULES } from "../../prisma/seed-data";

const rules: RoutableRule[] = APPROVAL_RULES.map((r) => ({
  id: r.id,
  type: r.type,
  priority: r.priority,
  active: true,
  conditions: r.conditions,
  approverRoleKey: r.approverRoleKey,
  approverUserId: null,
}));

const route = (facts: Parameters<typeof matchRule>[1]) => matchRule(rules, facts)?.approverRoleKey;

describe("5.6 approval routing — seeded rules (D-01, threshold LKR 50,000)", () => {
  it("small recurring cost within budget → Finance", () => {
    expect(route({ type: "expense_recurring", baseAmount: dec("12000"), withinBudget: true })).toBe("finance");
  });

  it("recurring cost over budget → Owner", () => {
    expect(route({ type: "expense_recurring", baseAmount: dec("12000"), withinBudget: false })).toBe("owner");
  });

  it("one-off below the threshold → Finance; at or above → Owner", () => {
    expect(route({ type: "expense_one_off", baseAmount: dec("49999.99") })).toBe("finance");
    expect(route({ type: "expense_one_off", baseAmount: dec("50000") })).toBe("owner");
  });

  it("one-off with a new vendor → Owner, whatever the amount", () => {
    expect(route({ type: "expense_one_off", baseAmount: dec("100"), newVendor: true })).toBe("owner");
  });

  it("salary, contracts and discount exceptions → Owner", () => {
    for (const type of ["salary_change", "contract", "pricing_discount_exception"] as const) {
      expect(route({ type, baseAmount: null })).toBe("owner");
    }
  });

  it("payments split at the threshold; refunds → Owner", () => {
    expect(route({ type: "payment", baseAmount: dec("1000") })).toBe("finance");
    expect(route({ type: "payment", baseAmount: dec("75000") })).toBe("owner");
    expect(route({ type: "refund", baseAmount: dec("10") })).toBe("owner");
  });

  it("has a rule for every type", () => {
    const types = new Set(APPROVAL_RULES.map((r) => r.type));
    expect(types.size).toBe(10);
  });
});

describe("5.6 rule matching mechanics", () => {
  const base: RoutableRule = {
    id: "r",
    type: "payment",
    priority: 1,
    active: true,
    conditions: {},
    approverRoleKey: "finance",
    approverUserId: null,
  };

  it("ignores inactive rules and other types; lowest priority wins", () => {
    const list = [
      { ...base, id: "b", priority: 5, approverRoleKey: "owner" },
      { ...base, id: "a", priority: 1, active: false },
      { ...base, id: "c", type: "refund" as const, priority: 0 },
    ];
    expect(matchRule(list, { type: "payment", baseAmount: null })?.id).toBe("b");
    expect(matchRule([], { type: "payment", baseAmount: null })).toBeNull();
  });

  it("amount conditions need an amount", () => {
    expect(conditionsMatch({ minAmount: "10" }, { type: "payment", baseAmount: null })).toBe(false);
    expect(conditionsMatch({ maxAmount: "10" }, { type: "payment", baseAmount: null })).toBe(false);
  });

  it("matches category keys", () => {
    const c = { categoryKeys: ["software"] };
    expect(conditionsMatch(c, { type: "payment", baseAmount: null, categoryKey: "software" })).toBe(true);
    expect(conditionsMatch(c, { type: "payment", baseAmount: null, categoryKey: "rent" })).toBe(false);
    expect(conditionsMatch(c, { type: "payment", baseAmount: null })).toBe(false);
  });

  it("fails closed on invalid stored conditions", () => {
    expect(conditionsMatch({ minAmount: "lots" }, { type: "payment", baseAmount: dec("1") })).toBe(false);
    expect(conditionsMatch({ unknown: true }, { type: "payment", baseAmount: dec("1") })).toBe(false);
  });

  it("validates min < max", () => {
    expect(ruleConditionsSchema.safeParse({ minAmount: "100", maxAmount: "50" }).success).toBe(false);
  });

  it("P-4 / 5.6: salary, contract and discount types are owner-only and need step-up", () => {
    for (const t of OWNER_ONLY_TYPES) expect(STEP_UP_TYPES.has(t)).toBe(true);
    expect(STEP_UP_TYPES.has("tool_request")).toBe(false);
  });
});
