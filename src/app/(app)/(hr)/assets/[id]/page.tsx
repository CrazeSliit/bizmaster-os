import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { requirePage } from "@/server/auth/next";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { getAsset } from "@/server/services/assets";
import { employeeOptions } from "@/server/services/hr/employees";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { AssetStep, AssignForm, LossForm, ReturnForm } from "../forms";
import { Field, Input } from "@/components/ui/form";

export const metadata: Metadata = { title: "Asset" };

export default async function AssetPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePage("app", "asset.detail");
  const { id } = await params;
  let a;
  try {
    a = await getAsset(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) notFound();
    throw e;
  }
  const manage = actor.access.assets === "full";
  const people = manage && actor.access.hr !== "none" ? (await employeeOptions(actor)).employees : [];
  const holder = a.status === "assigned" ? a.assignments.find((x) => !x.returnedAt)?.employee : null;
  // AST-01 (ADDED): a printable QR label that opens this record.
  const appUrl = process.env.APP_URL ?? process.env.AUTH_URL ?? "";
  const qr = await QRCode.toString(`${appUrl}/assets/${a.id}`, {
    type: "svg",
    margin: 1,
    width: 132,
    errorCorrectionLevel: "M",
  });

  return (
    <>
      <PageHeader
        eyebrow={`Assets · ${a.tag}`}
        title={a.model}
        description={`${a.type}${a.serial ? ` · S/N ${a.serial}` : ""}`}
        icon="laptop"
        accent="hr"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Link href="/assets" className="text-sm text-muted-foreground hover:text-foreground">
          ← Assets
        </Link>
        {["lost", "disposed"].includes(a.status) && (
          <Callout tone="neutral" title={`Written off (${a.status})`}>
            Approved write-off — kept for the history.
          </Callout>
        )}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title="Details" />
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">Status</dt>
                <dd>
                  {a.status.replace("_", " ")}
                  {holder ? ` — with ${holder.fullName}` : ""}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Condition</dt>
                <dd>{a.condition}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Purchased</dt>
                <dd>
                  {a.purchaseDate ? formatDate(a.purchaseDate, "UTC") : "—"}
                  {a.purchaseCost ? ` · ${formatMoney(a.purchaseCost, a.currency)}` : ""}
                  {a.vendor ? ` · ${a.vendor.name}` : ""}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Warranty</dt>
                <dd>
                  {a.warrantyExpiry ? (
                    <StatusBadge tone={dueTone(a.warrantyExpiry)}>{formatDate(a.warrantyExpiry, "UTC")}</StatusBadge>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
            </dl>
            {a.notes && <p className="mt-3 text-sm whitespace-pre-line text-muted-foreground">{a.notes}</p>}
          </Card>
          <Card className="flex flex-col items-center gap-2 text-center">
            <CardHeader title="QR label" description="Print and stick it on the device" />
            {/* The SVG is generated on the server from this record's own URL. */}
            <div
              className="rounded-lg bg-background p-2"
              aria-label={`QR code for ${a.tag}`}
              role="img"
              dangerouslySetInnerHTML={{ __html: qr }}
            />
            <p className="font-mono text-sm font-semibold">{a.tag}</p>
            <p className="text-xs text-muted-foreground">BIZmaster Solutions · {a.model}</p>
          </Card>
        </div>

        {!["lost", "disposed"].includes(a.status) && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {manage && a.status !== "assigned" && people.length > 0 && (
              <Card>
                <CardHeader title="Assign" />
                <AssignForm id={a.id} employees={people} />
              </Card>
            )}
            {manage && a.status === "assigned" && (
              <Card>
                <CardHeader title="Return" description="On offboarding or when swapped — note the condition" />
                <ReturnForm id={a.id} />
              </Card>
            )}
            <Card>
              <CardHeader title="Lost or damaged" description="Written off only with approval (AST-02)" />
              <LossForm id={a.id} />
            </Card>
            {manage && (
              <Disclosure title="Edit" icon="chevron">
                <AssetStep id={a.id} step="update" label="Save" version={a.version}>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Model" htmlFor={`ed-m-${a.id}`}>
                      <Input id={`ed-m-${a.id}`} name="model" defaultValue={a.model} />
                    </Field>
                    <Field label="Serial" htmlFor={`ed-s-${a.id}`}>
                      <Input id={`ed-s-${a.id}`} name="serial" defaultValue={a.serial ?? ""} />
                    </Field>
                    <Field label="Warranty expires" htmlFor={`ed-w-${a.id}`}>
                      <Input
                        id={`ed-w-${a.id}`}
                        name="warrantyExpiry"
                        type="date"
                        defaultValue={a.warrantyExpiry?.toISOString().slice(0, 10) ?? ""}
                      />
                    </Field>
                    <Field label="Notes" htmlFor={`ed-n-${a.id}`}>
                      <Input id={`ed-n-${a.id}`} name="notes" defaultValue={a.notes ?? ""} />
                    </Field>
                  </div>
                </AssetStep>
              </Disclosure>
            )}
          </div>
        )}

        <Card>
          <CardHeader title="Assignment history" />
          {a.assignments.length === 0 ? (
            <p className="text-sm text-muted-foreground">Never assigned.</p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {a.assignments.map((x) => (
                <li key={x.id} className="border-l-2 border-border pl-3">
                  {x.employee.fullName} ({x.employee.empNo}) · from {formatDate(x.assignedAt)} ({x.conditionOut ?? "—"})
                  {x.returnedAt
                    ? ` · returned ${formatDate(x.returnedAt)} (${x.conditionIn ?? "—"})`
                    : " · still has it"}
                  {x.notes && <span className="block text-xs text-muted-foreground">{x.notes}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
