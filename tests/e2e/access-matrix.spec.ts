/**
 * Section 14 / 11.1: each role hitting each module route → expected 200/403,
 * table-driven from the access matrix. Desktop project only (same server checks).
 */
import { expect, test } from "@playwright/test";
import { ALL_ROUTES } from "../../src/config/modules";
import { DEFAULT_MATRIX } from "../../src/server/policies/matrix";
import { canOpenRoute } from "../../src/server/policies/routes";
import { ROLE_USERS, storageStatePath } from "./fixtures";
import { sampleUrl } from "./helpers";

for (const u of ROLE_USERS) {
  test.describe(`11.1 access matrix — ${u.key}`, () => {
    test.use({ storageState: storageStatePath(u.key) });

    test(`${u.key}: every route answers 200/404 or 403 exactly as the matrix says`, async ({ page }) => {
      // One request per route; only the HTTP status matters here.
      test.setTimeout(480_000);
      const subject = { access: DEFAULT_MATRIX[u.key], isOwner: u.key === "owner" };
      const failures: string[] = [];
      for (const route of ALL_ROUTES) {
        const { url, missing } = sampleUrl(route);
        // Detail routes are requested with an unknown id: not-found (200 or 404, E-48) when the role may open them.
        const allowed = canOpenRoute(subject, route) ? (missing ? [200, 404] : [200]) : [403];
        const res = await page.goto(url, { waitUntil: "commit" });
        const got = res?.status() ?? 0;
        if (!allowed.includes(got)) failures.push(`${url}: expected ${allowed.join(" or ")}, got ${got}`);
      }
      expect(failures).toEqual([]);
    });

    test(`${u.key}: the sidebar lists only what the role may open`, async ({ page }) => {
      await page.goto("/");
      const nav = page.getByRole("navigation", { name: "Modules" }).first();
      const hrefs = await nav.getByRole("link").evaluateAll((links) => links.map((l) => l.getAttribute("href")));
      const subject = { access: DEFAULT_MATRIX[u.key], isOwner: u.key === "owner" };
      for (const href of hrefs) {
        const route = ALL_ROUTES.find((r) => r.href === href);
        expect(route && canOpenRoute(subject, route), String(href)).toBe(true);
      }
    });
  });
}

test.describe("SEC-S4 a forbidden page answers 403 with the no-permission state", () => {
  test.use({ storageState: storageStatePath("sales") });

  test("Sales opening HR employees", async ({ page }) => {
    const res = await page.goto("/hr/employees");
    expect(res?.status()).toBe(403);
    await expect(page.getByRole("heading", { name: "You don't have access to this page" })).toBeVisible();
  });
});
