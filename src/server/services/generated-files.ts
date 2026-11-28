/**
 * Files the system generates (proposal / invoice / payslip / review-pack PDFs).
 * Stored like uploads (3.1) under their DOC-02 name; Drive sync (M8) moves
 * them into the shared drive.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import type { UserActor } from "@/server/policies/actor";
import { storageDir } from "@/server/services/files";

export async function storeGeneratedFile(
  tx: Tx,
  actor: UserActor | null,
  file: { name: string; bytes: Buffer; contentType: string },
  related: { entityType: string; entityId: string },
): Promise<string> {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(file.name)?.[1]?.toLowerCase() ?? "bin";
  const storageKey = `${new Date().toISOString().slice(0, 7)}/${randomBytes(16).toString("hex")}.${ext}`;
  await mkdir(join(storageDir(), storageKey.split("/")[0]), { recursive: true });
  await writeFile(join(storageDir(), storageKey), file.bytes, { flag: "wx" });
  const row = await tx.storedFile.create({
    data: {
      fileName: file.name,
      contentType: file.contentType,
      sizeBytes: file.bytes.length,
      sha256: createHash("sha256").update(file.bytes).digest("hex"),
      storageKey,
      uploadedById: actor?.userId ?? null,
      relatedEntityType: related.entityType,
      relatedEntityId: related.entityId,
    },
  });
  await writeAudit(tx, { actor: actor ?? { kind: "system", job: "generate" }, action: "file.generate", entityType: "StoredFile", entityId: row.id, meta: { name: file.name, related } });
  return row.id;
}
