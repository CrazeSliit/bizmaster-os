/**
 * E2E identities — TEST-ONLY credentials for the throwaway E2E database
 * (scripts/e2e-server.ts). Never used outside tests (rule 17.7).
 */
import type { RoleKey } from "../../src/server/policies/matrix";

export const E2E_PASSWORD = "e2e test passphrase only";

export interface E2EUser {
  key: string;
  email: string;
  name: string;
  roleKeys: RoleKey[];
  /** Base32 TOTP secret; null = has not set up 2FA (SEC-S1). */
  totpSecret: string | null;
}

/** Fixed 160-bit base32 secrets so the browser tests can compute codes. */
export const E2E_USERS: E2EUser[] = [
  {
    key: "owner",
    email: "e2e.owner@bizmastersolutions.lk",
    name: "E2E Owner",
    roleKeys: ["owner"],
    totpSecret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
  },
  {
    key: "admin_ops",
    email: "e2e.admin@bizmastersolutions.lk",
    name: "E2E Admin",
    roleKeys: ["admin_ops"],
    totpSecret: "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU",
  },
  {
    key: "sales",
    email: "e2e.sales@bizmastersolutions.lk",
    name: "E2E Sales",
    roleKeys: ["sales"],
    totpSecret: "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK",
  },
  {
    key: "finance",
    email: "e2e.finance@bizmastersolutions.lk",
    name: "E2E Finance",
    roleKeys: ["finance"],
    totpSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
  },
  {
    key: "hr",
    email: "e2e.hr@bizmastersolutions.lk",
    name: "E2E HR",
    roleKeys: ["hr"],
    totpSecret: "ONSWG4TFOQYTEMZUONSWG4TFOQYTEMZU",
  },
  {
    key: "project_team",
    email: "e2e.pm@bizmastersolutions.lk",
    name: "E2E Project",
    roleKeys: ["project_team"],
    totpSecret: "NB2HI4DTHIXS6NB2HI4DTHIXS6NB2HI4D",
  },
  // Second admin so the owner can be demoted in tests without tripping SEC-S2; and the SEC-S1 user.
  {
    key: "admin2",
    email: "e2e.admin2@bizmastersolutions.lk",
    name: "E2E Admin Two",
    roleKeys: ["admin_ops"],
    totpSecret: "OJSXQ5DUN5ZGKZDPOJSXQ5DUN5ZGKZDP",
  },
  {
    key: "no2fa_desktop",
    email: "e2e.new.desktop@bizmastersolutions.lk",
    name: "E2E New Desktop",
    roleKeys: ["sales"],
    totpSecret: null,
  },
  {
    key: "no2fa_mobile",
    email: "e2e.new.mobile@bizmastersolutions.lk",
    name: "E2E New Mobile",
    roleKeys: ["sales"],
    totpSecret: null,
  },
  {
    key: "verify_desktop",
    email: "e2e.verify.desktop@bizmastersolutions.lk",
    name: "E2E Verify Desktop",
    roleKeys: ["sales"],
    totpSecret: "MZXW6YTBOIFAUCQKMZXW6YTBOIFAUCQK",
  },
  {
    key: "verify_mobile",
    email: "e2e.verify.mobile@bizmastersolutions.lk",
    name: "E2E Verify Mobile",
    roleKeys: ["sales"],
    totpSecret: "IFBEGRCFIZDUQSKKIFBEGRCFIZDUQSKK",
  },
];

export const ROLE_USERS = E2E_USERS.filter((u) =>
  ["owner", "admin_ops", "sales", "finance", "hr", "project_team"].includes(u.key),
) as (E2EUser & { key: RoleKey })[];

export const storageStatePath = (key: string) => `test-results/.auth/${key}.json`;

export function user(key: string): E2EUser {
  const u = E2E_USERS.find((x) => x.key === key);
  if (!u) throw new Error(`unknown e2e user ${key}`);
  return u;
}
