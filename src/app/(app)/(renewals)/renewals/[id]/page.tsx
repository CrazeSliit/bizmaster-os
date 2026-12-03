import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TIME_ZONE } from "@/config/brand";
import { requirePage } from "@/server/auth/next";
import { NotFoundError } from "@/server/errors";
import { hasArea } from "@/server/policies/access";
import { prisma } from "@/server/db";
import { activeUserOptions } from "@/server/services/users";
import { KIND_LABELS, LIVE, canRecordPayment, getRenewal } from "@/server/services/renewals";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { toDateKey } from "@/lib/workdays";
import { updateRenewalAction } from "../actions";
import { RenewalForm } from "../renewal-form";
import { ActivateForm, BudgetForm, CancelForm, MarkPaidForm, PrepareForm, ReviewForm } from "./forms";

export const metadata: Metadata = { title: "Renewal" };

export default async function RenewalDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const actor = await requirePage("app", "renewals.detail");
  const { id } = await params;
  const { created } = await searchParams;
  let data;
  try {
    data = await getRenewal(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const { item, tasks, approvals } = data;
  const canEdit = hasArea(actor, "renewals", "full");
  const canPay = canRecordPayment(actor);
  const live = LIVE.includes(item.status);
  const dueKey = item.renewalDate.toISOString().slice(0, 10);
  const todayKey = toDateKey(new Date(), TIME_ZONE);
  const [users, units, clients] = canEdit
    ? await Promise.all([
        activeUserOptions(actor),
        prisma.businessUnit.findMany({
          where: { active: true },
          select: { id: true, name: true },
          orderBy: { sortOrder: "asc" },
        }),
        prisma.company.findMany({
          where: { isClient: true, deletedAt: null },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
      ])
    : [[], [], []];
  const warnings = [
    !item.registeredToCompanyAccount && "Registered under a personal account — transfer it to a company-owned account.",
    !item.twoFactorHolder && "No one is recorded as holding the 2FA device for this account.",
    !item.credentialHolder && "No one is recorded as holding the login.",
    !item.vaultReference && "No password-manager entry recorded.",
    item.owner && item.owner.status !== "active" && "The owner has left — reassign it.",
  ].filter((w): w is string => !!w);

  return (
    <>
      <PageHeader
        eyebrow={`Renewals · ${item.number ?? ""}`}
        title={item.name}
        description={`${KIND_LABELS[item.kind]} · ${item.provider}${item.plan ? ` · ${item.plan}` : ""}`}
        icon="refresh-cw"
        accent="renewals"
      >
        <div className="flex flex-wrap gap-2">
          <StatusBadge
            tone={item.status === "due" || item.status === "lapsed" ? "danger" : "info"}
            className="bg-hero-foreground/10 text-hero-foreground"
          >
            {item.status.replace(/_/g, " ")}
          </StatusBadge>
          {item.autoRenew && (
            <Badge variant="outline" className="text-hero-foreground">
              Auto-renew on
            </Badge>
          )}
        </div>
      </PageHeader>
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Link href="/renewals" className="text-sm text-muted-foreground hover:text-foreground">
          ← All renewals
        </Link>
        {created && (
          <Callout tone="success" role="status">
            Added. Reminders are scheduled for {item.reminderOffsets.join(" / ")} days before{" "}
            {formatDate(item.renewalDate, "UTC")}.
          </Callout>
        )}
        {item.status === "lapsed" && (
          <Callout tone="danger" role="alert" title="Lapsed — the renewal date passed unpaid">
            Pay it now or record the decision to cancel.
          </Callout>
        )}
        {warnings.length > 0 && live && (
          <Callout tone="warning" title="Protect critical assets (REN-03)">
            <ul className="list-disc pl-5">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Callout>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title="Details" />
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <Item
                label="Renewal date"
                value={
                  <StatusBadge tone={dueTone(new Date(`${dueKey}T12:00:00Z`))}>
                    {formatDate(item.renewalDate, "UTC")}
                  </StatusBadge>
                }
              />
              <Item
                label="Cost per cycle"
                value={`${formatMoney(item.cost, item.currency)} · ${item.billingCycle.replace("_", "-")}${item.cycleMonths ? ` (${item.cycleMonths} months)` : ""}`}
              />
              <Item label="Owner" value={item.owner?.name ?? "—"} />
              <Item
                label="Next action"
                value={
                  item.nextAction
                    ? `${item.nextAction}${item.nextActionDueAt ? ` — by ${formatDate(item.nextActionDueAt)}` : ""}`
                    : "—"
                }
              />
              <Item label="Login held by" value={item.credentialHolder?.name ?? "—"} />
              <Item label="2FA device held by" value={item.twoFactorHolder?.name ?? "—"} />
              <Item label="Password-manager entry" value={item.vaultReference ?? "—"} />
              <Item
                label="Account"
                value={item.registeredToCompanyAccount ? "Company-owned" : "Personal — transfer needed"}
              />
              <Item label="Seats" value={item.seats ?? "—"} />
              <Item label="Reminders" value={`${item.reminderOffsets.join(" / ")} days before`} />
              <Item
                label="Paid by"
                value={item.ownership === "client_billable" ? "Client (BIZmaster renews for them)" : "BIZmaster"}
              />
              <Item label="Last audit" value={item.lastAuditAt ? formatDate(item.lastAuditAt) : "—"} />
            </dl>
            {item.notes && <p className="mt-4 text-sm whitespace-pre-line text-muted-foreground">{item.notes}</p>}
          </Card>

          <Card className="flex flex-col gap-4">
            <CardHeader title="Workflow (REN-02)" description="90 review → 60 budget → 30 prepare → 7 urgent → paid" />
            {item.status === "draft" && canEdit && (
              <ActivateForm
                id={item.id}
                version={item.version}
                users={users}
                renewalDate={dueKey}
                ownerId={item.ownerId}
              />
            )}
            {live && canEdit && <ReviewForm id={item.id} version={item.version} />}
            {live && hasArea(actor, "renewals", "limited") && (
              <BudgetForm id={item.id} version={item.version} currency={item.currency} cost={item.cost.toString()} />
            )}
            {live && item.status !== "payment_prepared" && hasArea(actor, "renewals", "limited") && (
              <PrepareForm id={item.id} version={item.version} />
            )}
            {live && canPay && (
              <MarkPaidForm
                id={item.id}
                version={item.version}
                amount={item.cost.toString()}
                today={todayKey}
                currency={item.currency}
              />
            )}
            {live && !canPay && (
              <p className="text-xs text-muted-foreground">
                Payment is recorded by Finance or an Owner, with the receipt (P-4).
              </p>
            )}
            {item.status !== "cancelled" && canEdit && <CancelForm id={item.id} version={item.version} />}
            {item.status === "cancelled" && (
              <Callout tone="neutral">Cancelled{item.cancelledReason ? `: ${item.cancelledReason}` : ""}.</Callout>
            )}
          </Card>
        </div>

        {canEdit && item.status !== "cancelled" && (
          <Disclosure title="Edit renewal" icon="chevron">
            <RenewalForm
              action={updateRenewalAction}
              users={users}
              units={units}
              clients={clients}
              submitLabel="Save changes"
              values={{
                id: item.id,
                version: item.version,
                kind: item.kind,
                name: item.name,
                provider: item.provider,
                plan: item.plan,
                ownerId: item.ownerId,
                credentialHolderUserId: item.credentialHolderUserId,
                twoFactorHolderUserId: item.twoFactorHolderUserId,
                vaultReference: item.vaultReference,
                ownership: item.ownership,
                clientCompanyId: item.clientCompanyId,
                cost: item.cost.toString(),
                currency: item.currency,
                fxRate: item.currency === "LKR" ? "" : item.fxRate.toString(),
                billingCycle: item.billingCycle,
                cycleMonths: item.cycleMonths,
                seats: item.seats,
                startDate: item.startDate?.toISOString().slice(0, 10) ?? null,
                renewalDate: dueKey,
                autoRenew: item.autoRenew,
                registeredToCompanyAccount: item.registeredToCompanyAccount,
                reminderOffsets: item.reminderOffsets.join(", "),
                businessUnitId: item.businessUnitId,
                notes: item.notes,
              }}
            />
          </Disclosure>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Tasks" description="Created by the reminder schedule and decisions" />
            {tasks.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No tasks yet — the first reminder fires {item.reminderOffsets[0]} days before the renewal date.
              </p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {tasks.map((t) => (
                  <li
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3 py-2"
                  >
                    <span
                      className={
                        t.status === "done" || t.status === "cancelled" ? "text-muted-foreground line-through" : ""
                      }
                    >
                      {t.title}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t.owner?.name} · {t.dueAt ? formatDate(t.dueAt) : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {approvals.length > 0 && (
              <div className="mt-4 flex flex-col gap-2">
                <h3 className="text-sm font-semibold">Approvals</h3>
                {approvals.map((a) => (
                  <Link
                    key={a.id}
                    href={`/approvals?focus=${a.id}`}
                    className="flex justify-between rounded-xl border border-border px-3 py-2 text-sm hover:bg-muted"
                  >
                    {a.title}
                    <StatusBadge
                      tone={a.status === "approved" ? "success" : a.status === "pending" ? "warning" : "neutral"}
                    >
                      {a.status}
                    </StatusBadge>
                  </Link>
                ))}
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="History" />
            {item.events.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing has happened yet.</p>
            ) : (
              <TableWrap label="Renewal history">
                <thead>
                  <tr>
                    <th className={th}>When</th>
                    <th className={th}>Step</th>
                    <th className={th}>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {item.events.map((e) => (
                    <tr key={e.id}>
                      <td className={`${td} whitespace-nowrap`}>{formatDateTime(e.createdAt)}</td>
                      <td className={td}>{e.stage.replace(/_/g, " ")}</td>
                      <td className={td}>
                        {[
                          e.decision?.replace(/_/g, " "),
                          e.amount ? formatMoney(e.amount, e.currency ?? item.currency) : null,
                          e.note,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        {e.receiptFileId && (
                          <a
                            href={`/api/files/${e.receiptFileId}`}
                            className="ml-2 underline underline-offset-4"
                            target="_blank"
                            rel="noreferrer"
                          >
                            Receipt
                          </a>
                        )}
                        {e.expenseId && (
                          <Link
                            href={`/finance/expenses?focus=${e.expenseId}`}
                            className="ml-2 underline underline-offset-4"
                          >
                            Expense
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function Item({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}
