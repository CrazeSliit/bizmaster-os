/**
 * File store (3.1): receipts, imports and generated PDFs. The bytes live in
 * Postgres (StoredFileContent, E-58) so every host can keep them — serverless
 * hosts have no writable, persistent disk; files saved before E-58 are still
 * read from FILE_STORAGE_DIR. Drive sync (M8) moves them to the shared drive.
 * Upload type/size checks (11.4); downloads re-check access to the record the
 * file belongs to.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Tx } from "@/server/db";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import type { Area } from "@/server/policies/matrix";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Allowed types by magic number — the browser-reported type is never trusted alone. */
const SIGNATURES: { type: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { type: "application/pdf", ext: "pdf", test: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
  { type: "image/png", ext: "png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: "image/jpeg", ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    type: "image/webp",
    ext: "webp",
    test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
  },
];

/** Where files saved before E-58 live on disk; new files are never written here. */
export function storageDir(): string {
  return resolve(process.env.FILE_STORAGE_DIR || "storage");
}

/** A new file's unique key, `YYYY-MM/<random>.<ext>`. */
export function newStorageKey(ext: string): string {
  return `${new Date().toISOString().slice(0, 7)}/${randomBytes(16).toString("hex")}.${ext}`;
}

export function detectType(buf: Buffer): { type: string; ext: string } | null {
  const sig = SIGNATURES.find((s) => s.test(buf));
  return sig ? { type: sig.type, ext: sig.ext } : null;
}

function safeName(name: string): string {
  const base = name.replace(/[/\\]/g, "_").replace(/[^\w.\- ()]/g, "").trim();
  return (base || "file").slice(0, 120);
}

/** Which access area governs files attached to each record type. */
const AREA_BY_ENTITY: Record<string, Area> = {
  RenewalItem: "renewals",
  RenewalEvent: "renewals",
  Expense: "finance",
  Invoice: "finance",
  CreditNote: "finance",
  Payment: "finance",
  BankImport: "finance",
  Employee: "hr",
  Asset: "assets",
  Vendor: "vendors",
  Project: "projects",
  Proposal: "crm",
  Company: "crm",
  Opportunity: "crm",
  Task: "mgmt",
};

export async function saveUpload(
  tx: Tx,
  actor: UserActor,
  file: { name: string; bytes: Buffer },
  related: { entityType: string; entityId: string },
): Promise<string> {
  if (file.bytes.length === 0) throw new ValidationError("The file is empty.");
  if (file.bytes.length > MAX_UPLOAD_BYTES) throw new ValidationError("The file is larger than 10 MB.");
  const detected = detectType(file.bytes);
  if (!detected) throw new ValidationError("Upload a PDF, PNG, JPG or WebP file.");
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");
  const row = await tx.storedFile.create({
    data: {
      fileName: safeName(file.name),
      contentType: detected.type,
      sizeBytes: file.bytes.length,
      sha256,
      storageKey: newStorageKey(detected.ext),
      uploadedById: actor.userId,
      relatedEntityType: related.entityType,
      relatedEntityId: related.entityId,
      content: { create: { bytes: new Uint8Array(file.bytes) } },
    },
  });
  await writeAudit(tx, {
    actor,
    action: "file.upload",
    entityType: "StoredFile",
    entityId: row.id,
    meta: { name: row.fileName, related },
  });
  return row.id;
}

/** Read a file the actor may see (record-area check + audit for sensitive areas). */
export async function readStoredFile(actor: Actor, id: string): Promise<{ name: string; type: string; bytes: Buffer }> {
  const user = await requireHuman(actor, { action: "file.download", entityType: "StoredFile", entityId: id });
  const row = await prisma.storedFile.findUnique({ where: { id }, include: { content: true } });
  if (!row) throw new NotFoundError("File not found.");
  let area = row.relatedEntityType ? AREA_BY_ENTITY[row.relatedEntityType] : undefined;
  // DOC-S6: a library document follows its folder — 02 Finance and 03 HR are closed to others.
  if (row.relatedEntityType === "DocumentLink" && row.relatedEntityId) {
    const doc = await prisma.documentLink.findUnique({ where: { id: row.relatedEntityId }, select: { category: true } });
    area = doc?.category === 2 ? "finance" : doc?.category === 3 ? "hr" : "docs";
  }
  const own = row.uploadedById === user.userId;
  // Employee files (contracts, IDs) need full HR — Finance's limited HR covers payroll amounts only.
  const min = area === "hr" ? "full" : "limited";
  if (!own && (!area || !hasArea(user, area, min))) {
    await writeAudit(prisma, {
      actor,
      action: "file.download",
      entityType: "StoredFile",
      entityId: id,
      outcome: "denied",
      meta: { area: area ?? "unknown" },
    });
    throw new NotFoundError("File not found.");
  }
  if (area === "hr" || area === "finance") {
    await writeAudit(prisma, {
      actor,
      action: "file.download",
      entityType: "StoredFile",
      entityId: id,
      sensitivity: area === "hr" ? "hr" : "normal",
    });
  }
  // E-58: bytes from Postgres; a file saved before E-58 has no content row and is still on disk.
  const bytes = row.content ? Buffer.from(row.content.bytes) : await readFile(join(storageDir(), row.storageKey));
  return { name: row.fileName, type: row.contentType, bytes };
}

/** Read an uploaded File from a form (server actions). */
export async function fileFromForm(value: FormDataEntryValue | null): Promise<{ name: string; bytes: Buffer } | null> {
  if (!value || typeof value === "string" || value.size === 0) return null;
  if (value.size > MAX_UPLOAD_BYTES) throw new ValidationError("The file is larger than 10 MB.");
  return { name: value.name, bytes: Buffer.from(await value.arrayBuffer()) };
}
