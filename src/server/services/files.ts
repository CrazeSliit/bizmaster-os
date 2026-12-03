/**
 * File store (3.1): receipts, imports and generated PDFs. The database keeps
 * the record (name, type, size, sha-256, key); the bytes go to the S3 bucket
 * when one is configured (E-71), otherwise to Postgres (StoredFileContent,
 * E-58) — serverless hosts have no writable, persistent disk. Files stay where
 * they were saved: Postgres, or FILE_STORAGE_DIR before E-58. Drive sync (M8)
 * moves them to the shared drive. Upload type/size checks (11.4); downloads
 * re-check access to the record the file belongs to.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Tx } from "@/server/db";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { NotFoundError, StorageError, ValidationError } from "@/server/errors";
import { configuredObjectStore } from "@/server/integrations/storage/s3";
import { logger } from "@/server/logger";
import { hasArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { companyScope, opportunityScope, ownWorkOnly, proposalScope } from "@/server/policies/crm-scope";
import { documentScope } from "@/server/policies/document-scope";
import type { Area } from "@/server/policies/matrix";
import { SHAREABLE } from "@/server/services/share-links";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Allowed types by magic number — the browser-reported type is never trusted alone. */
const SIGNATURES: { type: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { type: "application/pdf", ext: "pdf", test: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
  {
    type: "image/png",
    ext: "png",
    test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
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

/** Marks a storageKey whose bytes are in the bucket; the rest of it is the object's key. */
export const S3_PREFIX = "s3:";

/** A new file's unique key, `YYYY-MM/<random>.<ext>` — no client or staff name ever reaches the bucket. */
function newStorageKey(ext: string): string {
  return `${new Date().toISOString().slice(0, 7)}/${randomBytes(16).toString("hex")}.${ext}`;
}

/**
 * Put a new file's bytes away and return the columns its record needs. With a bucket (E-71) they are uploaded before
 * the record is written, so a record never points at nothing; if the transaction then rolls back, the object stays
 * behind under a key no record knows. Without one they are saved with the record itself (E-58).
 */
export async function placeBytes(file: { bytes: Buffer; contentType: string; ext: string }) {
  const key = newStorageKey(file.ext);
  const facts = {
    contentType: file.contentType,
    sizeBytes: file.bytes.length,
    sha256: createHash("sha256").update(file.bytes).digest("hex"),
  };
  const store = configuredObjectStore();
  if (!store) return { ...facts, storageKey: key, content: { create: { bytes: new Uint8Array(file.bytes) } } };
  await store.put(key, file.bytes, file.contentType);
  return { ...facts, storageKey: `${S3_PREFIX}${key}` };
}

async function readBytes(row: {
  id: string;
  storageKey: string;
  sha256: string;
  content: { bytes: Uint8Array } | null;
}): Promise<Buffer> {
  if (row.content) return Buffer.from(row.content.bytes);
  if (!row.storageKey.startsWith(S3_PREFIX)) {
    // Saved to disk before E-58: only the computer that has that folder can read it, until it is restored (E-74).
    try {
      return await readFile(join(storageDir(), row.storageKey));
    } catch (e) {
      // Not on this disk: ENOENT, or ENOTDIR when part of the path is a file (Linux; Windows says ENOENT).
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw e;
      logger.error(
        { fileId: row.id },
        "file was saved to another computer's disk before E-58: run `pnpm files:restore` there",
      );
      throw new NotFoundError(
        "This file was saved on another computer before files moved into the database, so it can't be opened here yet. Ask an administrator to restore it.",
      );
    }
  }
  const store = configuredObjectStore();
  if (!store) {
    logger.error({ fileId: row.id }, "file is in the bucket but S3_BUCKET is not set");
    throw new StorageError("File storage isn't set up completely. Ask an administrator to check it.");
  }
  const bytes = await store.get(row.storageKey.slice(S3_PREFIX.length));
  if (createHash("sha256").update(bytes).digest("hex") !== row.sha256) {
    logger.error({ fileId: row.id }, "stored object does not match its recorded sha-256");
    throw new StorageError(
      "This file was changed or damaged in storage, so it can't be opened. Tell an administrator.",
    );
  }
  return bytes;
}

export function detectType(buf: Buffer): { type: string; ext: string } | null {
  const sig = SIGNATURES.find((s) => s.test(buf));
  return sig ? { type: sig.type, ext: sig.ext } : null;
}

function safeName(name: string): string {
  const base = name
    .replace(/[/\\]/g, "_")
    .replace(/[^\w.\- ()]/g, "")
    .trim();
  return (base || "file").slice(0, 120);
}

/** Which access area governs files attached to each record type. */
const AREA_BY_ENTITY: Record<string, Area> = {
  RenewalItem: "renewals",
  RenewalEvent: "renewals",
  Expense: "finance",
  Invoice: "finance",
  /** E-85: a client's payment slip, filed against its invoice. */
  InvoiceSlip: "finance",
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
  const row = await tx.storedFile.create({
    data: {
      ...(await placeBytes({ bytes: file.bytes, contentType: detected.type, ext: detected.ext })),
      fileName: safeName(file.name),
      uploadedById: actor.userId,
      relatedEntityType: related.entityType,
      relatedEntityId: related.entityId,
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

/** E-73: a salesperson opens files of their own CRM records only. Other records keep their area's rule. */
async function ownRecord(user: UserActor, type: string | null, id: string | null): Promise<boolean> {
  if (!ownWorkOnly(user) || !type || !id) return true;
  const one = { select: { id: true } } as const;
  switch (type) {
    case "Proposal":
      return !!(await prisma.proposal.findFirst({ where: { id, AND: proposalScope(user) }, ...one }));
    case "Opportunity":
      return !!(await prisma.opportunity.findFirst({ where: { id, AND: opportunityScope(user) }, ...one }));
    case "Company":
      return !!(await prisma.company.findFirst({ where: { id, AND: companyScope(user) }, ...one }));
    case "DocumentLink":
      return !!(await prisma.documentLink.findFirst({ where: { id, AND: await documentScope(user) }, ...one }));
    default:
      return true;
  }
}

/** The invoice belongs to a deal this person works on (E-73 scope: their own, their team's, or all for the Owner). */
async function invoiceOfOwnDeal(user: UserActor, invoiceId: string): Promise<boolean> {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { dealId: true } });
  if (!inv?.dealId) return false;
  return !!(await prisma.deal.findFirst({
    where: { id: inv.dealId, opportunity: { AND: opportunityScope(user) } },
    select: { id: true },
  }));
}

/** Read a file the actor may see (record-area check + audit for sensitive areas). */
export async function readStoredFile(actor: Actor, id: string): Promise<{ name: string; type: string; bytes: Buffer }> {
  const user = await requireHuman(actor, { action: "file.download", entityType: "StoredFile", entityId: id });
  const row = await prisma.storedFile.findUnique({ where: { id }, include: { content: true } });
  if (!row) throw new NotFoundError("File not found.");
  let area = row.relatedEntityType ? AREA_BY_ENTITY[row.relatedEntityType] : undefined;
  // DOC-S6: a library document follows its folder — 02 Finance and 03 HR are closed to others.
  if (row.relatedEntityType === "DocumentLink" && row.relatedEntityId) {
    const doc = await prisma.documentLink.findUnique({
      where: { id: row.relatedEntityId },
      select: { category: true },
    });
    area = doc?.category === 2 ? "finance" : doc?.category === 3 ? "hr" : "docs";
  }
  const own = row.uploadedById === user.userId;
  // Employee files (contracts, IDs) need full HR — Finance's limited HR covers payroll amounts only.
  const min = area === "hr" ? "full" : "limited";
  // E-80/E-85: the salesperson of a deal opens its invoice PDFs and payment slips, like the rest of their deal.
  const dealFile =
    !own &&
    (row.relatedEntityType === "Invoice" || row.relatedEntityType === "InvoiceSlip") &&
    !!row.relatedEntityId &&
    hasArea(user, "crm", "limited") &&
    (await invoiceOfOwnDeal(user, row.relatedEntityId));
  if (
    !own &&
    !dealFile &&
    (!area || !hasArea(user, area, min) || !(await ownRecord(user, row.relatedEntityType, row.relatedEntityId)))
  ) {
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
  return { name: row.fileName, type: row.contentType, bytes: await readBytes(row) };
}

/**
 * E-93: a client opens a document from a signed link (src/server/services/share-links.ts) without signing in. Only
 * a proposal or invoice PDF can be opened this way, and each opening is audited.
 */
export async function readSharedFile(fileId: string): Promise<{ name: string; type: string; bytes: Buffer }> {
  const row = await prisma.storedFile.findUnique({ where: { id: fileId }, include: { content: true } });
  if (
    !row ||
    !row.relatedEntityType ||
    !(SHAREABLE as readonly string[]).includes(row.relatedEntityType) ||
    row.contentType !== "application/pdf"
  )
    throw new NotFoundError("This link doesn't open a document.");
  await writeAudit(prisma, {
    actor: null,
    action: "file.share_open",
    entityType: "StoredFile",
    entityId: row.id,
    meta: { related: { type: row.relatedEntityType, id: row.relatedEntityId } },
  });
  return { name: row.fileName, type: row.contentType, bytes: await readBytes(row) };
}

/** Read an uploaded File from a form (server actions). */
export async function fileFromForm(value: FormDataEntryValue | null): Promise<{ name: string; bytes: Buffer } | null> {
  if (!value || typeof value === "string" || value.size === 0) return null;
  if (value.size > MAX_UPLOAD_BYTES) throw new ValidationError("The file is larger than 10 MB.");
  return { name: value.name, bytes: Buffer.from(await value.arrayBuffer()) };
}
