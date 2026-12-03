import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listDecisions } from "@/server/services/decisions";
import { listApprovals } from "@/server/services/approvals";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatusBadge, type Tone } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { addDaysToKey, toDateKey } from "@/lib/workdays";
import { DecideForm, DecisionForm } from "./forms";

export const metadata: Metadata = { title: getRoute("command.decisions").route.label };

const VIEWS = [
  { key: "pending", label: "Pending" },
  { key: "decided", label: "Decided" },
  { key: "deferred", label: "Deferred" },
  { key: "all", label: "All" },
] as const;

const TONE: Record<string, Tone> = { pending: "warning", decided: "success", deferred: "neutral" };

export default async function DecisionsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; focus?: string }>;
}) {
  const actor = await requirePage("app", "command.decisions");
  const sp = await searchParams;
  const view = VIEWS.find((v) => v.key === sp.view)?.key ?? "pending";
  const full = actor.access.mgmt === "full";
  const now = new Date();
  const today = toDateKey(now, TIME_ZONE);
  const [decisions, users, approvals] = await Promise.all([
    listDecisions(actor, { status: view === "all" ? undefined : view }),
    full ? activeUserOptions(actor) : Promise.resolve([]),
    listApprovals(actor, actor.isOwner ? "all" : "waiting", "pending"),
  ]);
  const { route } = getRoute("command.decisions");

  return (
    <>
      <PageHeader
        eyebrow="Command Centre · Ch.02"
        title={route.label}
        description={route.purpose}
        icon="scale"
        accent="management"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Card>
          <CardHeader
            title="Pending approvals"
            description="Part of the register — decided in the approvals inbox (P-4: always a person, never automation)"
          />
          {approvals.length === 0 ? (
            <p className="text-sm text-muted-foreground">No approvals pending.</p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {approvals.slice(0, 8).map((a) => (
                <li key={a.id} className="flex items-start justify-between gap-3">
                  <Link href={`/approvals?focus=${a.id}`} className="hover:underline">
                    {a.title}
                    <span className="block text-xs text-muted-foreground">
                      {a.type.replace(/_/g, " ")}
                      {a.amount ? ` · ${formatMoney(a.amount, a.currency ?? "LKR")}` : ""}
                    </span>
                  </Link>
                  <span className="text-xs text-muted-foreground">{formatDateTime(a.createdAt)}</span>
                </li>
              ))}
              {approvals.length > 8 && (
                <li>
                  <Link href="/approvals" className="text-sm underline underline-offset-4">
                    All {approvals.length} pending approvals
                  </Link>
                </li>
              )}
            </ul>
          )}
        </Card>

        {full && (
          <Disclosure title="Record a management decision" icon="plus">
            <DecisionForm users={users} me={actor.userId} defaultReview={addDaysToKey(today, 14)} />
          </Disclosure>
        )}

        <LinkTabs
          label="Decision views"
          current={view}
          items={VIEWS.map((v) => ({
            key: v.key,
            label: v.label,
            href: v.key === "pending" ? "/decisions" : `/decisions?view=${v.key}`,
          }))}
        />

        {decisions.length === 0 ? (
          <EmptyState
            icon="scale"
            title={view === "pending" ? route.emptyState.title : `No ${view === "all" ? "" : view + " "}decisions.`}
            nextAction={full ? route.emptyState.nextAction : "Decisions the Owner records appear here."}
          />
        ) : (
          <div className="flex flex-col gap-4">
            {decisions.map((d) => {
              const review = d.reviewDate?.toISOString().slice(0, 10);
              const overdue = !!review && review < today;
              return (
                <Card key={d.id} id={d.id} className={sp.focus === d.id ? "ring-2 ring-ring" : undefined}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">
                        {d.title} {d.isConfidential && <Badge variant="outline">Confidential</Badge>}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {d.owner.name} · recorded {formatDate(d.createdAt)}
                        {d.decidedAt ? ` · decided ${formatDate(d.decidedAt)}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <StatusBadge tone={TONE[d.status] ?? "neutral"}>{d.status}</StatusBadge>
                      {review && (
                        <StatusBadge tone={overdue ? "danger" : "neutral"}>
                          {d.status === "decided" ? "Review" : "Decide by"} {formatDate(d.reviewDate!, "UTC")}
                        </StatusBadge>
                      )}
                    </div>
                  </div>
                  <dl className="mt-3 grid grid-cols-1 gap-3 text-sm lg:grid-cols-2">
                    <div>
                      <dt className="text-xs text-muted-foreground">Context</dt>
                      <dd className="whitespace-pre-line">{d.context}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Options</dt>
                      <dd className="whitespace-pre-line">{d.options}</dd>
                    </div>
                    {d.decision && (
                      <div>
                        <dt className="text-xs text-muted-foreground">Decision</dt>
                        <dd className="font-medium whitespace-pre-line">{d.decision}</dd>
                      </div>
                    )}
                    {d.rationale && (
                      <div>
                        <dt className="text-xs text-muted-foreground">Rationale</dt>
                        <dd className="whitespace-pre-line">{d.rationale}</dd>
                      </div>
                    )}
                  </dl>
                  {full && d.status !== "decided" && (
                    <Disclosure
                      title={d.status === "deferred" ? "Decide now" : "Decide or defer"}
                      icon="chevron"
                      className="mt-3"
                      defaultOpen={sp.focus === d.id}
                    >
                      <DecideForm id={d.id} version={d.version} defaultReview={addDaysToKey(today, 90)} allowDefer />
                    </Disclosure>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
