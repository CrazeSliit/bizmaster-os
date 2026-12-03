/**
 * Sales teams (v1.1 guide 16I): a name, a lead and members; a person is in one team at most.
 * Leading a team opens the Business tab for it (E-61), so changing teams is an access change:
 * Owner only, with a fresh 2FA step-up, audited — the same rule as changing roles.
 */
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { emitEvent } from "@/server/events/outbox";
import { ConflictError, NotFoundError, ValidationError } from "@/server/errors";
import { requireArea, requireOwner, requireStepUp } from "@/server/policies/access";
import type { Actor } from "@/server/policies/actor";

const ENTITY = "SalesTeam";
const SALES_ROLES = ["sales", "owner", "admin_ops"];

export const salesTeamInput = z.object({
  name: z.string().trim().min(2, "Name the team").max(80),
  leadId: z.string().min(1, "Choose the team lead"),
  memberIds: z.array(z.string().min(1)).max(100),
  active: z.boolean().default(true),
});

export async function listSalesTeams(actor: Actor) {
  await requireArea(actor, "admin", "limited", { action: "sales_team.list", entityType: ENTITY });
  const [teams, people] = await Promise.all([
    prisma.salesTeam.findMany({
      orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }],
      include: { members: { select: { id: true } } },
    }),
    prisma.user.findMany({
      where: { status: "active", roles: { some: { role: { key: { in: SALES_ROLES } } } } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, salesTeamId: true },
    }),
  ]);
  return { teams: teams.map(({ members, ...t }) => ({ ...t, memberIds: members.map((m) => m.id) })), people };
}

export async function saveSalesTeam(
  actor: Actor,
  raw: z.input<typeof salesTeamInput>,
  existing?: { id: string; version: number },
  now: Date = new Date(),
) {
  const owner = await requireOwner(actor, { action: "sales_team.save", entityType: ENTITY, entityId: existing?.id });
  requireStepUp(owner, now);
  const p = salesTeamInput.safeParse(raw);
  if (!p.success)
    throw new ValidationError(
      p.error.issues[0]?.message ?? "Invalid team",
      Object.fromEntries(p.error.issues.map((i) => [i.path.join(".") || "_", i.message])),
    );
  const { name, leadId, active } = p.data;
  // The lead is always in the team; a closed team has nobody in it.
  const memberIds = active ? [...new Set([leadId, ...p.data.memberIds])] : [];
  const wanted = [...new Set([leadId, ...memberIds])];
  const people = await prisma.user.findMany({
    where: { id: { in: wanted }, status: "active", roles: { some: { role: { key: { in: SALES_ROLES } } } } },
    select: { id: true },
  });
  if (people.length !== wanted.length)
    throw new ValidationError("Team members must be active users with the Sales role.", {
      memberIds: "Check the members",
    });

  try {
    return await prisma.$transaction(async (tx) => {
      const before = existing
        ? await tx.salesTeam.findUnique({ where: { id: existing.id }, include: { members: { select: { id: true } } } })
        : null;
      if (existing && !before) throw new NotFoundError("Team not found.");
      let id = existing?.id ?? "";
      if (existing) {
        const res = await tx.salesTeam.updateMany({
          where: { id, version: existing.version },
          data: { name, leadId, active, version: { increment: 1 } },
        });
        if (res.count === 0) throw new ConflictError();
      } else {
        id = (await tx.salesTeam.create({ data: { name, leadId, active, sortOrder: await tx.salesTeam.count() } })).id;
      }
      await tx.user.updateMany({ where: { salesTeamId: id, id: { notIn: memberIds } }, data: { salesTeamId: null } });
      if (memberIds.length) await tx.user.updateMany({ where: { id: { in: memberIds } }, data: { salesTeamId: id } });
      await writeAudit(tx, {
        actor,
        action: "sales_team.save",
        entityType: ENTITY,
        entityId: id,
        before: before
          ? {
              name: before.name,
              leadId: before.leadId,
              active: before.active,
              memberIds: before.members.map((m) => m.id),
            }
          : undefined,
        after: { name, leadId, active, memberIds },
      });
      await emitEvent(tx, {
        type: "sales_team.saved",
        entityType: ENTITY,
        entityId: id,
        actor,
        payload: { leadId, memberIds },
      });
      return id;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new ValidationError("Another team already has this name.", { name: "Already used" });
    throw e;
  }
}
