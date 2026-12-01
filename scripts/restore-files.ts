/**
 * Puts files saved on this computer's disk before E-58 into the database, so the hosted app can open them (E-74):
 *
 *   pnpm files:restore            # shows what would be restored, changes nothing
 *   pnpm files:restore --apply    # restores it
 *
 * It uses DATABASE_URL and reads FILE_STORAGE_DIR (default ./storage).
 */
import { parseArgs } from "node:util";
import { prisma } from "../src/server/db";
import { restoreDiskFiles } from "../src/server/services/restore-files";

async function main() {
  const { values } = parseArgs({ options: { apply: { type: "boolean", default: false } } });
  console.log(`Database: ${new URL(process.env.DATABASE_URL ?? "").host}`);
  const files = await restoreDiskFiles({ apply: values.apply });
  for (const f of files) console.log(`${f.state.padEnd(9)} ${f.name}  (${f.storageKey})`);
  const n = (state: string) => files.filter((f) => f.state === state).length;
  console.log(
    files.length === 0
      ? "Every file's contents are already in the database or the bucket."
      : `${n("restored")} restored, ${n("ready")} ready to restore, ${n("missing")} not in this folder, ${n("different")} not the recorded file.`,
  );
  if (n("ready")) console.log("Nothing was changed. Run again with --apply to restore them.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
