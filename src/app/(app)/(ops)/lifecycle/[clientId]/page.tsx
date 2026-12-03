import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { clientLifecycle } from "@/server/services/ops/clients";
import { PageHeader } from "@/components/shared/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/dates";

export const metadata: Metadata = { title: "Client lifecycle" };

/** OPS-11: one client across the 13 stages of the operating model; Renew loops back to a new sale. */
export default async function LifecyclePage({ params }: { params: Promise<{ clientId: string }> }) {
  const actor = await requirePage("app", "lifecycle.client");
  const { clientId } = await params;
  let data;
  try {
    data = await clientLifecycle(actor, clientId);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { client, steps, current } = data;
  return (
    <>
      <PageHeader
        eyebrow="Operations · Client lifecycle"
        title={client.company.name}
        description="Lead → Contact → Meeting → Requirement → Proposal → Negotiation → Won → Invoice → Payment → Onboard → Deliver → Support → Renew — and back to a new sale."
        icon="route"
        accent="operations"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Link href={`/ops/clients/${client.id}`} className="text-sm text-muted-foreground hover:text-foreground">
          ← Client
        </Link>
        <Card>
          <CardHeader
            title={`Now: ${steps[current].stage}`}
            description="Dates are the first (or latest) time each stage happened"
          />
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((s, i) => {
              const reached = !!s.at;
              const isCurrent = i === current;
              const body = (
                <>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex size-6 items-center justify-center rounded-full border text-[11px] font-semibold",
                        isCurrent
                          ? "border-primary bg-primary text-primary-foreground"
                          : reached
                            ? "border-status-success"
                            : "border-border",
                      )}
                    >
                      {i + 1}
                    </span>
                    {isCurrent ? "Current stage" : reached ? "Done" : "Not yet"}
                  </span>
                  <span className="mt-1 block font-medium">{s.stage}</span>
                  <span className="block text-xs text-muted-foreground">
                    {s.at ? formatDate(s.at) : "—"}
                    {s.detail ? ` · ${s.detail}` : ""}
                  </span>
                </>
              );
              return (
                <li
                  key={s.stage}
                  className={cn("rounded-xl border p-3", isCurrent ? "border-primary bg-accent-soft" : "border-border")}
                  aria-current={isCurrent ? "step" : undefined}
                >
                  {s.href ? (
                    <Link href={s.href} className="block hover:underline">
                      {body}
                    </Link>
                  ) : (
                    body
                  )}
                </li>
              );
            })}
          </ol>
          <p className="mt-4 text-sm text-muted-foreground">
            Renew loops back: a renewal or upsell starts a new sales cycle on the same client record.
          </p>
        </Card>
      </div>
    </>
  );
}
