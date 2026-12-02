/**
 * Runs in each integration worker before test files import the app, so the
 * Prisma client connects to the throwaway test database.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inject } from "vitest";

process.env.DATABASE_URL = inject("databaseUrl");
// Test-only key (32 zero bytes is fine here; real keys come from env/KMS).
process.env.FIELD_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.GOOGLE_WORKSPACE_DOMAIN = "bizmastersolutions.lk";
delete process.env.SMTP_URL;
// E-93: client links are signed with a key from AUTH_SECRET and point at APP_URL.
process.env.AUTH_SECRET ??= "integration-test-auth-secret";
process.env.APP_URL = "https://os.test";
// Empty, not deleted: Prisma loads .env for whatever is undefined, and a test must never write to the real bucket (E-71).
process.env.S3_BUCKET = "";
// Uploaded files (receipts …) go to a throwaway directory.
process.env.FILE_STORAGE_DIR ??= join(tmpdir(), "bizmaster-test-files");
// The process-wide change bus stays off (no listener connection per worker); tests/integration/cache.test.ts
// exercises LISTEN/NOTIFY with its own bus instances. Local invalidation still runs.
process.env.CHANGE_BUS = "off";
