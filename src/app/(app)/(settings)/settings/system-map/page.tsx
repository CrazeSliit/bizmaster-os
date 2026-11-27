import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { SYSTEM_OF_RECORD } from "@/config/system-of-record";
import { requirePage } from "@/server/auth/next";
import { canOpenRoute, routeForPath } from "@/server/policies/routes";
import { PageHeader } from "@/components/shared/page-header";
import { Card, TableWrap, td, th } from "@/components/ui/card";
import { Callout } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";

export const metadata: Metadata = { title: getRoute("settings.systemMap").route.label };

/** 5.1 System-of-Record map — generated from configuration (P-1 one source of truth). */
export default async function SystemMapPage() {
  const actor = await requirePage("app", "settings.systemMap");
  const { route } = getRoute("settings.systemMap");

  return (
    <>
      <PageHeader eyebrow="Settings · Ch.01" title={route.label} description={route.purpose} icon="network" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Callout tone="info" title="Rule of thumb (P-1)">
          Each kind of information has exactly one home. Everywhere else links to it — never retype a company, invoice
          or contract into another module or a notes field.
        </Callout>
        <Card>
          <TableWrap label="System of record">
            <thead>
              <tr>
                <th className={th}>ID</th>
                <th className={th}>Information</th>
                <th className={th}>System of record</th>
                <th className={th}>Owner</th>
                <th className={th}>Rule enforced</th>
              </tr>
            </thead>
            <tbody>
              {SYSTEM_OF_RECORD.map((row) => {
                const target = row.href ? routeForPath(row.href) : null;
                const canOpen = !!target && canOpenRoute(actor, target);
                return (
                  <tr key={row.id}>
                    <td className={td}>
                      <Badge variant="outline">{row.id}</Badge>
                    </td>
                    <td className={td}>{row.information}</td>
                    <td className={td}>
                      {canOpen && row.href ? (
                        <Link href={row.href} className="font-medium underline underline-offset-4">
                          {row.system}
                        </Link>
                      ) : (
                        <span className="font-medium">{row.system}</span>
                      )}
                    </td>
                    <td className={td}>{row.ownerRole}</td>
                    <td className={td}>{row.rule}</td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        </Card>
      </div>
    </>
  );
}
