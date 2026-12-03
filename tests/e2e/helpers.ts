import { expect, type Page } from "@playwright/test";
import type { RouteDef } from "../../src/config/modules";
import { totp } from "../../src/server/security/totp";
import { E2E_PASSWORD, type E2EUser } from "./fixtures";

export async function signInWithPassword(page: Page, u: E2EUser, password = E2E_PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(u.email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Full sign-in: password, then the TOTP code computed from the test secret. */
export async function signIn(page: Page, u: E2EUser) {
  if (!u.totpSecret) throw new Error(`${u.key} has no TOTP secret`);
  await signInWithPassword(page, u);
  await expect(page).toHaveURL(/\/two-factor\/verify/);
  await page.getByLabel("Code", { exact: true }).fill(totp(u.totpSecret));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("button", { name: `Account: ${u.name}` })).toBeVisible();
}

/**
 * The URL to request for a route. Detail routes get an id that does not exist, so a role that may
 * open them gets 404 (and a role that may not still gets 403 from the layout first). The KPI
 * drill-down needs a KPI every role can see (system health, area Adoption).
 */
export function sampleUrl(route: RouteDef): { url: string; missing: boolean } {
  if (route.href === "/dashboards/drill")
    return { url: "/dashboards/drill?kpi=health.overdue_tasks_7d", missing: false };
  if (route.href.includes("[")) return { url: route.href.replace(/\[[^\]]+\]/g, "e2e-missing"), missing: true };
  return { url: route.href, missing: false };
}
