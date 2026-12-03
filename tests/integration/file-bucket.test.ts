/**
 * E-71 files in an S3 bucket: the bytes go to the bucket, the database keeps the record. The real AWS client talks to a
 * local server that stands in for the bucket. Without S3_BUCKET nothing changes (tests/integration/files.test.ts, E-58).
 */
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ConflictError, NotFoundError, StorageError } from "@/server/errors";
import { createLead } from "@/server/services/crm/pipeline";
import { createProposal, sendProposal } from "@/server/services/crm/proposals";
import { addDocument } from "@/server/services/documents";
import { readStoredFile } from "@/server/services/files";
import { resetDb, userWithActor } from "./helpers";

const ENV = ["S3_BUCKET", "S3_REGION", "S3_ENDPOINT", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const objects = new Map<string, { bytes: Buffer; type: string }>();
const requests: { method: string; path: string; auth: string }[] = [];
let refuse: number | null = null;
let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://bucket").pathname;
      requests.push({ method: req.method ?? "", path, auth: req.headers.authorization ?? "" });
      const error = (status: number, code: string) =>
        res
          .writeHead(status, { "Content-Type": "application/xml" })
          .end(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
      if (refuse) return error(refuse, "AccessDenied");
      if (req.method === "PUT") {
        objects.set(path, { bytes: Buffer.concat(chunks), type: req.headers["content-type"] ?? "" });
        return res.writeHead(200, { ETag: '"x"' }).end();
      }
      const found = objects.get(path);
      if (!found) return error(404, "NoSuchKey");
      res.writeHead(200, { "Content-Type": found.type, "Content-Length": found.bytes.length }).end(found.bytes);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
});
afterAll(() => new Promise((ok) => server.close(ok)));

function useBucket() {
  Object.assign(process.env, {
    S3_BUCKET: "bizmaster-files",
    S3_REGION: "ap-south-1",
    S3_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    S3_ACCESS_KEY_ID: "TESTKEY",
    S3_SECRET_ACCESS_KEY: "test-only-secret",
  });
}

beforeEach(async () => {
  await resetDb();
  objects.clear();
  requests.length = 0;
  refuse = null;
  useBucket();
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const at = (local: string) => new Date(`${local}+05:30`);
const PDF = Buffer.from("%PDF-1.4\n% signed\n");

async function draftProposal() {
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
  return { actor, p };
}

const upload = (actor: Parameters<typeof addDocument>[0], category = 5) =>
  addDocument(
    actor,
    { title: "2026-12-01_LankaTiles_Contract_Signed.pdf", category, docType: "Contract" },
    { name: "Lanka Tiles contract.pdf", bytes: PDF },
  );

describe("E-71 files in the S3 bucket", () => {
  it("DOC-S1 a sent proposal's PDF goes to the bucket; the database keeps its record, not its bytes", async () => {
    const { actor, p } = await draftProposal();
    const sent = await sendProposal(actor, p.id, p.version, at("2026-12-04T10:00:00"));

    const row = await prisma.storedFile.findUniqueOrThrow({ where: { id: sent.fileId }, include: { content: true } });
    expect(row).toMatchObject({
      fileName: "2026-12-04_LankaTiles_Proposal_v1.0.pdf",
      contentType: "application/pdf",
      relatedEntityType: "Proposal",
      relatedEntityId: p.id,
      content: null,
    });
    expect(row.storageKey).toMatch(/^s3:\d{4}-\d{2}\/[0-9a-f]{32}\.pdf$/);

    const object = objects.get(`/bizmaster-files/${row.storageKey.slice(3)}`)!;
    expect(object.type).toBe("application/pdf");
    expect(object.bytes.length).toBe(row.sizeBytes);
    expect(createHash("sha256").update(object.bytes).digest("hex")).toBe(row.sha256);
    expect(requests[0].auth).toMatch(/^AWS4-HMAC-SHA256 Credential=TESTKEY\/\d{8}\/ap-south-1\/s3\/aws4_request/);

    const file = await readStoredFile(actor, sent.fileId);
    expect(file).toMatchObject({ name: "2026-12-04_LankaTiles_Proposal_v1.0.pdf", type: "application/pdf" });
    expect(file.bytes.equals(object.bytes)).toBe(true);
  });

  it("an upload goes to the bucket under a key that names nobody", async () => {
    const { actor } = await userWithActor(["owner"]);
    const d = await upload(actor);
    expect([...objects.keys()].join()).not.toMatch(/lanka|contract/i);
    expect((await readStoredFile(actor, d.fileId!)).bytes.equals(PDF)).toBe(true);
    expect(await prisma.storedFileContent.count()).toBe(0);
  });

  it("DOC-S6 the access check comes first: a refused reader never reaches the bucket", async () => {
    const { actor: owner } = await userWithActor(["owner"]);
    const { actor: sales } = await userWithActor(["sales"]);
    const d = await upload(owner, 3);
    requests.length = 0;
    await expect(readStoredFile(sales, d.fileId!)).rejects.toBeInstanceOf(NotFoundError);
    expect(requests).toEqual([]);
  });

  it("a bucket that refuses the file changes nothing: the proposal stays a draft with no file", async () => {
    const { actor, p } = await draftProposal();
    refuse = 403;
    await expect(sendProposal(actor, p.id, p.version, at("2026-12-04T10:00:00"))).rejects.toBeInstanceOf(StorageError);
    expect(await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({
      status: "draft",
      fileId: null,
      version: p.version,
    });
    expect(await prisma.storedFile.count()).toBe(0);
    expect(await prisma.documentLink.count()).toBe(0);
  });

  it("a save that is rolled back leaves no record of the file", async () => {
    const { actor, p } = await draftProposal();
    await expect(sendProposal(actor, p.id, p.version + 1, at("2026-12-04T10:00:00"))).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(await prisma.storedFile.count()).toBe(0);
  });

  it("a file saved in Postgres before the bucket was set up still downloads from Postgres", async () => {
    const { actor } = await userWithActor(["owner"]);
    process.env.S3_BUCKET = "";
    const d = await upload(actor);
    useBucket();
    expect((await readStoredFile(actor, d.fileId!)).bytes.equals(PDF)).toBe(true);
    expect(requests).toEqual([]);
  });

  it("an object changed in the bucket is refused, and so is a missing one", async () => {
    const { actor } = await userWithActor(["owner"]);
    const d = await upload(actor);
    const [key] = objects.keys();
    objects.set(key, { bytes: Buffer.from("%PDF-1.4\n% forged\n"), type: "application/pdf" });
    await expect(readStoredFile(actor, d.fileId!)).rejects.toThrow(/changed or damaged/);
    objects.clear();
    await expect(readStoredFile(actor, d.fileId!)).rejects.toThrow(/couldn't be read/);
  });

  it("an unfinished setup is an error, never a silent save to Postgres", async () => {
    const { actor } = await userWithActor(["owner"]);
    const d = await upload(actor);
    process.env.S3_SECRET_ACCESS_KEY = "";
    await expect(upload(actor)).rejects.toThrow(/isn't set up completely/);
    expect(await prisma.storedFileContent.count()).toBe(0);
    process.env.S3_BUCKET = "";
    await expect(readStoredFile(actor, d.fileId!)).rejects.toThrow(/isn't set up completely/);
  });
});
