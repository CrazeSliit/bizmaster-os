/**
 * Access matrix (BUILD_PROMPT 11.1) — the seed and the reference the
 * table-driven access test checks against. Runtime decisions read the
 * Permission table (editable by the Owner), never this constant directly.
 *
 * The six BLUEPRINT areas are exactly the blueprint table. ADDED areas cover
 * modules the blueprint does not place in a column (DECISIONS.md E-15).
 */

export type AccessLevel = "full" | "limited" | "none";

export const BLUEPRINT_AREAS = ["mgmt", "crm", "finance", "hr", "projects", "docs"] as const;
export const ADDED_AREAS = ["renewals", "assets", "vendors", "insight", "adoption", "admin"] as const;
export const AREAS = [...BLUEPRINT_AREAS, ...ADDED_AREAS] as const;

export type Area = (typeof AREAS)[number];

export const AREA_LABELS: Record<Area, string> = {
  mgmt: "Mgmt",
  crm: "CRM",
  finance: "Finance",
  hr: "HR / Payroll",
  projects: "Projects",
  docs: "Docs",
  renewals: "Renewals",
  assets: "Assets",
  vendors: "Vendors",
  insight: "Dashboards",
  adoption: "Adoption",
  admin: "Admin & settings",
};

export const ROLE_KEYS = ["owner", "admin_ops", "sales", "finance", "hr", "project_team"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export interface RoleDef {
  key: RoleKey;
  name: string;
  description: string;
  isAdmin: boolean;
}

export const ROLES: RoleDef[] = [
  { key: "owner", name: "Owner / CEO", description: "Full access to every module.", isAdmin: true },
  {
    key: "admin_ops",
    name: "Admin / Operations",
    description: "Runs operations, documents, renewals, assets and vendors; limited Mgmt, CRM and Finance.",
    isAdmin: true,
  },
  { key: "sales", name: "Sales", description: "CRM, projects and documents of their own accounts.", isAdmin: false },
  {
    key: "finance",
    name: "Finance",
    description: "Full Finance; payroll amounts; read-only CRM for billing.",
    isAdmin: false,
  },
  { key: "hr", name: "HR", description: "Full HR / Payroll; HR and SOP documents.", isAdmin: false },
  {
    key: "project_team",
    name: "Project team",
    description: "Projects they are members of and those projects' documents.",
    isAdmin: false,
  },
];

const F = "full" as const;
const L = "limited" as const;
const N = "none" as const;

/** 11.1 exactly, plus the ADDED areas (E-15). */
export const DEFAULT_MATRIX: Record<RoleKey, Record<Area, AccessLevel>> = {
  //            Mgmt  CRM  Finance HR  Projects Docs | Renewals Assets Vendors Insight Adoption Admin
  owner: {
    mgmt: F,
    crm: F,
    finance: F,
    hr: F,
    projects: F,
    docs: F,
    renewals: F,
    assets: F,
    vendors: F,
    insight: F,
    adoption: F,
    admin: F,
  },
  admin_ops: {
    mgmt: L,
    crm: L,
    finance: L,
    hr: N,
    projects: F,
    docs: F,
    renewals: F,
    assets: F,
    vendors: F,
    insight: L,
    adoption: F,
    admin: L,
  },
  sales: {
    mgmt: N,
    crm: F,
    finance: N,
    hr: N,
    projects: L,
    docs: L,
    renewals: N,
    assets: N,
    vendors: N,
    insight: L,
    adoption: L,
    admin: N,
  },
  finance: {
    mgmt: L,
    crm: L,
    finance: F,
    hr: L,
    projects: N,
    docs: L,
    renewals: L,
    assets: L,
    vendors: F,
    insight: L,
    adoption: L,
    admin: N,
  },
  hr: {
    mgmt: N,
    crm: N,
    finance: N,
    hr: F,
    projects: N,
    docs: L,
    renewals: N,
    assets: N,
    vendors: N,
    insight: L,
    adoption: L,
    admin: N,
  },
  project_team: {
    mgmt: N,
    crm: N,
    finance: N,
    hr: N,
    projects: L,
    docs: L,
    renewals: N,
    assets: N,
    vendors: N,
    insight: L,
    adoption: L,
    admin: N,
  },
};

const RANK: Record<AccessLevel, number> = { none: 0, limited: 1, full: 2 };

export function atLeast(level: AccessLevel, min: AccessLevel): boolean {
  return RANK[level] >= RANK[min];
}

/** A user with several roles gets the highest level per area. */
export function mergeLevels(levels: AccessLevel[]): AccessLevel {
  return levels.reduce<AccessLevel>((best, l) => (RANK[l] > RANK[best] ? l : best), "none");
}

export function isArea(value: string): value is Area {
  return (AREAS as readonly string[]).includes(value);
}

export function isRoleKey(value: string): value is RoleKey {
  return (ROLE_KEYS as readonly string[]).includes(value);
}
