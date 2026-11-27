import type { Metadata } from "next";
import Link from "next/link";
import type { ApprovalStatus } from "@prisma/client";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listApprovals, type ApprovalView } from "@/server/services/approvals";
import { APPROVAL_TYPE_LABELS, STEP_UP_TYPES } from "@/server/services/approval-routing";
import { activeUserOptions, listDelegations } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone, type Tone } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { DecideForm, DelegateForm, EndDelegationForm, WithdrawForm } from "./forms";

export const metadata: Metadata = { title: getRoute("command.approvals").route.label };

const STATUS_TONE: Record<ApprovalStatus, Tone> = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
  withdrawn: "neutral",
  expired: "neutral",
};

const DONE: Record<string, string> = {
  approved: "Approved. The requester has been notified.",
  rejected: "Rejected. The requester has been told why.",
  withdrawn: "Request withdrawn.",
};

const VIEWS: { key: ApprovalView; label: string; ownerOnly?: boolean }[] = [
  { key: "waiting", label: "Waiting for me" },
  { key: "requested", label: "Requested by me" },
  { key: "all", label: "All requests", ownerOnly: true },
];

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; focus?: string; done?: string }>;
}) {
  const actor = await requirePage("app", "command.approvals");
  const params = await searchParams;
  const views = VIEWS.filter((v) => !v.ownerOnly || actor.isOwner);
  const view = (views.find((v) => v.key === params.view)?.key ?? "waiting") as ApprovalView;
  const [requests, delegations, people] = await Promise.all([
    listApprovals(actor, view, view === "waiting" ? "pending" : undefined),
    listDelegations(actor),
    activeUserOptions(actor),
  ]);
  const { route } = getRoute("command.approvals");
  const now = new Date();
  const myDelegations = delegations.filter((d) => d.fromUserId === actor.userId || d.toUserId === actor.userId);

  return (
    <>
      <PageHeader
        eyebrow="Command Centre · Ch.02"
        title={route.label}
        description={route.purpose}
        icon="stamp"
        accent="management"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {params.done && DONE[params.done] && (
          <Callout tone="success" role="status">
            {DONE[params.done]}
          </Callout>
        )}
        <nav aria-label="Approval views" className="flex flex-wrap gap-2">
          {views.map((v) => (
            <Link
              key={v.key}
              href={`/approvals?view=${v.key}`}
              aria-current={v.key === view ? "page" : undefined}
              className={cn(
                "rounded-xl border border-border px-4 py-2 text-sm",
                v.key === view ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "hover:bg-muted",
              )}
            >
              {v.label}
            </Link>
          ))}
        </nav>

        {requests.length === 0 ? (
          <EmptyState
            icon="stamp"
            title={view === "waiting" ? "No approvals waiting." : "No requests here yet."}
            nextAction={route.emptyState.nextAction}
          />
        ) : (
          <ul className="flex flex-col gap-4" aria-label="Approval requests">
            {requests.map((r) => {
              const mineToDecide = r.status === "pending" && r.ownerId === actor.userId;
              const mineToWithdraw = r.status === "pending" && r.requestedById === actor.userId;
              return (
                <li key={r.id}>
                  <Card
                    className={cn(
                      "flex flex-col gap-4 border-l-4",
                      params.focus === r.id ? "border-l-primary" : "border-l-border",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-col gap-1">
                        <h2 className="text-base font-semibold">{r.title}</h2>
                        <p className="text-sm text-muted-foreground">
                          {APPROVAL_TYPE_LABELS[r.type]} · requested by {r.requestedBy.name} on{" "}
                          {formatDate(r.createdAt)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {r.amount && r.currency && <Badge variant="outline">{formatMoney(r.amount, r.currency)}</Badge>}
                        {STEP_UP_TYPES.has(r.type) && r.status === "pending" && (
                          <Badge variant="highlight">2FA to decide</Badge>
                        )}
                        <StatusBadge tone={STATUS_TONE[r.status]}>{r.status}</StatusBadge>
                      </div>
                    </div>
                    <p className="text-sm whitespace-pre-line">{r.reason}</p>
                    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                      <div>
                        <dt className="text-xs text-muted-foreground">Owner (approver)</dt>
                        <dd>{r.owner?.name ?? "—"}</dd>
                      </div>
                      {r.status === "pending" ? (
                        <>
                          <div>
                            <dt className="text-xs text-muted-foreground">Next action</dt>
                            <dd>{r.nextAction}</dd>
                          </div>
                          <div>
                            <dt className="text-xs text-muted-foreground">Due</dt>
                            <dd>
                              {r.nextActionDueAt && (
                                <StatusBadge tone={dueTone(r.nextActionDueAt, now)}>
                                  {formatDateTime(r.nextActionDueAt)}
                                </StatusBadge>
                              )}
                            </dd>
                          </div>
                        </>
                      ) : (
                        <div className="sm:col-span-2">
                          <dt className="text-xs text-muted-foreground">Decision</dt>
                          <dd>
                            {r.decidedBy ? `${r.decidedBy.name}, ` : ""}
                            {r.decidedAt ? formatDateTime(r.decidedAt) : ""}
                            {r.comment ? ` — “${r.comment}”` : ""}
                          </dd>
                        </div>
                      )}
                    </dl>
                    {r.escalatedAt && r.status === "pending" && (
                      <p className="text-xs text-muted-foreground">
                        Escalated on {formatDateTime(r.escalatedAt)} after waiting too long.
                      </p>
                    )}
                    {mineToDecide && <DecideForm id={r.id} version={r.version} />}
                    {mineToWithdraw && <WithdrawForm id={r.id} version={r.version} />}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}

        <Card>
          <CardHeader
            title="Away? Delegate your approvals"
            description="While you are on leave, approvals routed to you go to your delegate. Salary, contract and discount approvals only go to another Owner."
          />
          {myDelegations.length > 0 && (
            <ul className="mb-4 flex flex-col gap-2" aria-label="Your delegations">
              {myDelegations.map((d) => (
                <li
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3 text-sm"
                >
                  <span>
                    {d.from.name} → {d.to.name} · {formatDate(d.startsAt)} –{" "}
                    {formatDate(new Date(d.endsAt.getTime() - 1))} · {d.reason}
                  </span>
                  {d.fromUserId === actor.userId && <EndDelegationForm id={d.id} />}
                </li>
              ))}
            </ul>
          )}
          <DelegateForm people={people.filter((p) => p.id !== actor.userId)} />
        </Card>
      </div>
    </>
  );
}
