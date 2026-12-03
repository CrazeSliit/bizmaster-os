/**
 * AUT-E6 / P-4: the automation action whitelist is code-level. No rule may pay,
 * approve, change a salary, accept a contract, grant a discount exception or refund.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_ACTIONS,
  FORBIDDEN_PATTERNS,
  ForbiddenAutomationActionError,
  assertWhitelisted,
} from "@/server/automation/actions";
import { RULES } from "@/server/automation/registry";
import { AUTOMATION_RULES } from "../../prisma/seed-modules";
import { JOBS } from "@/jobs/schedule";

/** Calls only: function definitions and imports are stripped before scanning. */
function calls(source: string): string {
  return source
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/(export\s+)?(async\s+)?function\s+\w+\s*\(/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

describe("AUT-E6 automation whitelist", () => {
  it("ships exactly the 17 system rules AUT-1..AUT-17 (AUT-17: E-81 commission), matching the seed", () => {
    expect(RULES.map((r) => r.key)).toEqual(Array.from({ length: 17 }, (_, i) => `AUT-${i + 1}`));
    expect(AUTOMATION_RULES.map((r) => r.key)).toEqual(RULES.map((r) => r.key));
  });

  it("every rule uses whitelisted actions only", () => {
    for (const r of RULES) for (const a of r.actions) expect(ALLOWED_ACTIONS, `${r.key} ${a}`).toContain(a);
  });

  it("refuses any rule that declares a human-only action", () => {
    for (const a of [
      "record_payment",
      "approve",
      "change_salary",
      "accept_contract",
      "apply_discount_exception",
      "issue_refund",
    ]) {
      expect(() => assertWhitelisted("AUT-X", [a])).toThrow(ForbiddenAutomationActionError);
    }
  });

  it("no rule's implementation calls recordPayment, approve*, changeSalary, acceptContract, applyDiscountException or issueRefund", () => {
    for (const r of RULES) {
      for (const file of r.implementation) {
        const path = resolve(process.cwd(), file);
        expect(existsSync(path), `${r.key}: ${file}`).toBe(true);
        const body = calls(readFileSync(path, "utf8"));
        for (const pattern of FORBIDDEN_PATTERNS)
          expect(pattern.test(body), `${r.key} ${file} matches ${pattern}`).toBe(false);
      }
    }
  });

  it("every job a rule switches exists in the worker schedule, and each job belongs to at most one rule", () => {
    const names = new Set(JOBS.map((j) => j.name));
    const seen = new Map<string, string>();
    for (const r of RULES) {
      for (const j of r.jobs) {
        expect(names.has(j), `${r.key} → ${j}`).toBe(true);
        expect(seen.get(j), `${j} claimed twice`).toBeUndefined();
        seen.set(j, r.key);
      }
    }
  });
});
