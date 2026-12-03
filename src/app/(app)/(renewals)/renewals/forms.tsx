"use client";

import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { Callout, StatusBadge } from "@/components/ui/status";
import { bulkDomainsAction, completeAuditAction, openAuditAction, reviewAuditItemAction } from "./actions";

export function BulkDomainsForm({ users }: { users: { id: string; name: string }[] }) {
  return (
    <ActionForm action={bulkDomainsAction} resetOnSuccess aria-label="Bulk add domains">
      <Field label="Domains, one per line" htmlFor="lines">
        <Textarea
          id="lines"
          name="lines"
          required
          className="min-h-40 font-mono text-xs"
          placeholder={"bizmastersolutions.lk, 2027-03-01, LK Domain Registry, 4500\nagentbizny.com"}
        />
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Default provider" htmlFor="bulk-provider">
          <Input id="bulk-provider" name="provider" placeholder="Used when a line has none" />
        </Field>
        <Field label="Default cost (LKR)" htmlFor="bulk-cost">
          <Input id="bulk-cost" name="cost" inputMode="decimal" />
        </Field>
        <Field label="Owner" htmlFor="bulk-owner" hint="With an owner, lines that have a date go live at once">
          <Select id="bulk-owner" name="ownerId" defaultValue="">
            <option value="">— leave as drafts —</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div>
        <SubmitButton pendingLabel="Adding…">Add domains</SubmitButton>
      </div>
    </ActionForm>
  );
}

interface AuditItemView {
  id: string;
  renewalId: string;
  name: string;
  kind: string;
  cost: string;
  seats: number | null;
  outcome: string | null;
  valueScore: number | null;
  stillUsed: boolean | null;
}

export function AuditPanel({
  audits,
  canEdit,
}: {
  audits: { id: string; period: string; status: string; items: AuditItemView[] }[];
  canEdit: boolean;
}) {
  const open = audits.find((a) => a.status === "open");
  return (
    <div className="flex flex-col gap-4">
      {!open && (
        <Card>
          <CardHeader
            title="No audit open"
            description="The audit opens by itself on the first working day of January, April, July and October. For each subscription: still used? seats used vs paid? cost vs value? owner confirmed? → keep, reduce seats or cancel."
          />
          {canEdit && (
            <ActionForm action={openAuditAction} aria-label="Open this quarter's audit">
              <div>
                <SubmitButton variant="outline">Open this quarter&apos;s audit now</SubmitButton>
              </div>
            </ActionForm>
          )}
        </Card>
      )}
      {open && (
        <Card>
          <CardHeader
            title={`Subscription audit ${open.period}`}
            description={`${open.items.filter((i) => i.outcome).length} of ${open.items.length} reviewed`}
          />
          {open.items.length === 0 && <Callout tone="info">No active subscriptions to review this quarter.</Callout>}
          <ul className="flex flex-col gap-3">
            {open.items.map((i) => (
              <li key={i.id} className="rounded-xl border border-border p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <Link href={`/renewals/${i.renewalId}`} className="font-medium hover:underline">
                    {i.name}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    {i.kind} · {i.cost}
                    {i.seats ? ` · ${i.seats} seats` : ""}
                  </span>
                  {i.outcome && (
                    <StatusBadge tone={i.outcome === "keep" ? "success" : "warning"}>{i.outcome}</StatusBadge>
                  )}
                </div>
                {canEdit && !i.outcome && (
                  <ActionForm action={reviewAuditItemAction} aria-label={`Review ${i.name}`}>
                    <input type="hidden" name="itemId" value={i.id} />
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <Field label="Still used?" htmlFor={`used-${i.id}`}>
                        <Select id={`used-${i.id}`} name="stillUsed" defaultValue="yes">
                          <option value="yes">Yes</option>
                          <option value="no">No</option>
                        </Select>
                      </Field>
                      <Field label="Seats used" htmlFor={`seats-${i.id}`}>
                        <Input id={`seats-${i.id}`} name="seatsUsed" type="number" min={0} />
                      </Field>
                      <Field label="Value vs cost (1–5)" htmlFor={`score-${i.id}`}>
                        <Select id={`score-${i.id}`} name="valueScore" defaultValue="3">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="Outcome" htmlFor={`outcome-${i.id}`}>
                        <Select id={`outcome-${i.id}`} name="outcome" defaultValue="keep">
                          <option value="keep">Keep</option>
                          <option value="reduce">Reduce seats</option>
                          <option value="cancel">Cancel</option>
                        </Select>
                      </Field>
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox name="ownerConfirmed" />
                      Owner confirmed
                    </label>
                    <div>
                      <SubmitButton size="sm">Save review</SubmitButton>
                    </div>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            <ActionForm action={completeAuditAction} aria-label="Complete the audit" className="mt-4">
              <input type="hidden" name="auditId" value={open.id} />
              <div>
                <SubmitButton>Complete audit</SubmitButton>
              </div>
            </ActionForm>
          )}
        </Card>
      )}
      {audits.filter((a) => a.status !== "open").length > 0 && (
        <Card>
          <CardHeader title="Past audits" />
          <TableWrap label="Past audits">
            <thead>
              <tr>
                <th className={th}>Quarter</th>
                <th className={th}>Kept</th>
                <th className={th}>Reduced</th>
                <th className={th}>Cancelled</th>
              </tr>
            </thead>
            <tbody>
              {audits
                .filter((a) => a.status !== "open")
                .map((a) => (
                  <tr key={a.id}>
                    <td className={td}>{a.period}</td>
                    <td className={td}>{a.items.filter((i) => i.outcome === "keep").length}</td>
                    <td className={td}>{a.items.filter((i) => i.outcome === "reduce").length}</td>
                    <td className={td}>{a.items.filter((i) => i.outcome === "cancel").length}</td>
                  </tr>
                ))}
            </tbody>
          </TableWrap>
        </Card>
      )}
    </div>
  );
}
