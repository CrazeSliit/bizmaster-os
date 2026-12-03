/**
 * E-58 file bytes live in Postgres: generating a PDF or uploading a file needs no writable disk (serverless
 * hosts such as Netlify have none), and files saved to FILE_STORAGE_DIR before E-58 still download.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { downloadError } from "@/server/download-error";
import { NotFoundError } from "@/server/errors";
import { createLead } from "@/server/services/crm/pipeline";
import { createProposal, sendProposal } from "@/server/services/crm/proposals";
import { addDocument } from "@/server/services/documents";
import { readStoredFile, storageDir } from "@/server/services/files";
import { restoreDiskFiles } from "@/server/services/restore-files";
import { auditEntries, resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const savedDir = process.env.FILE_STORAGE_DIR;
let scratch: string | null = null;

/** Point FILE_STORAGE_DIR below a plain file: any mkdir or write there fails (ENOTDIR), like a read-only host. */
function noWritableDisk() {
  scratch = mkdtempSync(join(tmpdir(), "bizmaster-no-disk-"));
  const blocker = join(scratch, "blocker");
  writeFileSync(blocker, "");
  process.env.FILE_STORAGE_DIR = join(blocker, "storage");
}

afterEach(() => {
  process.env.FILE_STORAGE_DIR = savedDir;
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = null;
});

describe("E-58 files are stored in Postgres", () => {
  it("sends a proposal and downloads its PDF without a writable disk", async () => {
    noWritableDisk();
    const { actor } = await userWithActor(["sales"]);
    const lead = await createLead(
      actor,
      {
        companyName: "Lanka Tiles (Pvt) Ltd",
        contactName: "Nimal Perera",
        position: "Director",
        phone: "077 123 4567",
        email: "nimal@lankatiles.lk",
        industry: "Manufacturing",
        sourceKey: "website",
      },
      { now: at("2026-11-23T10:00:00") },
    );
    if (lead.status !== "created") throw new Error("expected created");
    const p = await createProposal(
      actor,
      lead.opportunityId,
      { lines: [{ description: "Web & Mobile Apps", quantity: "1", unitPrice: "50000" }], validUntil: "2026-12-31" },
      at("2026-11-23T12:00:00"),
    );
    const sent = await sendProposal(actor, p.id, p.version, at("2026-12-04T10:00:00"));

    const stored = await prisma.storedFileContent.findUniqueOrThrow({ where: { fileId: sent.fileId } });
    const file = await readStoredFile(actor, sent.fileId);
    expect(file).toMatchObject({ name: "2026-12-04_LankaTiles_Proposal_v1.0.pdf", type: "application/pdf" });
    expect(file.bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(file.bytes.equals(Buffer.from(stored.bytes))).toBe(true);
    const row = await prisma.storedFile.findUniqueOrThrow({ where: { id: sent.fileId } });
    expect(row.sizeBytes).toBe(file.bytes.length);
  });

  it("uploads a document and downloads it without a writable disk", async () => {
    noWritableDisk();
    const { actor } = await userWithActor(["owner"]);
    const bytes = Buffer.from("%PDF-1.4\n% signed\n");
    const d = await addDocument(
      actor,
      { title: "2026-12-01_LankaTiles_Contract_Signed.pdf", category: 5, docType: "Contract" },
      { name: "contract.pdf", bytes },
    );
    const file = await readStoredFile(actor, d.fileId!);
    expect(file.bytes.equals(bytes)).toBe(true);
  });

  it("a file saved to FILE_STORAGE_DIR before E-58 (no content row) still downloads", async () => {
    const { actor } = await userWithActor(["owner"]);
    const bytes = Buffer.from("%PDF-1.4\n% legacy\n");
    const storageKey = `2026-11/legacy-${Date.now()}.pdf`;
    mkdirSync(dirname(join(storageDir(), storageKey)), { recursive: true });
    writeFileSync(join(storageDir(), storageKey), bytes);
    const row = await prisma.storedFile.create({
      data: {
        fileName: "legacy.pdf",
        contentType: "application/pdf",
        sizeBytes: bytes.length,
        sha256: "x",
        storageKey,
        uploadedById: actor.userId,
      },
    });
    expect((await readStoredFile(actor, row.id)).bytes.equals(bytes)).toBe(true);
  });
});

describe("E-74 files saved on another computer's disk before E-58", () => {
  const BYTES = Buffer.from("%PDF-1.4\n% saved on a laptop\n");
  const sha256 = createHash("sha256").update(BYTES).digest("hex");

  async function diskFile(uploadedById: string, storageKey: string, over: { sha256?: string } = {}) {
    return prisma.storedFile.create({
      data: {
        fileName: "2026-11-29_LankaTiles_Proposal_v1.0.pdf",
        contentType: "application/pdf",
        sizeBytes: BYTES.length,
        sha256,
        storageKey,
        uploadedById,
        ...over,
      },
    });
  }

  it("on a host without the folder the file answers with a reason, not a server error", async () => {
    noWritableDisk();
    const { actor } = await userWithActor(["owner"]);
    const row = await diskFile(actor.userId, "2026-11/elsewhere.pdf");
    const error = await readStoredFile(actor, row.id).catch((e: Error) => e);
    expect(error).toBeInstanceOf(NotFoundError);
    const res = downloadError(error, "file download", { fileId: row.id });
    expect(res.status).toBe(404);
    expect(await res.text()).toMatch(/saved on another computer/);
    // Anything unexpected stays a 500 that says nothing about the server.
    const unexpected = downloadError(new Error("secret detail"), "file download", {});
    expect(unexpected.status).toBe(500);
    expect(await unexpected.text()).not.toMatch(/secret/);
  });

  it("restores the recorded file once, only when asked, and leaves missing or different ones alone", async () => {
    const { actor } = await userWithActor(["owner"]);
    const dir = (scratch = mkdtempSync(join(tmpdir(), "bizmaster-restore-")));
    mkdirSync(join(dir, "2026-11"));
    writeFileSync(join(dir, "2026-11/mine.pdf"), BYTES);
    writeFileSync(join(dir, "2026-11/changed.pdf"), BYTES);
    const mine = await diskFile(actor.userId, "2026-11/mine.pdf");
    const changed = await diskFile(actor.userId, "2026-11/changed.pdf", { sha256: "0".repeat(64) });
    const missing = await diskFile(actor.userId, "2026-11/missing.pdf");
    await diskFile(actor.userId, "s3:2026-12/in-bucket.pdf");
    const states = async (apply: boolean) =>
      Object.fromEntries((await restoreDiskFiles({ apply, dir })).map((f) => [f.id, f.state]));

    expect(await states(false)).toEqual({ [mine.id]: "ready", [changed.id]: "different", [missing.id]: "missing" });
    expect(await prisma.storedFileContent.count()).toBe(0);
    expect(await states(true)).toEqual({ [mine.id]: "restored", [changed.id]: "different", [missing.id]: "missing" });
    // The hosted app, which has no such folder, now opens it.
    noWritableDisk();
    expect((await readStoredFile(actor, mine.id)).bytes.equals(BYTES)).toBe(true);
    expect(await auditEntries({ action: "file.restore", entityId: mine.id })).toHaveLength(1);
    expect(await states(true)).toEqual({ [changed.id]: "different", [missing.id]: "missing" });
    rmSync(dir, { recursive: true, force: true });
  });
});
