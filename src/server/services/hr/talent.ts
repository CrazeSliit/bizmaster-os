/**
 * Recruitment (HR-03), performance reviews and training (HR-09).
 * An offer needs the Owner's approval — it is a contractual commitment (P-4).
 */
import { z } from "zod";
import { prisma, type Tx } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireHuman } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";
import { requestApproval } from "@/server/services/approvals";
import { myEmployee } from "@/server/services/hr/employees";
import { dec } from "@/lib/money";
import { dateOnly } from "@/lib/periods";

const STAGES = ["applied", "interview", "offer", "hired", "rejected"] as const;
export type CandidateStage = (typeof STAGES)[number];

async function hr(actor: Actor, action: string, entityType: string, entityId?: string) {
  const ctx = { action, entityType, entityId, sensitivity: "hr" as const };
  const user = await requireHuman(actor, ctx);
  await requireArea(actor, "hr", "full", ctx);
  return user;
}

export async function openRole(actor: Actor, input: { title: string; department: string; ownerId?: string }) {
  const user = await hr(actor, "recruitment.open", "Recruitment");
  if (input.title.trim().length < 3 || input.department.trim().length < 2)
    throw new ValidationError("Give the role and its department.");
  return prisma.$transaction(async (tx) => {
    const r = await tx.recruitment.create({
      data: { title: input.title.trim(), department: input.department.trim(), ownerId: input.ownerId || user.userId },
    });
    await writeAudit(tx, { actor, action: "recruitment.open", entityType: "Recruitment", entityId: r.id, after: r });
    return r;
  });
}

export async function setRoleStatus(actor: Actor, id: string, status: "open" | "on_hold" | "closed") {
  await hr(actor, "recruitment.status", "Recruitment", id);
  return prisma.$transaction(async (tx) => {
    const r = await tx.recruitment.update({
      where: { id },
      data: { status, closedAt: status === "closed" ? new Date() : null },
    });
    await writeAudit(tx, {
      actor,
      action: "recruitment.status",
      entityType: "Recruitment",
      entityId: id,
      after: { status },
    });
    return r;
  });
}

export async function addCandidate(
  actor: Actor,
  recruitmentId: string,
  input: { name: string; email?: string; phone?: string; notes?: string },
) {
  await hr(actor, "candidate.add", "Candidate");
  if (input.name.trim().length < 2) throw new ValidationError("Candidate name.", { name: "Required" });
  if (input.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email))
    throw new ValidationError("Check the email.", { email: "Invalid" });
  return prisma.$transaction(async (tx) => {
    const c = await tx.candidate.create({
      data: {
        recruitmentId,
        name: input.name.trim(),
        email: input.email || null,
        phone: input.phone || null,
        notes: input.notes || null,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "candidate.add",
      entityType: "Candidate",
      entityId: c.id,
      sensitivity: "hr",
    });
    return c;
  });
}

/** Moving to "offer" asks the Owner to approve it; "hired" only after that approval. */
export async function moveCandidate(
  actor: Actor,
  id: string,
  stage: CandidateStage,
  input: { offerSummary?: string; monthlyOffer?: string } = {},
  now: Date = new Date(),
) {
  await hr(actor, "candidate.stage", "Candidate", id);
  const c = await prisma.candidate.findUnique({ where: { id }, include: { recruitment: true } });
  if (!c) throw new NotFoundError("Candidate not found.");
  if (!STAGES.includes(stage)) throw new ValidationError("Unknown stage.");
  if (stage === "hired") {
    const approval = c.offerApprovalId
      ? await prisma.approvalRequest.findUnique({ where: { id: c.offerApprovalId } })
      : null;
    if (approval?.status !== "approved")
      throw new ValidationError("The Owner must approve the offer before the candidate is hired.");
  }
  if (stage === "offer") {
    if (!input.offerSummary || input.offerSummary.trim().length < 10)
      throw new ValidationError("Describe the offer (role, start date, terms).", { offerSummary: "Required" });
    if (input.monthlyOffer && !/^\d+(\.\d{1,2})?$/.test(input.monthlyOffer))
      throw new ValidationError("Monthly offer as a plain amount.", { monthlyOffer: "Invalid" });
    const approval = await requestApproval(
      actor,
      {
        type: "contract",
        subjectType: "Candidate",
        subjectId: id,
        title: `Offer: ${c.name} — ${c.recruitment.title}`,
        reason: input.offerSummary.trim(),
        ...(input.monthlyOffer ? { amount: dec(input.monthlyOffer).toFixed(2), currency: "LKR", fxRate: "1" } : {}),
      },
      now,
    );
    return prisma.$transaction(async (tx) => {
      const u = await tx.candidate.update({ where: { id }, data: { stage: "offer", offerApprovalId: approval.id } });
      await writeAudit(tx, {
        actor,
        action: "candidate.offer",
        entityType: "Candidate",
        entityId: id,
        sensitivity: "hr",
        meta: { approvalId: approval.id },
      });
      return u;
    });
  }
  return prisma.$transaction(async (tx) => {
    const u = await tx.candidate.update({ where: { id }, data: { stage } });
    if (stage === "hired")
      await tx.recruitment.update({ where: { id: c.recruitmentId }, data: { status: "closed", closedAt: now } });
    await writeAudit(tx, {
      actor,
      action: "candidate.stage",
      entityType: "Candidate",
      entityId: id,
      sensitivity: "hr",
      meta: { stage },
    });
    return u;
  });
}

export async function applyOfferDecision(tx: Tx, candidateId: string, approved: boolean) {
  const c = await tx.candidate.findUnique({ where: { id: candidateId } });
  if (!c || c.stage !== "offer") return;
  if (!approved)
    await tx.candidate.update({
      where: { id: candidateId },
      data: { stage: "interview", notes: [c.notes, "Offer not approved by the Owner."].filter(Boolean).join("\n") },
    });
}

export async function listRecruitment(actor: Actor) {
  await requireArea(actor, "hr", "full", { action: "recruitment.list", entityType: "Recruitment", sensitivity: "hr" });
  return prisma.recruitment.findMany({
    include: { candidates: { orderBy: { createdAt: "asc" } }, owner: { select: { name: true } } },
    orderBy: [{ status: "asc" }, { openedAt: "desc" }],
  });
}

export const reviewInput = z.object({
  cycle: z.string().regex(/^\d{4}-(H1|H2|Q[1-4])$/, "Cycle like 2026-H2"),
  rating: z.number().int().min(1).max(5),
  goals: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(4000).optional(),
});

/** HR or the employee's manager writes a review. */
export async function addReview(actor: Actor, employeeId: string, raw: z.input<typeof reviewInput>) {
  const user = await requireHuman(actor, {
    action: "review.add",
    entityType: "PerformanceReview",
    entityId: employeeId,
    sensitivity: "hr",
  });
  const e = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!e) throw new NotFoundError("Employee not found.");
  const me = await myEmployee(user);
  if (user.access.hr !== "full" && (!me || e.managerId !== me.id))
    throw new ForbiddenError("HR or the manager writes performance reviews.");
  const p = reviewInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues[0]?.message ?? "Invalid review");
  return prisma.$transaction(async (tx) => {
    const r = await tx.performanceReview.create({
      data: {
        employeeId,
        ...p.data,
        goals: p.data.goals || null,
        notes: p.data.notes || null,
        reviewerId: user.userId,
      },
    });
    await writeAudit(tx, {
      actor,
      action: "review.add",
      entityType: "PerformanceReview",
      entityId: r.id,
      sensitivity: "hr",
      meta: { cycle: r.cycle },
    });
    return r;
  });
}

export async function addTraining(
  actor: Actor,
  employeeId: string,
  input: { course: string; provider?: string; date: string; cost?: string; certificateUrl?: string },
) {
  await hr(actor, "training.add", "Training", employeeId);
  if (input.course.trim().length < 3) throw new ValidationError("Name the course.", { course: "Required" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ValidationError("Pick the date.", { date: "Invalid" });
  if (input.cost && !/^\d+(\.\d{1,2})?$/.test(input.cost))
    throw new ValidationError("Cost as a plain amount.", { cost: "Invalid" });
  if (input.certificateUrl && !/^https?:\/\//.test(input.certificateUrl))
    throw new ValidationError("Use a full link for the certificate.", { certificateUrl: "Invalid" });
  return prisma.$transaction(async (tx) => {
    const t = await tx.training.create({
      data: {
        employeeId,
        course: input.course.trim(),
        provider: input.provider || null,
        date: dateOnly(input.date),
        cost: input.cost ? dec(input.cost) : null,
        certificateUrl: input.certificateUrl || null,
      },
    });
    await writeAudit(tx, { actor, action: "training.add", entityType: "Training", entityId: t.id, sensitivity: "hr" });
    return t;
  });
}
