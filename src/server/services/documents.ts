/**
 * Documents & SOPs (DOC-01..06, DOC-S2, DOC-S4, DOC-S5, DOC-S6).
 *
 *  • the app stores links and metadata only — Drive holds the files (P-1, DOC-04)
 *  • DOC-01: the 12-folder map is provisioned idempotently; each folder has one owner (DOC-03).
 *    Until a Google service account is configured the folders and uploads wait in
 *    the sync queue ("Syncing to Drive") — nothing is lost (DOC-S5)
 *  • DOC-02: every name follows YYYY-MM-DD_Client_DocType_v1.0; a non-compliant
 *    name is refused with a suggested one (DOC-S2); a nightly scan flags stragglers
 *  • DOC-S6: Finance and HR folders are closed to people without that area — the
 *    app checks before it hands out a link
 *  • SOPs: owner, version, yearly review (task to the owner when due, DOC-S4),
 *    reading acknowledgements for new hires
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { hasArea, requireArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { documentScope } from "@/server/policies/document-scope";
import type { Area } from "@/server/policies/matrix";
import { loadCalendar } from "@/server/services/calendar";
import { saveUpload } from "@/server/services/files";
import { notify } from "@/server/services/notifications";
import { createSystemTask } from "@/server/services/tasks";
import { TIME_ZONE } from "@/config/brand";
import { checkName, suggestName } from "@/lib/naming";
import { dateOnly } from "@/lib/periods";
import { addDaysToKey, addWorkingDays, toDateKey } from "@/lib/workdays";

/** DOC-01: the shared drive structure. */
export const DRIVE_FOLDERS: { n: number; name: string; subfolders: string[]; area: Area; ownerRole: string }[] = [
  {
    n: 1,
    name: "01 Company & Legal",
    subfolders: ["Registration", "Legal", "Policies", "Board & management docs"],
    area: "docs",
    ownerRole: "owner",
  },
  {
    n: 2,
    name: "02 Finance",
    subfolders: ["Invoices", "Expenses", "Bank", "Tax", "Reports"],
    area: "finance",
    ownerRole: "finance",
  },
  {
    n: 3,
    name: "03 HR",
    subfolders: ["Employee files", "Contracts", "Payroll records", "Policies"],
    area: "hr",
    ownerRole: "hr",
  },
  {
    n: 4,
    name: "04 Sales",
    subfolders: ["Proposals", "Quotations", "Sales material", "Templates"],
    area: "docs",
    ownerRole: "sales",
  },
  {
    n: 5,
    name: "05 Clients",
    subfolders: ["Master documents", "Contracts", "Approvals", "Service history"],
    area: "docs",
    ownerRole: "admin_ops",
  },
  {
    n: 6,
    name: "06 Projects",
    subfolders: ["Plans", "Requirements", "Deliverables", "Handover"],
    area: "docs",
    ownerRole: "admin_ops",
  },
  {
    n: 7,
    name: "07 Marketing",
    subfolders: ["Brand assets", "Campaigns", "Content", "Creative"],
    area: "docs",
    ownerRole: "sales",
  },
  {
    n: 8,
    name: "08 BIZny",
    subfolders: ["Product docs", "AI agent materials", "Demos", "Operations"],
    area: "docs",
    ownerRole: "owner",
  },
  {
    n: 9,
    name: "09 Vendors & Suppliers",
    subfolders: ["Records", "Contracts", "Invoices", "Renewals"],
    area: "docs",
    ownerRole: "admin_ops",
  },
  {
    n: 10,
    name: "10 Contracts",
    subfolders: ["Client contracts", "Supplier contracts", "NDAs", "Service agreements"],
    area: "docs",
    ownerRole: "owner",
  },
  {
    n: 11,
    name: "11 Assets",
    subfolders: ["Equipment", "Warranty", "Assignments"],
    area: "docs",
    ownerRole: "admin_ops",
  },
  {
    n: 12,
    name: "12 SOPs & Management",
    subfolders: ["SOPs", "Management reports", "Strategy", "Meeting records"],
    area: "docs",
    ownerRole: "owner",
  },
];
export const DOC_TYPES = [
  "Contract",
  "Proposal",
  "Quotation",
  "Invoice",
  "Receipt",
  "Policy",
  "Report",
  "Plan",
  "Requirements",
  "Deliverable",
  "Handover",
  "Minutes",
  "Agreement",
  "NDA",
  "Other",
] as const;

/**
 * DOC-S1: a document the system generated is filed in its DOC-01 folder, with a
 * shortcut in the client's folder (05 Clients/<Client>). Both are queued for
 * Drive until the Google integration is configured (E-38).
 */
export async function fileGeneratedDocument(
  tx: Tx,
  doc: {
    title: string;
    category: number;
    docType: string;
    fileId: string;
    ownerId: string;
    revision?: string;
    linkedEntityType: string;
    linkedEntityId: string;
  },
  client?: { companyId: string },
) {
  const main = await tx.documentLink.create({
    data: {
      ...doc,
      revision: doc.revision ?? null,
      namingCompliant: checkName(doc.title).compliant,
      syncStatus: "queued",
    },
  });
  if (client) {
    await tx.documentLink.create({
      data: {
        title: doc.title,
        category: 5,
        docType: "Shortcut",
        fileId: doc.fileId,
        ownerId: doc.ownerId,
        revision: doc.revision ?? null,
        linkedEntityType: "Company",
        linkedEntityId: client.companyId,
        namingCompliant: main.namingCompliant,
        syncStatus: "queued",
      },
    });
  }
  return main;
}

export function driveConnected(): boolean {
  return !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON && !!process.env.GOOGLE_SHARED_DRIVE_ID;
}

/** DOC-S6: which folder categories this person may open. */
export function allowedCategories(user: UserActor): number[] {
  return DRIVE_FOLDERS.filter((f) =>
    f.area === "docs" ? hasArea(user, "docs", "limited") : hasArea(user, f.area, f.area === "hr" ? "full" : "limited"),
  ).map((f) => f.n);
}

async function docsUser(actor: Actor, action: string, min: "limited" | "full" = "limited") {
  const ctx = { action, entityType: "DocumentLink" };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "docs", min, ctx);
  return user;
}

/** DOC-01: create the folder map and give each top folder an owner — safe to press twice. */
export async function provisionFolders(actor: Actor) {
  const user = await docsUser(actor, "docs.provision", "full");
  let created = 0;
  await prisma.$transaction(async (tx) => {
    for (const f of DRIVE_FOLDERS) {
      const owner =
        (await tx.user.findFirst({
          where: { status: "active", roles: { some: { role: { key: f.ownerRole } } } },
          orderBy: { createdAt: "asc" },
        })) ?? (await tx.user.findUniqueOrThrow({ where: { id: user.userId } }));
      await tx.folderOwner.upsert({
        where: { folderKey: f.name },
        create: { folderKey: f.name, ownerId: owner.id },
        update: {},
      });
      for (const title of [f.name, ...f.subfolders.map((s) => `${f.name}/${s}`)]) {
        const exists = await tx.documentLink.findFirst({ where: { docType: "folder", title, linkedEntityType: null } });
        if (exists) continue;
        await tx.documentLink.create({
          data: { title, category: f.n, docType: "folder", ownerId: owner.id, syncStatus: "queued" },
        });
        created++;
      }
    }
    await writeAudit(tx, { actor, action: "docs.provision", entityType: "DocumentLink", meta: { created } });
  });
  return { created, driveConnected: driveConnected() };
}

export async function setFolderOwner(actor: Actor, folderKey: string, ownerId: string) {
  await docsUser(actor, "docs.folder_owner", "full");
  if (!DRIVE_FOLDERS.some((f) => f.name === folderKey)) throw new ValidationError("Unknown folder.");
  const u = await prisma.user.findFirst({ where: { id: ownerId, status: "active" } });
  if (!u) throw new ValidationError("Choose an active user.");
  return prisma.$transaction(async (tx) => {
    const r = await tx.folderOwner.upsert({
      where: { folderKey },
      create: { folderKey, ownerId },
      update: { ownerId },
    });
    await writeAudit(tx, {
      actor,
      action: "docs.folder_owner",
      entityType: "FolderOwner",
      entityId: folderKey,
      after: { ownerId },
    });
    return r;
  });
}

export const documentInput = z.object({
  title: z.string().trim().min(5, "File name").max(200),
  category: z.number().int().min(1).max(12),
  docType: z.enum(DOC_TYPES),
  url: z.string().trim().url("Use a full link").optional().or(z.literal("")),
  revision: z.string().trim().max(20).optional(),
  linkedEntityType: z.string().trim().max(40).optional(),
  linkedEntityId: z.string().trim().max(40).optional(),
});

/**
 * Record a document (link or upload). DOC-02 / DOC-S2: a non-compliant name is
 * refused and a compliant one suggested — nothing is saved until the name is right.
 */
export async function addDocument(
  actor: Actor,
  raw: z.input<typeof documentInput>,
  file: { name: string; bytes: Buffer } | null,
  now: Date = new Date(),
) {
  const user = await docsUser(actor, "docs.add");
  const p = documentInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid document");
  const v = p.data;
  if (!allowedCategories(user).includes(v.category)) throw new ForbiddenError("You can't file into that folder.");
  if (!file && !v.url) throw new ValidationError("Attach the file or paste its Drive link.", { file: "Required" });
  const check = checkName(v.title);
  if (!check.compliant) {
    const suggestion = suggestName(file?.name ?? v.title, {
      date: toDateKey(now, TIME_ZONE),
      party: v.linkedEntityType ? v.title.split(/[_\s]/)[0] || "BIZmaster" : "BIZmaster",
      docType: v.docType,
      version: v.revision,
    });
    throw new ValidationError(`${check.problems.join(" ")} Suggested: ${suggestion}`, { title: suggestion });
  }
  return prisma.$transaction(async (tx) => {
    const created = await tx.documentLink.create({
      data: {
        title: v.title,
        category: v.category,
        docType: v.docType,
        url: v.url || null,
        ownerId: user.userId,
        revision: v.revision || null,
        linkedEntityType: v.linkedEntityType || null,
        linkedEntityId: v.linkedEntityId || null,
        namingCompliant: true,
        syncStatus: file ? "queued" : "linked",
      },
    });
    // The upload belongs to the document itself, so downloads follow its folder's access (DOC-S6).
    const d = file
      ? await tx.documentLink.update({
          where: { id: created.id },
          data: { fileId: await saveUpload(tx, user, file, { entityType: "DocumentLink", entityId: created.id }) },
        })
      : created;
    await writeAudit(tx, {
      actor,
      action: "docs.add",
      entityType: "DocumentLink",
      entityId: d.id,
      after: { title: d.title, category: d.category, upload: !!file },
    });
    return d;
  });
}

export async function listDocuments(
  actor: Actor,
  filter: {
    q?: string;
    category?: number;
    docType?: string;
    from?: string;
    to?: string;
    entityType?: string;
    entityId?: string;
  } = {},
) {
  const user = await requireHuman(actor, { action: "docs.list", entityType: "DocumentLink" });
  const allowed = allowedCategories(user);
  const q = filter.q?.trim();
  const where: Prisma.DocumentLinkWhereInput = {
    AND: await documentScope(user),
    docType: { not: "folder" },
    category: filter.category ? (allowed.includes(filter.category) ? filter.category : -1) : { in: allowed },
    ...(filter.docType ? { docType: filter.docType } : {}),
    ...(filter.entityType && filter.entityId
      ? { linkedEntityType: filter.entityType, linkedEntityId: filter.entityId }
      : {}),
    ...(filter.from || filter.to
      ? {
          createdAt: {
            ...(filter.from ? { gte: dateOnly(filter.from) } : {}),
            ...(filter.to ? { lt: dateOnly(addDaysToKey(filter.to, 1)) } : {}),
          },
        }
      : {}),
    ...(q ? { title: { contains: q, mode: "insensitive" } } : {}),
  };
  return prisma.documentLink.findMany({
    where,
    include: { owner: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
}

export async function folderMap(actor: Actor) {
  const user = await requireHuman(actor, { action: "docs.folders", entityType: "DocumentLink" });
  const allowed = allowedCategories(user);
  const [owners, folders, queued, flagged] = await Promise.all([
    prisma.folderOwner.findMany({ include: { owner: { select: { id: true, name: true } } } }),
    prisma.documentLink.findMany({
      where: { docType: "folder", linkedEntityType: null },
      select: { title: true, syncStatus: true },
    }),
    prisma.documentLink.count({ where: { syncStatus: "queued" } }),
    prisma.documentLink.count({ where: { namingCompliant: false } }),
  ]);
  return {
    driveConnected: driveConnected(),
    provisioned: folders.length > 0,
    queued,
    flagged,
    folders: DRIVE_FOLDERS.filter((f) => allowed.includes(f.n)).map((f) => ({
      ...f,
      owner: owners.find((o) => o.folderKey === f.name)?.owner ?? null,
      status: folders.find((x) => x.title === f.name)?.syncStatus ?? null,
    })),
  };
}

/** DOC-02 nightly scan: flag names that break the convention and tell the folder owner. */
export async function runNamingScan(now: Date = new Date()): Promise<{ flagged: number }> {
  const docs = await prisma.documentLink.findMany({ where: { docType: { not: "folder" }, namingCompliant: true } });
  const bad = docs.filter((d) => !checkName(d.title).compliant);
  if (!bad.length) return { flagged: 0 };
  const owners = await prisma.folderOwner.findMany();
  await prisma.$transaction(async (tx) => {
    await tx.documentLink.updateMany({ where: { id: { in: bad.map((b) => b.id) } }, data: { namingCompliant: false } });
    const byCategory = new Map<number, number>();
    for (const b of bad) byCategory.set(b.category, (byCategory.get(b.category) ?? 0) + 1);
    for (const [cat, n] of byCategory) {
      const folder = DRIVE_FOLDERS.find((f) => f.n === cat);
      const owner = owners.find((o) => o.folderKey === folder?.name);
      if (owner)
        await notify(
          tx,
          {
            userId: owner.ownerId,
            type: "task.assigned",
            title: "Files to rename",
            body: `${n} file(s) in ${folder?.name} break the naming convention (YYYY-MM-DD_Client_DocType_v1.0).`,
            link: `/docs?flagged=1&category=${cat}`,
          },
          now,
        );
    }
    await writeAudit(tx, {
      actor: null,
      action: "docs.naming_scan",
      entityType: "DocumentLink",
      meta: { flagged: bad.length },
    });
  });
  return { flagged: bad.length };
}

// ─── SOPs (DOC-05) ───────────────────────────────────────────────────────────

export const sopInput = z.object({
  title: z.string().trim().min(3).max(160),
  ownerId: z.string().min(1, "Choose an owner"),
  content: z.string().trim().max(20000).optional(),
  url: z.string().trim().url().optional().or(z.literal("")),
  linkedProcessKey: z.string().trim().max(60).optional(),
  reviewDueAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

async function sopEditor(actor: Actor, action: string, id?: string) {
  const ctx = { action, entityType: "Sop", entityId: id };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "docs", "full", ctx);
  return user;
}

export async function createSop(actor: Actor, raw: z.input<typeof sopInput>, now: Date = new Date()) {
  await sopEditor(actor, "sop.create");
  const p = sopInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid SOP");
  if (!p.data.content && !p.data.url)
    throw new ValidationError("Write the steps or link the SOP document.", { content: "Required" });
  const review = p.data.reviewDueAt ?? addDaysToKey(toDateKey(now, TIME_ZONE), 365);
  return prisma.$transaction(async (tx) => {
    const s = await tx.sop.create({
      data: {
        title: p.data.title,
        ownerId: p.data.ownerId,
        content: p.data.content || null,
        url: p.data.url || null,
        linkedProcessKey: p.data.linkedProcessKey || null,
        reviewDueAt: dateOnly(review),
        status: "draft",
      },
    });
    await writeAudit(tx, { actor, action: "sop.create", entityType: "Sop", entityId: s.id, after: { title: s.title } });
    return s;
  });
}

/** A new version bumps the revision (minor or major), resets the yearly review and asks for fresh acknowledgements. */
export async function reviseSop(
  actor: Actor,
  id: string,
  input: { content?: string; url?: string; kind: "minor" | "major"; version: number },
  now: Date = new Date(),
) {
  const user = await sopEditor(actor, "sop.revise", id);
  const s = await prisma.sop.findUnique({ where: { id } });
  if (!s) throw new NotFoundError("SOP not found.");
  if (s.ownerId !== user.userId && !user.isOwner && user.access.docs !== "full") throw new ForbiddenError();
  const [maj, min] = s.revision.split(".").map(Number);
  const revision = input.kind === "major" ? `${maj + 1}.0` : `${maj}.${min + 1}`;
  return prisma.$transaction(async (tx) => {
    const res = await tx.sop.updateMany({
      where: { id, version: input.version },
      data: {
        revision,
        content: input.content ?? s.content,
        url: input.url ?? s.url,
        reviewDueAt: dateOnly(addDaysToKey(toDateKey(now, TIME_ZONE), 365)),
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ValidationError("This SOP changed — reload and try again.");
    await tx.task.updateMany({
      where: { relatedEntityType: "Sop", relatedEntityId: id, status: { in: ["open", "in_progress"] } },
      data: { status: "done", completedAt: now },
    });
    await writeAudit(tx, {
      actor,
      action: "sop.revise",
      entityType: "Sop",
      entityId: id,
      before: { revision: s.revision },
      after: { revision },
    });
    return tx.sop.findUniqueOrThrow({ where: { id } });
  });
}

export async function setSopStatus(actor: Actor, id: string, status: "published" | "retired") {
  await sopEditor(actor, "sop.status", id);
  return prisma.$transaction(async (tx) => {
    const s = await tx.sop.update({ where: { id }, data: { status, version: { increment: 1 } } });
    await writeAudit(tx, { actor, action: `sop.${status}`, entityType: "Sop", entityId: id });
    return s;
  });
}

/** DOC-05: I read it. Closes the new-hire "read the SOPs" task once every published SOP is acknowledged. */
export async function acknowledgeSop(actor: Actor, id: string, now: Date = new Date()) {
  const user = await requireHuman(actor, { action: "sop.acknowledge", entityType: "Sop", entityId: id });
  const s = await prisma.sop.findUnique({ where: { id } });
  if (!s || s.status !== "published") throw new NotFoundError("Only a published SOP can be acknowledged.");
  return prisma.$transaction(async (tx) => {
    await tx.sopAcknowledgement.upsert({
      where: { sopId_userId_revision: { sopId: id, userId: user.userId, revision: s.revision } },
      create: { sopId: id, userId: user.userId, revision: s.revision },
      update: {},
    });
    const published = await tx.sop.findMany({ where: { status: "published" }, select: { id: true, revision: true } });
    const mine = await tx.sopAcknowledgement.findMany({ where: { userId: user.userId } });
    const all = published.every((p) => mine.some((a) => a.sopId === p.id && a.revision === p.revision));
    if (all) {
      const emp = await tx.employee.findUnique({ where: { userId: user.userId } });
      if (emp)
        await tx.task.updateMany({
          where: { sourceKey: `employee:${emp.id}:onboarding:sops`, status: { in: ["open", "in_progress"] } },
          data: { status: "done", completedAt: now },
        });
    }
    await writeAudit(tx, {
      actor,
      action: "sop.acknowledge",
      entityType: "Sop",
      entityId: id,
      meta: { revision: s.revision },
    });
    return { allRead: all };
  });
}

export async function listSops(actor: Actor) {
  const user = await requireHuman(actor, { action: "sop.list", entityType: "Sop" });
  const full = hasArea(user, "docs", "full");
  const rows = await prisma.sop.findMany({
    where: full ? {} : { status: "published" },
    include: { owner: { select: { id: true, name: true } } },
    orderBy: [{ status: "asc" }, { title: "asc" }],
  });
  const acks = await prisma.sopAcknowledgement.findMany({ where: { userId: user.userId } });
  const counts = await prisma.sopAcknowledgement.groupBy({ by: ["sopId", "revision"], _count: { _all: true } });
  return rows.map((s) => ({
    ...s,
    readByMe: acks.some((a) => a.sopId === s.id && a.revision === s.revision),
    readers: counts.find((c) => c.sopId === s.id && c.revision === s.revision)?._count._all ?? 0,
  }));
}

/** DOC-S4: a review date that passes gives the SOP owner a task. */
export async function runSopReviews(now: Date = new Date()): Promise<{ tasks: number }> {
  const today = toDateKey(now, TIME_ZONE);
  const due = await prisma.sop.findMany({
    where: { status: { not: "retired" }, reviewDueAt: { lte: dateOnly(today) } },
  });
  if (!due.length) return { tasks: 0 };
  const cal = await loadCalendar();
  let tasks = 0;
  await prisma.$transaction(async (tx) => {
    for (const s of due) {
      const t = await createSystemTask(tx, {
        sourceKey: `sop:${s.id}:review:${s.reviewDueAt.toISOString().slice(0, 10)}:${s.revision}`,
        source: "docs",
        title: `Review the SOP "${s.title}" (v${s.revision}) — its yearly review is due`,
        ownerId: s.ownerId,
        dueAt: addWorkingDays(now, 5, cal),
        relatedEntityType: "Sop",
        relatedEntityId: s.id,
        link: `/docs/sops?focus=${s.id}`,
      });
      if (t) tasks++;
    }
  });
  return { tasks };
}
