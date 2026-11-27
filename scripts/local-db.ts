/**
 * Local PostgreSQL 16 without Docker (Section 3.1 — dev convenience).
 *
 *   pnpm db:local          # starts Postgres on :5432, data in ./.pgdata, Ctrl+C to stop
 *
 * Uses the official PostgreSQL binaries shipped by `embedded-postgres`.
 * Credentials match .env.example. Docker Compose (`pnpm db:up`) remains the
 * production-like path; use one or the other, not both (same port).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

const DATA_DIR = resolve(process.cwd(), ".pgdata");
const PORT = Number(process.env.LOCAL_DB_PORT ?? 5432);
const USER = process.env.POSTGRES_USER ?? "bizmaster";
const PASSWORD = process.env.POSTGRES_PASSWORD ?? "bizmaster";
const DATABASES = [process.env.POSTGRES_DB ?? "bizmaster"];

async function main() {
  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: USER,
    password: PASSWORD,
    port: PORT,
    persistent: true,
    // UTF-8 regardless of the OS code page (Windows defaults to WIN1252).
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    // All timestamps are stored in UTC (rule 17.4).
    postgresFlags: ["-c", "timezone=UTC"],
    onLog: () => {},
  });

  if (!existsSync(resolve(DATA_DIR, "PG_VERSION"))) {
    console.log(`Initialising a new cluster in ${DATA_DIR} …`);
    await pg.initialise();
  }
  await pg.start();

  for (const db of DATABASES) {
    try {
      await pg.createDatabase(db);
      console.log(`Created database "${db}".`);
    } catch {
      // Already exists — nothing to do.
    }
  }

  console.log(`PostgreSQL 16 is running on postgresql://${USER}:***@localhost:${PORT}/${DATABASES[0]}`);
  console.log("Press Ctrl+C to stop.");

  const stop = async () => {
    console.log("\nStopping PostgreSQL …");
    await pg.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
