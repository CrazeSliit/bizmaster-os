import type { Metadata } from "next";
import Link from "next/link";
import type { ActivityType } from "@prisma/client";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { crmPeople } from "@/server/policies/crm-scope";
import { companyOptions } from "@/server/services/crm/companies";
import { listActivities } from "@/server/services/crm/pipeline";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { ActivityForm } from "../forms";

export const metadata: Metadata = { title: getRoute("crm.activities").route.label };

const TYPES: { value: ActivityType; label: string }[] = [
  { value: "call", label: "Calls" },
  { value: "meeting", label: "Meetings" },
  { value: "visit", label: "Visits" },
  { value: "email", label: "Emails" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "note", label: "Notes" },
];

export default async function ActivitiesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; type?: string; view?: string }>;
}) {
  const actor = await requirePage("app", "crm.activities");
  const sp = await searchParams;
  const full = actor.access.crm === "full";
  const mine = full && sp.view !== "all";
  const type = TYPES.some((t) => t.value === sp.type) ? (sp.type as ActivityType) : undefined;
  const [rows, companies] = await Promise.all([
    listActivities(actor, { mine, type, q: sp.q }),
    full ? companyOptions(actor) : Promise.resolve([]),
  ]);
  // E-73: without a team to look at, "everyone" would show a salesperson only their own again.
  const others = full && (crmPeople(actor)?.length ?? 2) > 1;
  const { route } = getRoute("crm.activities");
  const qs = (view: string) =>
    `/crm/activities?view=${view}${type ? `&type=${type}` : ""}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`;

  return (
    <>
      <PageHeader
        eyebrow="CRM · Ch.03"
        title={route.label}
        description={route.purpose}
        icon="phone-call"
        accent="crm"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {full && companies.length > 0 && (
          <Disclosure title="Log a company activity" icon="plus">
            <p className="mb-4 text-sm text-muted-foreground">
              For a deal in progress, log it on the project instead — that also moves its next action and follow-up date
              (CRM-03).
            </p>
            <ActivityForm companies={companies} />
          </Disclosure>
        )}
        {others && (
          <LinkTabs
            label="Activity views"
            current={mine ? "mine" : "all"}
            items={[
              { key: "mine", label: "Mine", href: qs("mine") },
              { key: "all", label: crmPeople(actor) ? "My team" : "Everyone", href: qs("all") },
            ]}
          />
        )}
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter activities">
          {full && <input type="hidden" name="view" value={mine ? "mine" : "all"} />}
          <Field label="Type" htmlFor="type">
            <Select id="type" name="type" defaultValue={type ?? ""}>
              <option value="">All types</option>
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Subject or company" />
          </Field>
          <Button type="submit" variant="outline">
            Filter
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="phone-call" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <Card>
            <ul className="flex flex-col gap-4">
              {rows.map((a) => (
                <li key={a.id} className="border-l-2 border-border pl-3 text-sm">
                  <p className="font-medium">
                    <span className="capitalize">{a.type}</span>: {a.subject}{" "}
                    {a.twoWay && <Badge variant="outline">two-way</Badge>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(a.occurredAt)} · {a.owner.name} ·{" "}
                    <Link href={`/crm/companies/${a.company.id}`} className="hover:underline">
                      {a.company.name}
                    </Link>
                    {a.opportunity && (
                      <>
                        {" · "}
                        <Link href={`/crm/opportunities/${a.opportunity.id}`} className="hover:underline">
                          {a.opportunity.title}
                        </Link>
                      </>
                    )}
                    {a.outcome ? ` · ${a.outcome}` : ""}
                  </p>
                  {a.notes && <p className="mt-1 whitespace-pre-line">{a.notes}</p>}
                  {a.nextAction && (
                    <p className="mt-1 text-xs">
                      Next: {a.nextAction}
                      {a.nextFollowUpAt ? ` · ${formatDateTime(a.nextFollowUpAt)}` : ""}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
