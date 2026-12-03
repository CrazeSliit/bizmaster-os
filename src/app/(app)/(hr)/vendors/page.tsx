import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listVendors } from "@/server/services/vendors";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, dueTone, type Tone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { VendorForm, VendorStep } from "../assets/forms";

export const metadata: Metadata = { title: getRoute("vendors.home").route.label };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  pending_approval: { label: "Waiting for the Owner", tone: "info" },
  approved: { label: "Approved", tone: "success" },
  inactive: { label: "Inactive", tone: "neutral" },
};

export default async function VendorsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  const actor = await requirePage("app", "vendors.home");
  const sp = await searchParams;
  const status = sp.status && STATUS[sp.status] ? sp.status : undefined;
  const [rows, users] = await Promise.all([listVendors(actor, { q: sp.q, status }), activeUserOptions(actor)]);
  const { route } = getRoute("vendors.home");
  const manage = actor.access.vendors === "full";
  return (
    <>
      <PageHeader eyebrow="Vendors · Ch.07" title={route.label} description={route.purpose} icon="truck" accent="hr" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {manage && (
          <Disclosure title="Add a vendor" icon="plus">
            <p className="mb-4 text-sm text-muted-foreground">
              A new vendor goes to the Owner for approval before it can be paid (VEN-01).
            </p>
            <VendorForm users={users} />
          </Disclosure>
        )}
        <LinkTabs
          label="Vendor status"
          current={status ?? "all"}
          items={[
            { key: "all", label: "All", href: "/vendors" },
            ...Object.entries(STATUS).map(([k, v]) => ({ key: k, label: v.label, href: `/vendors?status=${k}` })),
          ]}
        />
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search vendors">
          {status && <input type="hidden" name="status" value={status} />}
          <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
            <Input id="q" name="q" defaultValue={sp.q} placeholder="Vendor or service" />
          </Field>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {rows.length === 0 ? (
          <EmptyState icon="truck" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <div className="flex flex-col gap-3">
            {rows.map((v) => {
              const contact = (Array.isArray(v.contacts) ? v.contacts : [])[0] as
                { name?: string; email?: string; phone?: string } | undefined;
              return (
                <Card key={v.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">
                        {v.name} <span className="text-xs font-normal text-muted-foreground">{v.number}</span>
                      </p>
                      <p className="text-sm text-muted-foreground">{v.serviceProvided}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {[v.paymentTerms, contact?.name, contact?.email, contact?.phone].filter(Boolean).join(" · ")}
                        {v.contractUrl && (
                          <>
                            {" · "}
                            <a href={v.contractUrl} className="underline" rel="noreferrer" target="_blank">
                              Contract
                            </a>
                          </>
                        )}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1 text-sm">
                      <StatusBadge tone={STATUS[v.status]?.tone ?? "neutral"}>
                        {STATUS[v.status]?.label ?? v.status}
                      </StatusBadge>
                      <span className="tabular-nums">
                        {v.spendYtd ? `${formatMoney(v.spendYtd)} this year` : "No spend this year"}
                      </span>
                      {v.rating && <span className="text-xs text-muted-foreground">Rated {v.rating}/5</span>}
                      {v.contractExpiry && (
                        <StatusBadge tone={dueTone(v.contractExpiry)}>
                          Contract to {formatDate(v.contractExpiry, "UTC")}
                        </StatusBadge>
                      )}
                    </div>
                  </div>
                  {manage && (
                    <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-3">
                      <VendorStep id={v.id} step="rate" label="Rate after this engagement">
                        <Field label="Rating" htmlFor={`rate-${v.id}`}>
                          <Select id={`rate-${v.id}`} name="rating" defaultValue={String(v.rating ?? 4)}>
                            {[1, 2, 3, 4, 5].map((n) => (
                              <option key={n}>{n}</option>
                            ))}
                          </Select>
                        </Field>
                      </VendorStep>
                      {v.status !== "pending_approval" && (
                        <VendorStep
                          id={v.id}
                          step="active"
                          label={v.status === "inactive" ? "Reactivate" : "Mark inactive"}
                          variant="ghost"
                        >
                          <input type="hidden" name="active" value={String(v.status === "inactive")} />
                        </VendorStep>
                      )}
                      <Disclosure title="Edit" icon="chevron">
                        <VendorForm
                          users={users}
                          values={{
                            id: v.id,
                            version: v.version,
                            name: v.name,
                            serviceProvided: v.serviceProvided,
                            paymentTerms: v.paymentTerms ?? "",
                            contractUrl: v.contractUrl ?? "",
                            contractExpiry: v.contractExpiry?.toISOString().slice(0, 10) ?? "",
                            ownerId: v.ownerId ?? "",
                            notes: v.notes ?? "",
                            contactName: contact?.name ?? "",
                            contactEmail: contact?.email ?? "",
                            contactPhone: contact?.phone ?? "",
                          }}
                        />
                      </Disclosure>
                    </div>
                  )}
                  <p className="mt-2 text-xs">
                    <Link
                      href={`/finance/expenses?view=all&q=${encodeURIComponent(v.name)}`}
                      className="underline underline-offset-4"
                    >
                      Expenses with this vendor
                    </Link>
                  </p>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
