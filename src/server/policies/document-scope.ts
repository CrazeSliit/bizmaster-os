/**
 * Which documents a salesperson sees (E-73, 11.2 "Docs: 04 Sales, client folders of their accounts"), on top of the
 * folder rules of DOC-S6. Their own uploads, documents of their own records, and general material that belongs to no
 * client (policies, SOPs, templates, sales material). Everyone else is not narrowed.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import type { UserActor } from "@/server/policies/actor";
import { companyScope, crmPeople, opportunityScope, proposalScope } from "@/server/policies/crm-scope";

/** Folders that hold client work: 05 Clients, 06 Projects, 10 Contracts. */
const CLIENT_FOLDERS = [5, 6, 10];
/** Client-facing papers that may have been filed without a link, e.g. in 04 Sales. */
const CLIENT_DOC_TYPES = ["Proposal", "Quotation", "Contract", "Agreement", "NDA"];

export async function documentScope(user: UserActor): Promise<Prisma.DocumentLinkWhereInput> {
  const people = crmPeople(user);
  if (!people) return {};
  const id = { select: { id: true } } as const;
  const [companies, opportunities, proposals, deals, projects] = await Promise.all([
    prisma.company.findMany({ where: companyScope(user), ...id }),
    prisma.opportunity.findMany({ where: opportunityScope(user), ...id }),
    prisma.proposal.findMany({ where: proposalScope(user), ...id }),
    prisma.deal.findMany({ where: { opportunity: opportunityScope(user) }, ...id }),
    prisma.project.findMany({
      where: {
        OR: [
          { deal: { opportunity: opportunityScope(user) } },
          { client: { accountManagerId: { in: people } } },
          { members: { some: { userId: user.userId } } },
        ],
      },
      ...id,
    }),
  ]);
  const linked = (linkedEntityType: string, rows: { id: string }[]) => ({
    linkedEntityType,
    linkedEntityId: { in: rows.map((r) => r.id) },
  });
  return {
    OR: [
      { ownerId: { in: people } },
      { linkedEntityType: null, category: { notIn: CLIENT_FOLDERS }, docType: { notIn: CLIENT_DOC_TYPES } },
      linked("Company", companies),
      linked("Opportunity", opportunities),
      linked("Proposal", proposals),
      linked("Deal", deals),
      linked("Project", projects),
    ],
  };
}
