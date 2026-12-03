import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listCompanies } from "@/server/services/crm/companies";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatPhone } from "@/lib/crm";
import { CompanyForm } from "../forms";

export const metadata: Metadata = { title: getRoute("crm.companies").route.label };

export default async function CompaniesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; view?: string }>;
}) {
  const actor = await requirePage("app", "crm.companies");
  const sp = await searchParams;
  const clientsOnly = sp.view === "clients";
  const full = actor.access.crm === "full";
  const [rows, users] = await Promise.all([
    listCompanies(actor, { q: sp.q, clientsOnly }),
    full ? activeUserOptions(actor) : Promise.resolve([]),
  ]);
  const { route } = getRoute("crm.companies");

  return (
    <>
      <PageHeader eyebrow="CRM · Ch.03" title={route.label} description={route.purpose} icon="building" accent="crm" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {full && (
          <Disclosure title="Add a company" icon="plus">
            <p className="mb-4 text-sm text-muted-foreground">
              Most companies arrive with a lead. Add one here when there is no project yet — the name, phone and email
              are checked for duplicates first (CRM-11).
            </p>
            <CompanyForm users={users} submitLabel="Add company" />
          </Disclosure>
        )}
        <LinkTabs
          label="Company views"
          current={clientsOnly ? "clients" : "all"}
          items={[
            { key: "all", label: "All companies", href: "/crm/companies" },
            { key: "clients", label: "Clients", href: "/crm/companies?view=clients" },
          ]}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search companies">
          {clientsOnly && <input type="hidden" name="view" value="clients" />}
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Name, email or industry" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState
            icon="building"
            title={sp.q ? "No company matches that search." : route.emptyState.title}
            nextAction={sp.q ? "Try part of the name, or add the company." : route.emptyState.nextAction}
          />
        ) : (
          <Card>
            <TableWrap label="Companies">
              <thead>
                <tr>
                  <th className={th}>Company</th>
                  <th className={th}>Contact details</th>
                  <th className={th}>Account manager</th>
                  <th className={th}>Contacts</th>
                  <th className={th}>Open projects</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className={td}>
                      <Link href={`/crm/companies/${c.id}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {c.isClient && <Badge>Client</Badge>}
                        {c.industry && <span className="text-xs text-muted-foreground">{c.industry}</span>}
                      </span>
                    </td>
                    <td className={td}>
                      <span className="block">{formatPhone(c.phone) || "—"}</span>
                      <span className="block text-xs text-muted-foreground">{c.email ?? ""}</span>
                    </td>
                    <td className={td}>{c.accountManager?.name ?? "—"}</td>
                    <td className={`${td} tabular-nums`}>{c._count.contacts}</td>
                    <td className={`${td} tabular-nums`}>{c._count.opportunities}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </Card>
        )}
      </div>
    </>
  );
}
