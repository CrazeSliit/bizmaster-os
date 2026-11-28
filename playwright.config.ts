import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const channel = process.env.PW_CHANNEL;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  // One local production server serves every browser; the access-matrix sweeps load it heavily.
  workers: process.env.CI ? 2 : 4,
  // While the sweeps run, a multi-step flow on the shared server can need more than the 30 s default.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    // Set PW_CHANNEL=chrome to use an installed Google Chrome instead of the bundled Chromium.
    channel,
  },
  projects: [
    // Signs every role in once (password + TOTP) and saves the session for the other projects.
    { name: "setup", testMatch: /auth\.setup\.ts/, use: { channel } },
    {
      name: "desktop",
      dependencies: ["setup"],
      testIgnore: /auth\.setup\.ts/,
      use: { ...devices["Desktop Chrome"], channel },
    },
    // Section 12: fully usable on mobile (≥ 360 px).
    {
      name: "mobile",
      dependencies: ["setup"],
      testIgnore: [/auth\.setup\.ts/, /access-matrix\.spec\.ts/],
      use: { ...devices["Pixel 7"], viewport: { width: 360, height: 780 }, channel },
    },
  ],
  webServer: {
    // Throwaway Postgres + migrations + test users, then `next start` (needs `pnpm build:e2e`).
    command: "node node_modules/tsx/dist/cli.mjs scripts/e2e-server.ts",
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { E2E_PORT: String(PORT) },
  },
});
