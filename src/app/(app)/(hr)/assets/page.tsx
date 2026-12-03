import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listAssets } from "@/server/services/assets";
import { vendorOptions } from "@/server/services/vendors";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { AssetForm } from "./forms";

export const metadata: Metadata = { title: getRoute("assets.home").route.label };

const VIEWS = [
  { key: "all", label: "In use" },
  { key: "assigned", label: "Assigned" },
  { key: "in_stock", label: "In stock / repair" },
  { key: "warranty", label: "Warranty ≤ 60 days" },
  { key: "retired", label: "Lost / disposed" },
] as const;

export default async function AssetsPage({ searchParams }: { searchParams: Promise<{ view?: string; q?: string }> }) {
  const actor = await requirePage("app", "assets.home");
  const sp = await searchParams;
  const manage = actor.access.assets === "full";
  const reader = actor.access.assets !== "none";
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "all";
  const [rows, vendors] = await Promise.all([
    listAssets(actor, { view, q: sp.q }),
    manage ? vendorOptions(actor) : Promise.resolve([]),
  ]);
  const { route } = getRoute("assets.home");
  return (
    <>
      <PageHeader
        eyebrow="Assets · Ch.07"
        title={reader ? route.label : "My equipment"}
        description={reader ? route.purpose : "The equipment assigned to you. Report a loss or damage straight away."}
        icon="laptop"
        accent="hr"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {manage && (
          <Disclosure title="Register an asset" icon="plus">
            <AssetForm
              vendors={vendors.filter((v) => v.status === "approved").map((v) => ({ id: v.id, name: v.name }))}
            />
          </Disclosure>
        )}
        {reader && (
          <LinkTabs
            label="Asset views"
            current={view}
            items={VIEWS.map((v) => ({ key: v.key, label: v.label, href: `/assets?view=${v.key}` }))}
          />
        )}
        {reader && (
          <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Search assets">
            <input type="hidden" name="view" value={view} />
            <Field label="Search" htmlFor="q" className="min-w-56 flex-1">
              <Input id="q" name="q" defaultValue={sp.q} placeholder="AST tag, model or serial" />
            </Field>
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>
        )}
        {rows.length === 0 ? (
          <EmptyState
            icon="laptop"
            title={reader ? route.emptyState.title : "No equipment is assigned to you."}
            nextAction={reader ? route.emptyState.nextAction : "Ask Admin if you are missing something."}
          />
        ) : (
          <Card>
            <TableWrap label="Assets">
              <thead>
                <tr>
                  <th className={th}>Asset</th>
                  <th className={th}>Holder</th>
                  <th className={th}>Condition</th>
                  <th className={th}>Warranty</th>
                  <th className={th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const holder = a.status === "assigned" ? a.assignments[0]?.employee : null;
                  return (
                    <tr key={a.id}>
                      <td className={td}>
                        <Link href={`/assets/${a.id}`} className="font-medium hover:underline">
                          {a.tag}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {a.type} · {a.model}
                        </span>
                      </td>
                      <td className={td}>{holder?.fullName ?? "—"}</td>
                      <td className={td}>{a.condition}</td>
                      <td className={td}>
                        {a.warrantyExpiry ? (
                          <StatusBadge tone={dueTone(a.warrantyExpiry)}>
                            {formatDate(a.warrantyExpiry, "UTC")}
                          </StatusBadge>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={td}>{a.status.replace("_", " ")}</td>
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
