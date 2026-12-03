/**
 * Files the system generates (proposal / invoice / payslip / review-pack PDFs).
 * Stored like uploads (3.1, bytes in the bucket or Postgres — E-71) under their DOC-02 name;
 * Drive sync (M8) moves them into the shared drive.
 */
import type { Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import type { UserActor } from "@/server/policies/actor";
import { placeBytes } from "@/server/services/files";

export async function storeGeneratedFile(
  tx: Tx,
  actor: UserActor | null,
  file: { name: string; bytes: Buffer; contentType: string },
  related: { entityType: string; entityId: string },
): Promise<string> {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(file.name)?.[1]?.toLowerCase() ?? "bin";
  const row = await tx.storedFile.create({
    data: {
      ...(await placeBytes({ bytes: file.bytes, contentType: file.contentType, ext })),
      fileName: file.name,
      uploadedById: actor?.userId ?? null,
      relatedEntityType: related.entityType,
      relatedEntityId: related.entityId,
    },
  });
  await writeAudit(tx, {
    actor: actor ?? { kind: "system", job: "generate" },
    action: "file.generate",
    entityType: "StoredFile",
    entityId: row.id,
    meta: { name: file.name, related },
  });
  return row.id;
}
