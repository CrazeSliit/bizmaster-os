import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_ROUTES, LIFECYCLE_STAGES, MILESTONES, MODULES, getRoute } from "@/config/modules";
import { isActivePath } from "@/components/shell/app-sidebar";

/** Routes named in BUILD_PROMPT.md Section 2. */
const SECTION_2_ROUTES = [
  "/adoption",
  "/settings/system-map",
  "/command",
  "/tasks",
  "/goals",
  "/decisions",
  "/approvals",
  "/crm",
  "/ops",
  "/finance",
  "/renewals",
  "/hr",
  "/assets",
  "/vendors",
  "/docs",
  "/settings/automations",
  "/dashboards",
  "/reviews",
  "/admin",
  "/adoption/roadmap",
  "/lifecycle/[clientId]",
];

const APP_DIR = resolve(__dirname, "../../src/app/(app)");

/** Map every page.tsx under (app) to its URL, dropping (route-groups). */
function collectPageUrls(dir: string, segments: string[] = []): string[] {
  const urls: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      const next = /^\(.*\)$/.test(entry) ? segments : [...segments, entry];
      urls.push(...collectPageUrls(full, next));
    } else if (entry === "page.tsx") {
      urls.push(`/${segments.join("/")}`);
    }
  }
  return urls;
}

describe("module registry — Section 2", () => {
  const hrefs = ALL_ROUTES.map((r) => r.href);

  it.each(SECTION_2_ROUTES)("registers %s", (href) => {
    expect(hrefs).toContain(href);
  });

  it("has unique keys and hrefs", () => {
    expect(new Set(hrefs).size).toBe(hrefs.length);
    const keys = ALL_ROUTES.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("gives every route a page, and every page a route", () => {
    expect(existsSync(APP_DIR)).toBe(true);
    const pages = collectPageUrls(APP_DIR).filter((u) => u !== "/");
    expect(pages.sort()).toEqual([...hrefs].sort());
  });

  it("gives every route requirement IDs, a known milestone and a next action (P-2)", () => {
    for (const r of ALL_ROUTES) {
      expect(r.requirements.length, r.key).toBeGreaterThan(0);
      expect(MILESTONES[r.milestone], r.key).toBeTruthy();
      expect(r.emptyState.nextAction.length, r.key).toBeGreaterThan(10);
    }
  });

  it("schedules renewals in M2 — the quick win pulled forward (C-2)", () => {
    expect(getRoute("renewals.home").route.milestone).toBe("M2");
  });

  it("uses the six blueprint accents for the six domain modules", () => {
    const byKey = Object.fromEntries(MODULES.map((m) => [m.key, m.accent]));
    expect(byKey).toMatchObject({
      command: "management",
      crm: "crm",
      finance: "finance",
      ops: "operations",
      hr: "hr",
      renewals: "renewals",
    });
  });

  it("lists the 13 operating-model stages in order (OPS-11)", () => {
    expect(LIFECYCLE_STAGES).toHaveLength(13);
    expect(LIFECYCLE_STAGES[0]).toBe("Lead");
    expect(LIFECYCLE_STAGES[12]).toBe("Renew");
  });

  it("throws on an unknown route key", () => {
    expect(() => getRoute("nope.nothing")).toThrow();
  });
});

describe("sidebar active state", () => {
  const all = ["/crm", "/crm/leads", "/finance", "/finance/invoices"];

  it("matches the exact path", () => {
    expect(isActivePath("/crm/leads", "/crm/leads", all)).toBe(true);
  });

  it("does not light up the module root when a sub-route matches", () => {
    expect(isActivePath("/crm/leads", "/crm", all)).toBe(false);
  });

  it("lights the module root for deeper record pages it owns", () => {
    expect(isActivePath("/crm/OPP-2026-0001", "/crm", all)).toBe(true);
    expect(isActivePath("/finance/invoices/INV-2026-0001", "/finance/invoices", all)).toBe(true);
  });

  it("does not match a sibling prefix", () => {
    expect(isActivePath("/crmx", "/crm", all)).toBe(false);
  });
});
