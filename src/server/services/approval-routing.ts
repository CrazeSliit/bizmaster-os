/**
 * Approval routing rules (5.6) — pure. The service resolves the matched rule
 * to a concrete approver (delegation, no self-approval, owner fallback).
 */
import type { ApprovalType } from "@prisma/client";
import { z } from "zod";
import { dec, type Decimal } from "@/lib/money";

export const APPROVAL_TYPES = [
  "expense_recurring",
  "expense_one_off",
  "new_vendor",
  "salary_change",
  "contract",
  "pricing_discount_exception",
  "payment",
  "refund",
  "payroll_run",
  "tool_request",
  "invoice_void",
  "write_off",
  "asset_write_off",
] as const satisfies readonly ApprovalType[];

export const APPROVAL_TYPE_LABELS: Record<ApprovalType, string> = {
  expense_recurring: "Recurring expense",
  expense_one_off: "One-off expense",
  new_vendor: "New vendor",
  salary_change: "Salary change",
  contract: "Contract",
  pricing_discount_exception: "Pricing / discount exception",
  payment: "Payment",
  refund: "Refund",
  payroll_run: "Payroll run",
  tool_request: "New tool request",
  invoice_void: "Void an invoice",
  write_off: "Write off a bad debt",
  asset_write_off: "Write off a lost or damaged asset",
};

/** 5.6: "Salary changes and contracts → Owner only"; discount exceptions → Owner (p.14). Not configurable. */
export const OWNER_ONLY_TYPES: ReadonlySet<ApprovalType> = new Set([
  "salary_change",
  "contract",
  "pricing_discount_exception",
  // FIN-06: refunds and write-offs → Owner; voiding an issued invoice likewise.
  "invoice_void",
  "write_off",
  "asset_write_off",
]);

/** 5.6: approving money / salary / contract types needs a 2FA step-up. */
export const STEP_UP_TYPES: ReadonlySet<ApprovalType> = new Set([
  "expense_recurring",
  "expense_one_off",
  "new_vendor",
  "salary_change",
  "contract",
  "pricing_discount_exception",
  "payment",
  "refund",
  "payroll_run",
  "invoice_void",
  "write_off",
  // AST-02: writing off a lost or damaged asset is a money decision.
  "asset_write_off",
]);

const decimalString = z.string().regex(/^\d+(\.\d{1,2})?$/, "Use a plain amount, e.g. 50000 or 50000.00");

export const ruleConditionsSchema = z
  .object({
    /** Inclusive, in LKR. */
    minAmount: decimalString.optional(),
    /** Exclusive, in LKR. */
    maxAmount: decimalString.optional(),
    newVendor: z.boolean().optional(),
    withinBudget: z.boolean().optional(),
    categoryKeys: z.array(z.string().min(1)).optional(),
  })
  .strict()
  .refine((c) => !c.minAmount || !c.maxAmount || dec(c.maxAmount).gt(dec(c.minAmount)), {
    message: "Maximum must be greater than minimum",
    path: ["maxAmount"],
  });

export type RuleConditions = z.infer<typeof ruleConditionsSchema>;

export interface RoutableRule {
  id: string;
  type: ApprovalType;
  priority: number;
  active: boolean;
  conditions: unknown;
  approverRoleKey: string | null;
  approverUserId: string | null;
}

export interface RoutingFacts {
  type: ApprovalType;
  /** Amount in LKR (base currency), if the request has one. */
  baseAmount: Decimal | null;
  newVendor?: boolean;
  withinBudget?: boolean;
  categoryKey?: string;
}

export function conditionsMatch(raw: unknown, facts: RoutingFacts): boolean {
  const parsed = ruleConditionsSchema.safeParse(raw ?? {});
  // A rule whose conditions no longer validate never matches (fail closed → owner fallback).
  if (!parsed.success) return false;
  const c = parsed.data;
  if (c.minAmount !== undefined) {
    if (!facts.baseAmount || facts.baseAmount.lt(dec(c.minAmount))) return false;
  }
  if (c.maxAmount !== undefined) {
    if (!facts.baseAmount || facts.baseAmount.gte(dec(c.maxAmount))) return false;
  }
  if (c.newVendor !== undefined && (facts.newVendor ?? false) !== c.newVendor) return false;
  if (c.withinBudget !== undefined && (facts.withinBudget ?? false) !== c.withinBudget) return false;
  if (c.categoryKeys?.length && (!facts.categoryKey || !c.categoryKeys.includes(facts.categoryKey))) return false;
  return true;
}

/** First active rule of the request's type whose conditions match, lowest priority number first. */
export function matchRule<R extends RoutableRule>(rules: R[], facts: RoutingFacts): R | null {
  return (
    rules
      .filter((r) => r.active && r.type === facts.type)
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
      .find((r) => conditionsMatch(r.conditions, facts)) ?? null
  );
}
