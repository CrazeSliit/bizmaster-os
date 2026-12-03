/** Ch.08 Documents & SOPs: DOC-01/02/03/05/06, DOC-S2, DOC-S4, DOC-S5, DOC-S6. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import {
  acknowledgeSop,
  addDocument,
  createSop,
  folderMap,
  listDocuments,
  provisionFolders,
  reviseSop,
  runNamingScan,
  runSopReviews,
  setSopStatus,
} from "@/server/services/documents";
import { readStoredFile } from "@/server/services/files";
import { resetDb, userWithActor } from "./helpers";

beforeEach(resetDb);

const at = (local: string) => new Date(`${local}+05:30`);
const PDF = { name: "contract final.pdf", bytes: Buffer.from("%PDF-1.4\n% contract\n") };

describe("DOC-01 / DOC-03 folder structure", () => {
  it("provisions the 12 folders with owners once; pressing again adds nothing; Drive sync waits in the queue", async () => {
    const { actor: admin } = await userWithActor(["admin_ops"]);
    await userWithActor(["finance"]);
    const first = await provisionFolders(admin);
    expect(first.created).toBe(12 + 48);
    expect(first.driveConnected).toBe(false);
    expect((await provisionFolders(admin)).created).toBe(0);
    const map = await folderMap(admin);
    expect(map.folders.map((f) => f.n)).not.toContain(3);
    expect(map.folders.find((f) => f.n === 2)?.owner).not.toBeNull();
    expect(map.queued).toBe(60);
  });
});

describe("DOC-02 / DOC-S2 naming", () => {
  it("refuses 'contract final.pdf' and suggests a compliant name; accepts the compliant one, queued for Drive (DOC-S5)", async () => {
    const { actor } = await userWithActor(["admin_ops"]);
    const now = at("2026-12-10T10:00:00");
    try {
      await addDocument(actor, { title: "contract final.pdf", category: 10, docType: "Contract" }, PDF, now);
      throw new Error("expected refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors?.title).toMatch(/^2026-12-10_\w+_Contract_v1\.0\.pdf$/);
    }
    const d = await addDocument(
      actor,
      { title: "2026-12-10_VendorX_Contract_Signed.pdf", category: 10, docType: "Contract" },
      PDF,
      now,
    );
    expect(d.syncStatus).toBe("queued");
    expect((await listDocuments(actor, { q: "VendorX" })).length).toBe(1);
  });

  it("the nightly scan flags names that slipped through and tells the folder owner", async () => {
    const { actor, user } = await userWithActor(["admin_ops"]);
    await provisionFolders(actor);
    await prisma.documentLink.create({
      data: { title: "final_final2.pdf", category: 5, docType: "Other", ownerId: user.id },
    });
    expect((await runNamingScan()).flagged).toBe(1);
    expect((await runNamingScan()).flagged).toBe(0);
    expect(await prisma.notification.count({ where: { title: "Files to rename" } })).toBe(1);
  });
});

describe("DOC-S6 HR documents stay with HR", () => {
  it("a non-HR user can't file into, list or download from 03 HR", async () => {
    const { actor: hr } = await userWithActor(["hr"]);
    const { actor: sales } = await userWithActor(["sales"]);
    const { actor: finance } = await userWithActor(["finance"]);
    const d = await addDocument(
      hr,
      { title: "2026-12-01_KasunFernando_Contract_Signed.pdf", category: 3, docType: "Contract" },
      PDF,
    );
    await expect(
      addDocument(sales, { title: "2026-12-01_Someone_Contract_Signed.pdf", category: 3, docType: "Contract" }, PDF),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await listDocuments(sales, {})).toHaveLength(0);
    expect(await listDocuments(sales, { category: 3 })).toHaveLength(0);
    await expect(readStoredFile(sales, d.fileId!)).rejects.toBeInstanceOf(NotFoundError);
    // Finance's limited HR access (payroll amounts) doesn't open employee files either.
    await expect(readStoredFile(finance, d.fileId!)).rejects.toBeInstanceOf(NotFoundError);
    expect((await readStoredFile(hr, d.fileId!)).name).toBe("contract final.pdf");
  });
});

describe("DOC-05 / DOC-S4 SOPs", () => {
  it("reading acknowledgements per version; a passed review date gives the owner a task", async () => {
    const { actor: owner, user } = await userWithActor(["owner"]);
    const { actor: staff, user: staffUser } = await userWithActor(["project_team"]);
    const emp = await prisma.employee.create({
      data: {
        empNo: "EMP-2026-0001",
        fullName: "Kasun",
        jobTitle: "Dev",
        department: "Delivery",
        joinDate: new Date("2026-12-01T00:00:00Z"),
        userId: staffUser.id,
      },
    });
    await prisma.task.create({
      data: {
        title: "Read the SOPs",
        ownerId: staffUser.id,
        dueAt: new Date(),
        sourceKey: `employee:${emp.id}:onboarding:sops`,
        source: "hr",
      },
    });
    const sop = await createSop(
      owner,
      { title: "Lead handling", ownerId: user.id, content: "1. Own every lead.", reviewDueAt: "2026-12-05" },
      at("2026-12-01T10:00:00"),
    );
    await expect(acknowledgeSop(staff, sop.id)).rejects.toBeInstanceOf(NotFoundError);
    await setSopStatus(owner, sop.id, "published");
    expect((await acknowledgeSop(staff, sop.id)).allRead).toBe(true);
    expect(
      (await prisma.task.findFirstOrThrow({ where: { sourceKey: `employee:${emp.id}:onboarding:sops` } })).status,
    ).toBe("done");
    expect((await runSopReviews(at("2026-12-04T07:10:00"))).tasks).toBe(0);
    expect((await runSopReviews(at("2026-12-05T07:10:00"))).tasks).toBe(1);
    expect((await runSopReviews(at("2026-12-06T07:10:00"))).tasks).toBe(0);
    const s = await prisma.sop.findUniqueOrThrow({ where: { id: sop.id } });
    const v2 = await reviseSop(
      owner,
      sop.id,
      { content: "1. Own every lead.\n2. Call within a day.", kind: "minor", version: s.version },
      at("2026-12-06T10:00:00"),
    );
    expect(v2.revision).toBe("1.1");
    expect(v2.reviewDueAt.toISOString().slice(0, 10)).toBe("2027-12-06");
    expect(
      await prisma.task.count({ where: { relatedEntityType: "Sop", relatedEntityId: sop.id, status: "open" } }),
    ).toBe(0);
  });
});
