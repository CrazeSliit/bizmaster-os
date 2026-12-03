import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { companyOptions, listContacts } from "@/server/services/crm/companies";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status";
import { formatPhone } from "@/lib/crm";
import { ContactForm } from "../forms";

export const metadata: Metadata = { title: getRoute("crm.contacts").route.label };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const actor = await requirePage("app", "crm.contacts");
  const sp = await searchParams;
  const full = actor.access.crm === "full";
  const [rows, companies] = await Promise.all([
    listContacts(actor, { q: sp.q }),
    full ? companyOptions(actor) : Promise.resolve([]),
  ]);
  const { route } = getRoute("crm.contacts");

  return (
    <>
      <PageHeader eyebrow="CRM · Ch.03" title={route.label} description={route.purpose} icon="contact" accent="crm" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {full && companies.length > 0 && (
          <Disclosure title="Add a contact" icon="plus">
            <ContactForm companies={companies} />
          </Disclosure>
        )}
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search contacts">
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Name, email, phone or company" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState
            icon="contact"
            title={sp.q ? "No contact matches that search." : route.emptyState.title}
            nextAction={
              sp.q ? "Search by part of the name, the phone number or the company." : route.emptyState.nextAction
            }
          />
        ) : (
          <Card>
            <TableWrap label="Contacts">
              <thead>
                <tr>
                  <th className={th}>Name</th>
                  <th className={th}>Company</th>
                  <th className={th}>Phone · email</th>
                  <th className={th}>Consent (PDPA)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className={td}>
                      <span className="font-medium">{c.name}</span> {c.isDecisionMaker && <Badge>Decision-maker</Badge>}
                      {c.position && <span className="block text-xs text-muted-foreground">{c.position}</span>}
                    </td>
                    <td className={td}>
                      <Link href={`/crm/companies/${c.company.id}`} className="hover:underline">
                        {c.company.name}
                      </Link>
                    </td>
                    <td className={td}>
                      <span className="block">{formatPhone(c.phone) || "—"}</span>
                      <span className="block text-xs break-all text-muted-foreground">{c.email ?? ""}</span>
                    </td>
                    <td className={td}>
                      <StatusBadge
                        tone={
                          c.consentStatus === "granted"
                            ? "success"
                            : c.consentStatus === "withdrawn"
                              ? "danger"
                              : "neutral"
                        }
                      >
                        {c.consentStatus === "granted"
                          ? "Granted"
                          : c.consentStatus === "withdrawn"
                            ? "Withdrawn"
                            : "Not asked"}
                      </StatusBadge>
                    </td>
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
