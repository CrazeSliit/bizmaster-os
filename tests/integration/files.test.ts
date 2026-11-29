/**
 * E-58 file bytes live in Postgres: generating a PDF or uploading a file needs no writable disk (serverless
 * hosts such as Netlify have none), and files saved to FILE_STORAGE_DIR before E-58 still download.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createLead } from "@/server/services/crm/pipeline";
import { createProposal, sendProposal } from "@/server/services/crm/proposals";
import { addDocument } from "@/server/services/documents";
import { readStoredFile, storageDir } from "@/server/services/files";
import { resetDb, userWithActor } from "./helpers";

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
      { companyName: "Lanka Tiles (Pvt) Ltd", contactName: "Nimal Perera", position: "Director", phone: "077 123 4567", email: "nimal@lankatiles.lk", industry: "Manufacturing", sourceKey: "website" },
      { now: at("2026-11-23T10:00:00") },
    );
    if (lead.status !== "created") throw new Error("expected created");
    const p = await createProposal(actor, lead.opportunityId, { lines: [{ description: "Web & Mobile Apps", quantity: "1", unitPrice: "50000" }], validUntil: "2026-12-31" }, at("2026-11-23T12:00:00"));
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
    const d = await addDocument(actor, { title: "2026-12-01_LankaTiles_Contract_Signed.pdf", category: 5, docType: "Contract" }, { name: "contract.pdf", bytes });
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
      data: { fileName: "legacy.pdf", contentType: "application/pdf", sizeBytes: bytes.length, sha256: "x", storageKey, uploadedById: actor.userId },
    });
    expect((await readStoredFile(actor, row.id)).bytes.equals(bytes)).toBe(true);
  });
});
