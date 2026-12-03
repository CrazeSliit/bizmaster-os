/**
 * Who may open which Command Centre tab (v1.1 guide 16A, E-61). A tab needs the module's
 * area in the access matrix AND one of the people the guide names, so editing the matrix
 * can only narrow a tab, never widen it past the guide. Denials are audited (SEC-S4).
 *
 *  • Pipeline, Business / Sales — Owner and Admin/Ops see every team; a team's lead sees their own teams only
 *  • Operation, Clients, Renewals — Owner and Admin/Ops (Clients shows balances, so it needs Finance access too)
 *  • Today                      — Admin/Ops (the Owner's Today is the CEO dashboard, MGT-S8)
 *  • Partners                   — Owner, Admin/Ops and Finance
 *  • HR                         — Owner and HR (Finance's limited HR access is for payroll, not this tab)
 *  • Finance                    — Owner and Finance: pay is HR data too, so it needs both areas (E-67)
 *  • Expenses                   — Owner and Finance
 */
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { ForbiddenError } from "@/server/errors";
import { hasArea, requireHuman } from "@/server/policies/access";
import type { Actor, UserActor } from "@/server/policies/actor";
import { COMMAND_TABS, type CommandTab } from "@/lib/command";

export interface TabScope {
  user: UserActor;
  /** Sales tabs: the teams this person may see; null = all of them. */
  teamIds: string[] | null;
}

/** Tabs whose refusals and exports are HR entries in the audit log (5.8). */
export const PAY_AND_HR: readonly CommandTab[] = ["hr", "finance"];

async function teamsLed(user: UserActor): Promise<string[]> {
  if (!hasArea(user, "crm", "limited")) return [];
  return (await prisma.salesTeam.findMany({ where: { leadId: user.userId, active: true }, select: { id: true } })).map(
    (t) => t.id,
  );
}

async function scopeFor(user: UserActor, tab: CommandTab): Promise<TabScope | null> {
  switch (tab) {
    case "today":
      return user.isAdmin && !user.isOwner && hasArea(user, "mgmt", "limited") ? { user, teamIds: null } : null;
    case "partners":
      return hasArea(user, "vendors", "full") && (user.isAdmin || hasArea(user, "finance", "full"))
        ? { user, teamIds: null }
        : null;
    case "pipeline":
    case "business": {
      if (user.isAdmin && hasArea(user, "crm", "limited")) return { user, teamIds: null };
      const ids = await teamsLed(user);
      return ids.length ? { user, teamIds: ids } : null;
    }
    case "operation":
      return user.isAdmin && hasArea(user, "projects", "full") ? { user, teamIds: null } : null;
    case "clients":
      return user.isAdmin && hasArea(user, "projects", "full") && hasArea(user, "finance", "limited")
        ? { user, teamIds: null }
        : null;
    case "renewals":
      return user.isAdmin && hasArea(user, "renewals", "full") ? { user, teamIds: null } : null;
    case "finance":
      return hasArea(user, "finance", "full") && hasArea(user, "hr", "limited") ? { user, teamIds: null } : null;
    case "expenses":
      return hasArea(user, "finance", "full") ? { user, teamIds: null } : null;
    case "hr":
      return hasArea(user, "hr", "full") ? { user, teamIds: null } : null;
  }
}

export async function requireTab(actor: Actor, tab: CommandTab): Promise<TabScope> {
  const ctx = {
    action: "command.tab",
    entityType: "Dashboard",
    entityId: tab,
    sensitivity: PAY_AND_HR.includes(tab) ? ("hr" as const) : undefined,
  };
  const user = await requireHuman(actor, ctx);
  const scope = await scopeFor(user, tab);
  if (!scope) {
    await writeAudit(prisma, {
      ...ctx,
      actor,
      outcome: "denied",
      meta: { reason: `not allowed to open the ${tab} tab` },
    });
    throw new ForbiddenError();
  }
  return scope;
}

/** Whether someone may open a tab, without auditing: for parts of other tabs. */
export async function canOpenTab(user: UserActor, tab: CommandTab): Promise<boolean> {
  return (await scopeFor(user, tab)) !== null;
}

/** The tabs to show in the tab bar. Hiding is a courtesy; `requireTab` is the rule. */
export async function visibleTabs(user: UserActor): Promise<CommandTab[]> {
  const scopes = await Promise.all(COMMAND_TABS.map((t) => scopeFor(user, t)));
  return COMMAND_TABS.filter((_, i) => scopes[i] !== null);
}
