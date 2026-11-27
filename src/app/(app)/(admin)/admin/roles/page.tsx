import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { getMatrix } from "@/server/services/access-matrix";
import { ADDED_AREAS, AREA_LABELS, BLUEPRINT_AREAS, ROLES } from "@/server/policies/matrix";
import { PageHeader } from "@/components/shared/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/status";
import { MatrixEditor } from "./matrix-editor";

export const metadata: Metadata = { title: getRoute("admin.roles").route.label };

export default async function RolesPage() {
  const actor = await requirePage("app", "admin.roles");
  const matrix = await getMatrix(actor);
  const { route } = getRoute("admin.roles");

  return (
    <>
      <PageHeader eyebrow="Admin · Ch.11" title={route.label} description={route.purpose} icon="key" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {!actor.isOwner && (
          <Callout tone="info">
            You can view the matrix. Only an Owner can change it, and every change is audited.
          </Callout>
        )}
        <Card>
          <CardHeader
            title="Access matrix"
            description="● Full · ◐ Limited / assigned only · ○ No access. Everyone always sees their own tasks, leave, payslips and assets. Changes apply on the next click — no sign-out needed."
          />
          <MatrixEditor
            matrix={matrix}
            roles={ROLES.map((r) => ({ key: r.key, name: r.name }))}
            groups={[
              {
                title: "Blueprint matrix (11.1)",
                areas: BLUEPRINT_AREAS.map((a) => ({ key: a, label: AREA_LABELS[a] })),
              },
              {
                title: "Areas the blueprint does not place (DECISIONS.md E-15)",
                areas: ADDED_AREAS.map((a) => ({ key: a, label: AREA_LABELS[a] })),
              },
            ]}
            editable={actor.isOwner}
          />
        </Card>
        <Card>
          <CardHeader title="What “Limited / assigned only” means (11.2)" />
          <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-muted-foreground">
            <li>
              Admin/Ops → Mgmt: own, delegated and team tasks; no private owner tasks or confidential goals/decisions.
            </li>
            <li>
              Admin/Ops → CRM: read companies, contacts, clients and won deals; no opportunity edits or pipeline value.
            </li>
            <li>
              Admin/Ops → Finance: recurring expenses, renewal payment preparation, draft vendor bills; no revenue,
              P&amp;L or payroll.
            </li>
            <li>
              Sales → Projects / Docs: projects of their own deals (read + comment); 04 Sales and their clients&apos;
              folders.
            </li>
            <li>
              Finance → Mgmt / CRM: finance tasks and approvals assigned to them; read-only companies, contacts and won
              deals.
            </li>
            <li>
              Finance → HR/Payroll: payroll amounts, payment and statutory exports; no reviews or personal documents
              except bank details.
            </li>
            <li>
              HR → Docs: 03 HR and 12 SOPs. Project team → Projects / Docs: their projects and those folders + 12 SOPs.
            </li>
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">
            Record-level scopes are enforced in each module&apos;s service layer as the module is built.
          </p>
        </Card>
      </div>
    </>
  );
}
