/** Production build for E2E into .next-e2e (cross-platform env, no extra dependency). */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const res = spawnSync(process.execPath, [join("node_modules", "next", "dist", "bin", "next"), "build"], {
  stdio: "inherit",
  env: { ...process.env, NEXT_DIST_DIR: ".next-e2e" },
});
process.exit(res.status ?? 1);
