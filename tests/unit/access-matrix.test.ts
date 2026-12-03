/**
 * Access matrix table test (Section 11.1, M1 acceptance): every role × every
 * module route → expected open / closed, generated from the blueprint table.
 */
import { describe, expect, it } from "vitest";
import { ALL_ROUTES, MODULES, getRoute } from "@/config/modules";
import {
  ADDED_AREAS,
  BLUEPRINT_AREAS,
  DEFAULT_MATRIX,
  ROLE_KEYS,
  atLeast,
  isArea,
  isRoleKey,
  mergeLevels,
  type AccessLevel,
  type RoleKey,
} from "@/server/policies/matrix";
import { canOpenRoute, openableHrefs, routeArea, routeForPath } from "@/server/policies/routes";

/** Section 11.1 verbatim: Mgmt, CRM, Finance, HR/Payroll, Projects, Docs. */
const BLUEPRINT: Record<RoleKey, string> = {
  owner: "F F F F F F",
  admin_ops: "L L L – F F",
  sales: "– F – – L L",
  finance: "L L F L – L",
  hr: "– – – F – L",
  project_team: "– – – – L L",
};
const SYMBOL: Record<string, AccessLevel> = { F: "full", L: "limited", "–": "none" };

describe("11.1 access matrix — blueprint table", () => {
  it.each(ROLE_KEYS)("%s row matches the blueprint exactly", (role) => {
    const expected = BLUEPRINT[role].split(" ").map((s) => SYMBOL[s]);
    expect(BLUEPRINT_AREAS.map((a) => DEFAULT_MATRIX[role][a])).toEqual(expected);
  });

  it("gives the Owner Full on every area, including the ADDED ones (E-15)", () => {
    for (const a of [...BLUEPRINT_AREAS, ...ADDED_AREAS]) expect(DEFAULT_MATRIX.owner[a]).toBe("full");
  });

  it("C-4: Finance has no Projects access; C-5: Sales has no Finance access", () => {
    expect(DEFAULT_MATRIX.finance.projects).toBe("none");
    expect(DEFAULT_MATRIX.sales.finance).toBe("none");
  });

  it("keeps HR closed to everyone except Owner, HR and Finance (payroll amounts) — SEC-S4", () => {
    const withHr = ROLE_KEYS.filter((r) => DEFAULT_MATRIX[r].hr !== "none").sort();
    expect(withHr).toEqual(["finance", "hr", "owner"]);
  });
});

/**
 * Expected route outcome per role, derived from the matrix + self-service rules (11.2).
 * Some screens need Full: limited CRM reads companies, contacts and won deals only (no leads,
 * proposals); limited Finance sees recurring costs and renewals only (DSH-S2).
 */
function expectedOpen(role: RoleKey, routeKey: string): boolean {
  const { route } = getRoute(routeKey);
  if (route.access?.ownerOnly) return role === "owner";
  if (route.access?.everyone) return true;
  const area = routeArea(route);
  if (!area) return false;
  return route.access?.min === "full" ? DEFAULT_MATRIX[role][area] === "full" : DEFAULT_MATRIX[role][area] !== "none";
}

const FULL_ONLY = [
  "crm.leads",
  "crm.proposals",
  "crm.proposal",
  "finance.invoices",
  "finance.invoice",
  "finance.payments",
  "finance.cashflow",
  "finance.close",
];

const subject = (role: RoleKey) => ({ access: DEFAULT_MATRIX[role], isOwner: role === "owner" });

describe("11.1 access matrix — every role × every module route", () => {
  const cases = ROLE_KEYS.flatMap((role) => ALL_ROUTES.map((r) => [role, r.key] as const));
  it.each(cases)("%s → %s", (role, key) => {
    expect(canOpenRoute(subject(role), getRoute(key).route)).toBe(expectedOpen(role, key));
  });

  it("Sales cannot open any HR, Finance or Admin screen", () => {
    const hrefs = openableHrefs(subject("sales"));
    expect(hrefs).not.toContain("/hr/employees");
    expect(hrefs).not.toContain("/finance/invoices");
    expect(hrefs).not.toContain("/admin/users");
    expect(hrefs).toContain("/crm/leads");
  });

  it("everyone keeps self-service: own tasks, approvals, leave, payslips, assets (11.2)", () => {
    for (const role of ROLE_KEYS) {
      const hrefs = openableHrefs(subject(role));
      for (const h of ["/tasks", "/approvals", "/hr/leave", "/hr/payroll", "/assets", "/account", "/notifications"]) {
        expect(hrefs, `${role} ${h}`).toContain(h);
      }
    }
  });

  it("limited CRM / Finance users are kept out of the full-only screens", () => {
    for (const key of FULL_ONLY) {
      expect(getRoute(key).route.access?.min, key).toBe("full");
      expect(canOpenRoute(subject("admin_ops"), getRoute(key).route), key).toBe(false);
    }
    expect(canOpenRoute(subject("finance"), getRoute("finance.invoices").route)).toBe(true);
    expect(canOpenRoute(subject("admin_ops"), getRoute("finance.recurring").route)).toBe(true);
    expect(canOpenRoute(subject("finance"), getRoute("crm.companies").route)).toBe(true);
  });

  it("every module has an area, so nothing is open by accident (deny by default)", () => {
    for (const m of MODULES) for (const r of m.routes) expect(routeArea(r), r.key).not.toBeNull();
  });

  it("honours owner-only and full-minimum overrides", () => {
    const route = { ...getRoute("admin.roles").route, access: { ownerOnly: true } };
    expect(canOpenRoute(subject("owner"), route)).toBe(true);
    expect(canOpenRoute(subject("admin_ops"), route)).toBe(false);
    const full = { ...getRoute("crm.leads").route, access: { min: "full" as const } };
    expect(canOpenRoute(subject("admin_ops"), full)).toBe(false);
    expect(canOpenRoute(subject("sales"), full)).toBe(true);
    const orphan = { ...getRoute("crm.leads").route, key: "orphan.route", access: undefined };
    expect(canOpenRoute(subject("owner"), orphan)).toBe(false);
  });
});

describe("route lookup", () => {
  it("maps concrete paths, including dynamic and nested ones", () => {
    expect(routeForPath("/crm/leads")?.key).toBe("crm.leads");
    expect(routeForPath("/crm/leads/")?.key).toBe("crm.leads");
    expect(routeForPath("/finance/invoices/cm1abc")?.key).toBe("finance.invoice");
    expect(routeForPath("/finance/invoices")?.key).toBe("finance.invoices");
    expect(routeForPath("/ops/projects/abc/extra")?.key).toBe("ops.project");
    expect(routeForPath("/lifecycle/abc123")?.key).toBe("lifecycle.client");
    expect(routeForPath("/nowhere")).toBeNull();
  });
});

describe("matrix helpers", () => {
  it("merges several roles to the highest level", () => {
    expect(mergeLevels(["none", "limited"])).toBe("limited");
    expect(mergeLevels(["limited", "full", "none"])).toBe("full");
    expect(mergeLevels([])).toBe("none");
    expect(atLeast("limited", "full")).toBe(false);
  });

  it("guards area and role keys", () => {
    expect(isArea("crm")).toBe(true);
    expect(isArea("payroll")).toBe(false);
    expect(isRoleKey("owner")).toBe(true);
    expect(isRoleKey("superuser")).toBe(false);
  });
});
