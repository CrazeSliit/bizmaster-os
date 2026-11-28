/** 11.4 sign-in and SEC-S1 in a real browser. */
import { expect, test } from "@playwright/test";
import { totp } from "../../src/server/security/totp";
import { user } from "./fixtures";
import { signIn, signInWithPassword } from "./helpers";

test.describe("sign-in", () => {
  test("signed-out visitors are sent to the login page, which shows the core principle", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin/);
    await expect(page.getByText("If an important business activity is not recorded in the system")).toBeVisible();
  });

  test("APIs answer 401 without a session", async ({ request }) => {
    const res = await request.get("/api/notifications/stream");
    expect(res.status()).toBe(401);
  });

  test("a wrong password shows a generic message", async ({ page }) => {
    await signInWithPassword(page, user("owner"), "definitely not the password");
    await expect(page.getByRole("form", { name: /Sign in with email/ }).getByRole("alert")).toHaveText(
      "Email or password is not right.",
    );
  });

  test("SEC-S1: a user without 2FA is forced to set it up and can reach nothing else", async ({ page }, info) => {
    // Ten navigations end to end; under the parallel access-matrix sweeps 30 s is too tight.
    test.setTimeout(60_000);
    const u = user(info.project.name === "mobile" ? "no2fa_mobile" : "no2fa_desktop");
    await signInWithPassword(page, u);
    await expect(page).toHaveURL(/\/two-factor\/setup/);
    for (const path of ["/", "/approvals", "/crm/leads", "/account", "/two-factor/verify"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/two-factor\/setup/);
    }

    // Complete the set-up with the manual key shown on the page.
    const key = (await page.locator("code").first().innerText()).replace(/\s+/g, "");
    await page.getByLabel("6-digit code").fill(totp(key));
    await page.getByRole("button", { name: "Turn on two-factor" }).click();
    await expect(page.getByText("Two-factor authentication is on.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Backup codes" }).getByRole("listitem")).toHaveCount(10);
    await page.getByRole("link", { name: /saved them/ }).click();
    await expect(page.getByRole("button", { name: `Account: ${u.name}` })).toBeVisible();
    await page.goto("/crm/leads");
    await expect(page.getByRole("heading", { level: 1, name: "Leads" })).toBeVisible();
  });

  test("an enrolled user verifies the code, then signs out", async ({ page }, info) => {
    const u = user(info.project.name === "mobile" ? "verify_mobile" : "verify_desktop");
    await signIn(page, u);
    await page.getByRole("button", { name: `Account: ${u.name}` }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/approvals");
    await expect(page).toHaveURL(/\/login/);
  });
});
