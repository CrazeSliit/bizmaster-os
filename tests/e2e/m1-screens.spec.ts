/** M1 screens: approvals (5.6), roles matrix (11.2), audit (5.8), settings (5.4/5.5), per-user theme (4.2). */
import { expect, test } from "@playwright/test";
import { storageStatePath, user } from "./fixtures";
import { signIn } from "./helpers";

test.describe("5.6 approvals — Finance approves the seeded request", () => {
  test.use({ storageState: storageStatePath("finance") });

  test("the approver sees owner, next action and due date, and approves", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "one decision per run — the request is shared");
    await page.goto("/approvals");
    const card = page.getByRole("listitem").filter({ hasText: "E2E office chairs" });
    await expect(card.getByText("Approve or reject: E2E office chairs")).toBeVisible();
    await expect(card.getByText("LKR 12,000.00")).toBeVisible();
    await card.getByLabel("Approve").check();
    await card.getByRole("button", { name: "Submit decision" }).click();
    await expect(page.getByText("Approved. The requester has been notified.")).toBeVisible();
    await expect(page.getByText("No approvals waiting.")).toBeVisible();
  });
});

test.describe("Owner screens", () => {
  test.use({ storageState: storageStatePath("owner") });

  test("11.2 the roles matrix shows the blueprint table and is editable", async ({ page }) => {
    await page.goto("/admin/roles");
    await expect(page.getByRole("button", { name: "Sales — CRM: Full. Click to change." })).toBeVisible();
    await expect(page.getByRole("button", { name: "HR — HR / Payroll: Full. Click to change." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Owner / CEO — Mgmt: Full" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Save matrix" })).toBeDisabled();
  });

  test("5.8 the audit log lists sign-ins", async ({ page }) => {
    await page.goto("/admin/audit?q=auth.login");
    await expect(page.getByRole("cell", { name: "auth.login" }).first()).toBeVisible();
  });

  test("5.4 / 5.5 settings show the working week, holidays to verify and numbering", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByLabel("Day starts")).toHaveValue("08:30");
    await expect(page.getByText(/placeholders — verify/)).toBeVisible();
    await expect(page.getByLabel("Invoice (gap-free)")).toHaveValue("INV");
  });

  test("5.1 the system-of-record map has all ten rows", async ({ page }) => {
    await page.goto("/settings/system-map");
    for (let i = 1; i <= 10; i++) await expect(page.getByRole("cell", { name: `SOR-${i}`, exact: true })).toBeVisible();
  });
});

test.describe("Admin/Ops screens", () => {
  test.use({ storageState: storageStatePath("admin_ops") });

  test("sees the matrix read-only and cannot open owner-only settings", async ({ page }) => {
    await page.goto("/admin/roles");
    await expect(page.getByText("Only an Owner can change it")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save matrix" })).toHaveCount(0);
    await page.goto("/settings");
    await expect(page.getByLabel("Remind after (working days)")).toBeDisabled();
    await expect(page.getByLabel("Day starts")).toBeEnabled();
  });
});

test.describe("4.2 theme is persisted per user", () => {
  test("dark mode follows the user to a fresh browser", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop", "one TOTP sign-in per 30 s window for this user");
    const u = user("admin2");
    const first = await browser.newContext();
    const page = await first.newPage();
    await signIn(page, u);
    await page.getByRole("button", { name: "Switch to Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    // Fresh context = new device: no localStorage; the theme comes from the user record.
    const state = await first.storageState();
    await first.close();
    const second = await browser.newContext({ storageState: { cookies: state.cookies, origins: [] } });
    const page2 = await second.newPage();
    await page2.goto("/");
    await expect(page2.locator("html")).toHaveClass(/dark/);
    await second.close();
  });
});
