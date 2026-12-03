/**
 * Files saved before E-58 (E-74): their record is in the database, but their bytes are on the disk of the computer the
 * app ran on, so a host without that disk (Netlify) can't open them. Run on the computer that has the folder, this
 * puts the bytes into the database, where every host finds them. A file is accepted only if it is exactly the one
 * recorded (size and sha-256). Nothing is deleted or overwritten, and a second run finds nothing left to do.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { systemActor } from "@/server/policies/actor";
import { S3_PREFIX, storageDir } from "@/server/services/files";

export interface DiskFile {
  id: string;
  name: string;
  storageKey: string;
  /** ready = here and unchanged; missing = not in this folder; different = here, but not the file that was recorded. */
  state: "ready" | "missing" | "different" | "restored";
}

export async function restoreDiskFiles(opts: { apply: boolean; dir?: string }): Promise<DiskFile[]> {
  const dir = opts.dir ?? storageDir();
  const rows = await prisma.storedFile.findMany({
    where: { content: { is: null }, NOT: { storageKey: { startsWith: S3_PREFIX } } },
    select: { id: true, fileName: true, storageKey: true, sizeBytes: true, sha256: true },
    orderBy: { createdAt: "asc" },
  });
  const out: DiskFile[] = [];
  for (const r of rows) {
    const file = { id: r.id, name: r.fileName, storageKey: r.storageKey };
    const bytes = await readFile(join(dir, r.storageKey)).catch(() => null);
    if (!bytes) {
      out.push({ ...file, state: "missing" });
    } else if (bytes.length !== r.sizeBytes || createHash("sha256").update(bytes).digest("hex") !== r.sha256) {
      out.push({ ...file, state: "different" });
    } else if (!opts.apply) {
      out.push({ ...file, state: "ready" });
    } else {
      await prisma.$transaction(async (tx) => {
        await tx.storedFileContent.create({ data: { fileId: r.id, bytes: new Uint8Array(bytes) } });
        await writeAudit(tx, {
          actor: systemActor("files.restore"),
          action: "file.restore",
          entityType: "StoredFile",
          entityId: r.id,
          meta: { name: r.fileName },
        });
      });
      out.push({ ...file, state: "restored" });
    }
  }
  return out;
}
