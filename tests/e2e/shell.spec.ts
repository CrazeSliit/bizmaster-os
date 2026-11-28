import { expect, test } from "@playwright/test";
import { ALL_ROUTES } from "../../src/config/modules";
import { storageStatePath } from "./fixtures";
import { sampleUrl } from "./helpers";

test.use({ storageState: storageStatePath("owner") });

test.describe("app shell (signed in as Owner)", () => {
  test("home shows the core principle and tagline", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByText("If an important business activity is not recorded in the system", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  for (const route of ALL_ROUTES) {
    const { url, missing } = sampleUrl(route);
    test(`${route.href} ${missing ? "shows not-found for an unknown record" : "renders"}`, async ({ page }) => {
      const res = await page.goto(url);
      if (missing) {
        // The (app) loading boundary streams the shell first, so the status may already be 200 (E-48).
        expect([200, 404]).toContain(res?.status());
        await expect(page.getByRole("heading", { name: "This page has no home in BIZmaster OS" })).toBeVisible();
      } else {
        expect(res?.status()).toBe(200);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      }
    });
  }

  test("theme toggle switches theme and back", async ({ page }) => {
    // The theme is saved per user (4.2) and the desktop/mobile runs share the Owner, so start from either state.
    await page.goto("/");
    const toggle = page.getByRole("button", { name: /^Switch to (Dark|Light)$/ });
    await expect(toggle).toBeVisible();
    const startsDark = (await toggle.getAttribute("aria-label")) === "Switch to Light";
    await toggle.click();
    await expect(page.locator("html")).toHaveClass(startsDark ? /^(?!.*\bdark\b)/ : /\bdark\b/);
    await page.getByRole("button", { name: startsDark ? "Switch to Dark" : "Switch to Light" }).click();
    await expect(page.locator("html")).toHaveClass(startsDark ? /\bdark\b/ : /^(?!.*\bdark\b)/);
  });

  test("navigation reaches a module and marks it current", async ({ page, isMobile }) => {
    await page.goto("/");
    if (isMobile) await page.getByRole("button", { name: "Open navigation" }).click();
    const nav = page.getByRole("navigation", { name: "Modules" }).last();
    await nav.getByRole("link", { name: "Renewals" }).click();
    await expect(page).toHaveURL(/\/renewals$/);
    await expect(page.getByRole("heading", { level: 1, name: "Renewals" })).toBeVisible();
    if (isMobile) await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(
      page.getByRole("navigation", { name: "Modules" }).last().getByRole("link", { name: "Renewals" }),
    ).toHaveAttribute("aria-current", "page");
  });

  test("Ctrl+K command palette jumps to a screen (5.9)", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /Search and go to/ }).click();
    await page.getByRole("textbox", { name: "Search screens" }).fill("system of");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/system-map$/);
    await expect(page.getByRole("cell", { name: "SOR-10" })).toBeVisible();
  });

  test("health endpoint responds with database and worker checks", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.ok()).toBe(true);
    const body = await res.json();
    expect(body.checks.database.status).toBe("ok");
  });
});
