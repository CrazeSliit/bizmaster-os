/** Shared Command Centre filters (16A): the period, and team / member on the sales tabs. */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError, ValidationError } from "@/server/errors";
import type { TabScope } from "@/server/policies/command";
import { getSetting } from "@/server/services/settings";
import { resolveRange, type DashboardRange, type RangeInput } from "@/lib/command";

export interface CommandFilters extends RangeInput {
  teamId?: string;
  memberId?: string;
  /** Sales: one service-catalogue item. */
  productId?: string;
  /** Sales: only the lines one partner delivers. */
  partnerId?: string;
  /** The card that filters the list: a pipeline stage, project state, renewal window or expense status. */
  state?: string;
}

export async function rangeFor(f: RangeInput, now: Date): Promise<{ range: DashboardRange; startMonth: number }> {
  const { financialYearStartMonth: startMonth } = await getSetting(prisma, "command.dashboard");
  try {
    return { range: resolveRange(f, now, startMonth), startMonth };
  } catch (e) {
    throw new ValidationError(e instanceof Error ? e.message : "Unknown period.");
  }
}

/**
 * The salespeople a sales tab covers. A team lead's own teams are the outer limit: asking for
 * another team or a person outside them is refused and audited, not silently emptied.
 */
export async function salesPeople(
  scope: TabScope,
  f: Pick<CommandFilters, "teamId" | "memberId">,
): Promise<Prisma.UserWhereInput> {
  const deny = async (what: string): Promise<never> => {
    await writeAudit(prisma, {
      actor: scope.user,
      action: "command.tab",
      entityType: "Dashboard",
      entityId: "business",
      outcome: "denied",
      meta: { reason: `${what} outside own teams` },
    });
    throw new ForbiddenError("You can only see your own teams.");
  };
  const where: Prisma.UserWhereInput = {};
  if (scope.teamIds) where.salesTeamId = { in: scope.teamIds };
  if (f.teamId) {
    if (scope.teamIds && !scope.teamIds.includes(f.teamId)) return deny("team");
    where.salesTeamId = f.teamId;
  }
  if (f.memberId) {
    if (
      scope.teamIds &&
      !(await prisma.user.findFirst({
        where: { id: f.memberId, salesTeamId: { in: scope.teamIds } },
        select: { id: true },
      }))
    )
      return deny("member");
    where.id = f.memberId;
  }
  return where;
}

/** Choices for the team, member and product pickers, already limited to what this person may see. */
export async function salesFilterOptions(scope: TabScope) {
  const teamWhere = scope.teamIds ? { id: { in: scope.teamIds } } : {};
  const [teams, members, products, partners] = await Promise.all([
    prisma.salesTeam.findMany({
      where: { active: true, ...teamWhere },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true },
    }),
    prisma.user.findMany({
      where: scope.teamIds
        ? { salesTeamId: { in: scope.teamIds } }
        : { OR: [{ salesTeamId: { not: null } }, { roles: { some: { role: { key: "sales" } } } }] },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    prisma.serviceCatalogItem.findMany({
      where: { active: true },
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true },
    }),
    prisma.partner.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return { teams, members, products, partners };
}
