/**
 * Integration test database (Section 14: "integration tests (test DB)").
 *
 * Default: a throwaway PostgreSQL 16 cluster (embedded-postgres) in a temp
 * directory: the current Prisma schema (`db push`, as on the hosted database) plus
 * database-rules.sql — the audit-log triggers and check constraints (E-66).
 * CI or developers can instead point TEST_DATABASE_URL at an empty database.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Client } from "pg";
import type { TestProject } from "vitest/node";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === "object" && addr ? resolve(addr.port) : reject(new Error("no port"))));
    });
  });
}

/** The tests truncate every table and `db push` rewrites the schema, so this must never be a shared database. */
function assertLocal(url: string) {
  const { hostname } = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname))
    throw new Error("TEST_DATABASE_URL must be a local, empty database.");
}

async function prepare(url: string) {
  assertLocal(url);
  execFileSync(
    process.execPath,
    [join("node_modules", "prisma", "build", "index.js"), "db", "push", "--skip-generate"],
    {
      env: { ...process.env, DATABASE_URL: url },
      stdio: "pipe",
    },
  );
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(readFileSync(join("tests", "integration", "database-rules.sql"), "utf8"));
  } finally {
    await client.end();
  }
}

export default async function setup(project: TestProject) {
  let url = process.env.TEST_DATABASE_URL;
  let stop: (() => Promise<void>) | undefined;

  if (!url) {
    const dir = mkdtempSync(join(tmpdir(), "bizmaster-test-pg-"));
    const port = await freePort();
    const pg = new EmbeddedPostgres({
      databaseDir: dir,
      user: "test",
      password: "test",
      port,
      persistent: false,
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
      postgresFlags: [
        "-c",
        "timezone=UTC",
        "-c",
        "fsync=off",
        "-c",
        "synchronous_commit=off",
        "-c",
        "full_page_writes=off",
      ],
      onLog: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("bizmaster_test");
    url = `postgresql://test:test@127.0.0.1:${port}/bizmaster_test`;
    stop = async () => {
      await pg.stop();
      rmSync(dir, { recursive: true, force: true });
    };
  }

  await prepare(url);
  project.provide("databaseUrl", url);

  return async () => {
    await stop?.();
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
