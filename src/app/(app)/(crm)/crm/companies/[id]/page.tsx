import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { companyOptions, getCompany } from "@/server/services/crm/companies";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatPhone, stageLabel } from "@/lib/crm";
import { formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { ActivityForm, CompanyForm, ContactEditForm, ContactForm, MergeForm } from "../../forms";

export const metadata: Metadata = { title: "Company" };

const CONSENT_LABEL: Record<string, string> = {
  unknown: "Consent not asked",
  granted: "Consent granted",
  withdrawn: "Consent withdrawn",
};

export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePage("app", "crm.company");
  const { id } = await params;
  let data;
  try {
    data = await getCompany(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { company, timeline } = data;
  const full = actor.access.crm === "full";
  const [users, others] = await Promise.all([
    full ? activeUserOptions(actor) : Promise.resolve([]),
    full ? companyOptions(actor, company.id) : Promise.resolve([]),
  ]);
  const contacts = company.contacts.map((c) => ({ id: c.id, name: c.name }));

  return (
    <>
      <PageHeader
        eyebrow="CRM · Company"
        title={company.name}
        description={[company.industry, company.website].filter(Boolean).join(" · ") || undefined}
        icon="building"
        accent="crm"
      >
        <div className="flex flex-wrap gap-2">
          {company.isClient && <Badge className="bg-hero-foreground/10 text-hero-foreground">Client</Badge>}
          {company.accountManager && (
            <Badge className="bg-hero-foreground/10 text-hero-foreground">
              Account manager: {company.accountManager.name}
            </Badge>
          )}
        </div>
      </PageHeader>
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Link href="/crm/companies" className="text-sm text-muted-foreground hover:text-foreground">
          ← Companies
        </Link>
        {!full && <Callout tone="info">Read-only — only Sales and the Owner change CRM records (CRM-S14).</Callout>}
        {company.client && (
          <Callout tone="success" title="Active client">
            <Link href={`/lifecycle/${company.client.id}`} className="underline">
              Open the client lifecycle
            </Link>{" "}
            — onboarding, projects, support and renewals.
          </Callout>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader title="Details" />
            <dl className="flex flex-col gap-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Phone</dt>
                <dd>{formatPhone(company.phone) || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Email</dt>
                <dd className="break-all">{company.email ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Address</dt>
                <dd>{company.address ?? "—"}</dd>
              </div>
              {company.notes && (
                <div>
                  <dt className="text-xs text-muted-foreground">Notes</dt>
                  <dd className="whitespace-pre-line">{company.notes}</dd>
                </div>
              )}
            </dl>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader title="Contacts" description="Decision-makers first" />
            {company.contacts.length === 0 ? (
              <p className="text-sm text-muted-foreground">No contacts yet — add the decision-maker below.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {company.contacts.map((c) => (
                  <li key={c.id} className="rounded-xl border border-border px-3 py-2 text-sm">
                    <p className="font-medium">
                      {c.name} {c.isDecisionMaker && <Badge>Decision-maker</Badge>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {[
                        c.position,
                        formatPhone(c.phone),
                        c.email,
                        c.whatsapp ? `WhatsApp ${formatPhone(c.whatsapp)}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {CONSENT_LABEL[c.consentStatus]}
                      {c.consentAt ? ` · ${formatDateTime(c.consentAt)}` : ""}
                    </p>
                    {full && (
                      <Disclosure title="Edit" icon="chevron" className="mt-2">
                        <ContactEditForm
                          contact={{
                            id: c.id,
                            version: c.version,
                            companyId: company.id,
                            name: c.name,
                            position: c.position ?? "",
                            phone: c.phone ?? "",
                            email: c.email ?? "",
                            whatsapp: c.whatsapp ?? "",
                            isDecisionMaker: c.isDecisionMaker,
                            consentStatus: c.consentStatus,
                          }}
                        />
                      </Disclosure>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {full && (
              <Disclosure title="Add a contact" icon="plus" className="mt-4">
                <ContactForm companyId={company.id} />
              </Disclosure>
            )}
          </Card>
        </div>

        <Card>
          <CardHeader title="Projects" />
          {company.opportunities.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {full ? "No projects — add a lead for this company to open one." : "No won deals yet."}
            </p>
          ) : (
            <TableWrap label="Projects">
              <thead>
                <tr>
                  <th className={th}>Project</th>
                  <th className={th}>Stage</th>
                  <th className={th}>Value</th>
                  <th className={th}>Owner</th>
                </tr>
              </thead>
              <tbody>
                {company.opportunities.map((o) => (
                  <tr key={o.id}>
                    <td className={td}>
                      <Link href={`/crm/opportunities/${o.id}`} className="font-medium hover:underline">
                        {o.title}
                      </Link>
                      <span className="block text-xs text-muted-foreground">{o.number}</span>
                    </td>
                    <td className={td}>{stageLabel(o.stage)}</td>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>
                      {o.potentialValue ? formatMoney(o.potentialValue, o.currency) : "—"}
                    </td>
                    <td className={td}>{o.owner.name}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Card>

        {full && (
          <Disclosure title="Log an activity with this company" icon="plus">
            <ActivityForm companyId={company.id} contacts={contacts} />
          </Disclosure>
        )}

        <Card>
          <CardHeader
            title="Timeline"
            description="Activities, stage changes, proposals, invoices and payments (if you may see Finance), tickets and renewals — newest first"
          />
          {timeline.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing has happened with this company yet.</p>
          ) : (
            <ol className="flex flex-col gap-3">
              {timeline.map((t, i) => (
                <li key={`${t.kind}-${i}`} className="border-l-2 border-border pl-3 text-sm">
                  <p className="font-medium">
                    {t.href ? (
                      <Link href={t.href} className="hover:underline">
                        {t.title}
                      </Link>
                    ) : (
                      t.title
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(t.at)}
                    {t.detail ? ` · ${t.detail}` : ""}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Card>

        {full && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Disclosure title="Edit company" icon="chevron">
              <CompanyForm
                users={users}
                submitLabel="Save company"
                values={{
                  id: company.id,
                  version: company.version,
                  name: company.name,
                  industry: company.industry ?? "",
                  website: company.website ?? "",
                  phone: company.phone ?? "",
                  email: company.email ?? "",
                  address: company.address ?? "",
                  accountManagerId: company.accountManagerId ?? "",
                  notes: company.notes ?? "",
                }}
              />
            </Disclosure>
            <Disclosure title="Merge a duplicate into this company" icon="chevron">
              <MergeForm id={company.id} others={others} />
            </Disclosure>
          </div>
        )}
      </div>
    </>
  );
}
