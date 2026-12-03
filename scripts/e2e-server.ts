/**
 * E2E web server (Playwright `webServer`): a throwaway PostgreSQL 16, the current
 * schema with its database rules, the reference seed, test-only users (tests/e2e/fixtures.ts) and
 * one pending approval — then `next start` on E2E_PORT. Stops the database
 * when the server exits. Requires `pnpm build:e2e` first.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Client } from "pg";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const PG_PORT = Number(process.env.E2E_PG_PORT ?? 54329);

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "bizmaster-e2e-pg-"));
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: "e2e",
    password: "e2e",
    port: PG_PORT,
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-c", "timezone=UTC", "-c", "fsync=off"],
    onLog: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("bizmaster_e2e");
  const databaseUrl = `postgresql://e2e:e2e@127.0.0.1:${PG_PORT}/bizmaster_e2e`;

  const env = {
    ...process.env,
    NODE_ENV: "production" as const,
    DATABASE_URL: databaseUrl,
    AUTH_SECRET: process.env.AUTH_SECRET || randomBytes(32).toString("base64"),
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY || randomBytes(32).toString("base64"),
    AUTH_GOOGLE_ID: "",
    AUTH_GOOGLE_SECRET: "",
    SMTP_URL: "",
    S3_BUCKET: "", // never the real bucket from .env (E-71)
    APP_URL: `http://127.0.0.1:${PORT}`,
    // Built by `pnpm build:e2e` — separate from .next so a running `pnpm dev` can't overwrite it.
    NEXT_DIST_DIR: ".next-e2e",
  };

  execFileSync(
    process.execPath,
    [join("node_modules", "prisma", "build", "index.js"), "db", "push", "--skip-generate"],
    {
      env,
      stdio: "inherit",
    },
  );
  // The check constraints and audit triggers the schema can't express (E-66).
  const rules = new Client({ connectionString: databaseUrl });
  await rules.connect();
  await rules.query(readFileSync(join("tests", "integration", "database-rules.sql"), "utf8"));
  await rules.end();
  // Seed in a child so this process never loads the app's Prisma client with the wrong URL.
  execFileSync(process.execPath, [join("node_modules", "tsx", "dist", "cli.mjs"), join("scripts", "e2e-seed.ts")], {
    env,
    stdio: "inherit",
  });

  const next = spawn(
    process.execPath,
    [join("node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT), "-H", "127.0.0.1"],
    {
      env,
      stdio: "inherit",
    },
  );

  let stopping = false;
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    next.kill();
    await pg.stop().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
    process.exit(code);
  };
  next.on("exit", (code) => void stop(code ?? 0));
  process.on("SIGINT", () => void stop(0));
  process.on("SIGTERM", () => void stop(0));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
