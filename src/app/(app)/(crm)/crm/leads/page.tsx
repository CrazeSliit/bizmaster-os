import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { prisma } from "@/server/db";
import { ownWorkOnly } from "@/server/policies/crm-scope";
import { listLeads } from "@/server/services/crm/pipeline";
import { crmOwnerOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { formatDateTime } from "@/lib/dates";
import { formatPhone } from "@/lib/crm";
import { LeadForm } from "../forms";

export const metadata: Metadata = { title: getRoute("crm.leads").route.label };

export default async function LeadsPage() {
  const actor = await requirePage("app", "crm.leads");
  const [users, sources, units, leads] = await Promise.all([
    crmOwnerOptions(actor),
    prisma.leadSource.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
    prisma.businessUnit.findMany({
      where: { active: true },
      select: { id: true, name: true },
      orderBy: { sortOrder: "asc" },
    }),
    listLeads(actor),
  ]);
  const { route } = getRoute("crm.leads");
  const now = new Date();
  const sourceLabel = new Map(sources.map((s) => [s.id, s.label]));

  return (
    <>
      <PageHeader eyebrow="CRM · Ch.03" title={route.label} description={route.purpose} icon="user-plus" accent="crm" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Card>
          <CardHeader
            title="Add a lead"
            description="Creates (or links) the company, the contact and a project in New lead, assigns an owner, and starts the 1-working-day first-contact clock — unless it is a direct contact, which counts as contacted at once. Website and WhatsApp leads arrive by themselves through the signed webhook."
          />
          <LeadForm
            users={users}
            sources={sources.map((s) => ({ key: s.key, label: s.label }))}
            units={units}
            selfId={ownWorkOnly(actor) ? actor.userId : undefined}
          />
        </Card>
        {leads.length === 0 ? (
          <EmptyState icon="user-plus" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <CardHeader title="Recent leads" description="First contact within 1 working day (CRM-07)" />
            <TableWrap label="Leads">
              <thead>
                <tr>
                  <th className={th}>Lead</th>
                  <th className={th}>Contact</th>
                  <th className={th}>Source</th>
                  <th className={th}>Owner</th>
                  <th className={th}>First contact</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => {
                  const late = !l.firstContactedAt && l.firstContactDueAt < now;
                  return (
                    <tr key={l.id}>
                      <td className={td}>
                        {l.opportunityId ? (
                          <Link href={`/crm/opportunities/${l.opportunityId}`} className="font-medium hover:underline">
                            {l.companyName}
                          </Link>
                        ) : (
                          l.companyName
                        )}
                        <span className="block text-xs text-muted-foreground">
                          {l.number} · {l.channel}
                          {l.status === "duplicate" ? " · linked to an existing record" : ""}
                        </span>
                      </td>
                      <td className={td}>
                        {l.contactName}
                        <span className="block text-xs text-muted-foreground">
                          {[formatPhone(l.phone), l.email].filter(Boolean).join(" · ")}
                        </span>
                      </td>
                      <td className={td}>
                        {[l.sourceId, ...l.extraSourceIds]
                          .map((id) => (id ? sourceLabel.get(id) : null))
                          .filter(Boolean)
                          .join(", ") || "—"}
                      </td>
                      <td className={td}>{l.owner.name}</td>
                      <td className={td}>
                        {l.firstContactedAt ? (
                          <StatusBadge tone="success">Contacted {formatDateTime(l.firstContactedAt)}</StatusBadge>
                        ) : (
                          <StatusBadge tone={late ? "danger" : "warning"}>
                            {late ? "Late — " : "Due "}
                            {formatDateTime(l.firstContactDueAt)}
                          </StatusBadge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </TableWrap>
          </Card>
        )}
      </div>
    </>
  );
}
