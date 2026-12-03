/**
 * Whose CRM records a signed-in person works with (E-73, P-5). A salesperson sees and changes only their own work;
 * the lead of an active sales team also sees that team's (as in the Command Centre, E-61). The Owner and Admin/Ops are
 * not narrowed here, and every other role keeps what the access matrix gives it (11.2: won deals only).
 *
 * The scope comes from the actor, which is rebuilt from the session on every request (SEC-S3), so two people signed in
 * at the same time never share it. Lists add the `…Scope` filter; a record outside it answers "not found", like one
 * that doesn't exist.
 */
import type { Prisma } from "@prisma/client";
import { ForbiddenError } from "@/server/errors";
import type { Actor, UserActor } from "@/server/policies/actor";

/** Sales, without an Owner or Admin/Ops role. */
export function ownWorkOnly(actor: Actor): actor is UserActor {
  return actor.kind === "user" && !actor.isAdmin && actor.roleKeys.includes("sales");
}

/** The people whose records this person may see; null = not narrowed. */
export function crmPeople(actor: Actor): string[] | null {
  return ownWorkOnly(actor) ? [...new Set([actor.userId, ...(actor.teamMemberIds ?? [])])] : null;
}

export function opportunityScope(actor: Actor): Prisma.OpportunityWhereInput {
  const people = crmPeople(actor);
  return people ? { ownerId: { in: people } } : {};
}

export function leadScope(actor: Actor): Prisma.LeadWhereInput {
  const people = crmPeople(actor);
  return people ? { ownerId: { in: people } } : {};
}

/** A proposal follows its opportunity, so handing the opportunity over hands the proposal over too. */
export function proposalScope(actor: Actor): Prisma.ProposalWhereInput {
  return crmPeople(actor) ? { opportunity: opportunityScope(actor) } : {};
}

/** What they logged themselves, and everything logged on their own opportunities. */
export function activityScope(actor: Actor): Prisma.ActivityWhereInput {
  const people = crmPeople(actor);
  return people ? { OR: [{ ownerId: { in: people } }, { opportunity: { ownerId: { in: people } } }] } : {};
}

/** Companies they work on: their opportunity, lead or activity, their account, or one they added themselves. */
export function companyScope(actor: Actor): Prisma.CompanyWhereInput {
  const people = crmPeople(actor);
  if (!people) return {};
  const mine = { some: { ownerId: { in: people } } };
  return {
    OR: [
      { accountManagerId: { in: people } },
      { createdById: { in: people } },
      { opportunities: { some: { deletedAt: null, ownerId: { in: people } } } },
      { leads: mine },
      { activities: mine },
    ],
  };
}

export function contactScope(actor: Actor): Prisma.ContactWhereInput {
  return crmPeople(actor) ? { company: companyScope(actor) } : {};
}

/** A salesperson gives work only to themselves or their team; handing it to someone else is the lead's or Owner's call. */
export function assertAssignable(actor: Actor, ownerId: string): void {
  const people = crmPeople(actor);
  if (people && !people.includes(ownerId))
    throw new ForbiddenError(
      "You can only assign your own work to yourself or your team. Ask the Owner to hand it to someone else.",
    );
}
