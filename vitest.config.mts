import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Projects inherit plugins and aliases from this root config (Vitest 5).
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.{ts,tsx}"],
          setupFiles: ["tests/setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          // One throwaway Postgres per run (embedded, or TEST_DATABASE_URL).
          globalSetup: ["tests/integration/global-setup.ts"],
          setupFiles: ["tests/integration/setup-env.ts"],
          // Files share one database and reset it — run them one at a time.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      // Section 14: CI fails under 80% coverage of /src/server (+ src/lib, E-12).
      include: ["src/server/**/*.ts", "src/lib/**/*.ts"],
      // Framework glue (Next.js request/cookie wiring, SMTP transport) is covered by E2E instead.
      exclude: ["src/server/auth/next.ts", "src/server/actions/**", "src/server/integrations/email/mailer.ts"],
      // E-94: branches are a ratchet back up to 80 — raise this as tests land, never lower it.
      thresholds: { lines: 80, functions: 80, branches: 69, statements: 80 },
    },
  },
});
