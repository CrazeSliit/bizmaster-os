"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import {
  addTermAction,
  adjustLedgerAction,
  approvePayoutAction,
  createOrderAction,
  createPayoutAction,
  holdEntryAction,
  orderStatusAction,
  payPayoutAction,
  rejectPayoutAction,
  savePartnerAction,
} from "@/app/(app)/(command)/command/partner-actions";

interface Option {
  id: string;
  name: string;
}

function Options({ items, empty }: { items: Option[]; empty: string }) {
  return (
    <>
      <option value="">{empty}</option>
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </>
  );
}

export function PartnerForm({
  partner,
}: {
  partner?: {
    id: string;
    version: number;
    name: string;
    services: string;
    apiStatus: string;
    slaDays: number | null;
    active: boolean;
  };
}) {
  const id = partner?.id ?? "new";
  return (
    <ActionForm
      action={savePartnerAction}
      resetOnSuccess={!partner}
      aria-label={partner ? `Edit ${partner.name}` : "Add a partner"}
    >
      {(state) => (
        <>
          {partner && <input type="hidden" name="id" value={partner.id} />}
          {partner && <input type="hidden" name="version" value={partner.version} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Name" htmlFor={`${id}-pname`} error={fieldError(state, "name")}>
              <Input id={`${id}-pname`} name="name" required maxLength={120} defaultValue={partner?.name ?? ""} />
            </Field>
            <Field label="Services" htmlFor={`${id}-pserv`} error={fieldError(state, "services")}>
              <Input
                id={`${id}-pserv`}
                name="services"
                required
                maxLength={300}
                defaultValue={partner?.services ?? ""}
              />
            </Field>
            <Field label="API" htmlFor={`${id}-papi`}>
              <Select id={`${id}-papi`} name="apiStatus" defaultValue={partner?.apiStatus ?? "none"}>
                <option value="none">No API</option>
                <option value="sandbox">Sandbox</option>
                <option value="live">API live</option>
              </Select>
            </Field>
            <Field label="Delivery SLA (days)" htmlFor={`${id}-psla`} error={fieldError(state, "slaDays")}>
              <Input
                id={`${id}-psla`}
                name="slaDays"
                type="number"
                min={1}
                max={365}
                defaultValue={partner?.slaDays ?? ""}
              />
            </Field>
          </div>
          {partner && (
            <label htmlFor={`${id}-pactive`} className="flex min-h-11 items-center gap-2 text-sm">
              <Checkbox id={`${id}-pactive`} name="active" defaultChecked={partner.active} />
              Active (a closed partner gets no new orders)
            </label>
          )}
          <div>
            <SubmitButton variant={partner ? "outline" : undefined}>
              {partner ? "Save partner" : "Add partner"}
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function TermForm({ partnerId, services, today }: { partnerId: string; services: Option[]; today: string }) {
  const id = `t-${partnerId}`;
  return (
    <ActionForm action={addTermAction} resetOnSuccess aria-label="Add terms">
      {(state) => (
        <>
          <input type="hidden" name="partnerId" value={partnerId} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Service" htmlFor={`${id}-s`} error={fieldError(state, "catalogItemId")}>
              <Select id={`${id}-s`} name="catalogItemId" defaultValue="">
                <Options items={services} empty="All other services" />
              </Select>
            </Field>
            <Field label="How they are paid" htmlFor={`${id}-k`} error={fieldError(state, "kind")}>
              <Select id={`${id}-k`} name="kind" required defaultValue="">
                <option value="">Choose…</option>
                <option value="percent_of_sale">% of sale</option>
                <option value="fixed">Fixed amount per order</option>
                <option value="profit_share">Base cost + profit share</option>
              </Select>
            </Field>
            <Field
              label="Percentage"
              htmlFor={`${id}-p`}
              hint="For % of sale and profit share"
              error={fieldError(state, "pct")}
            >
              <Input id={`${id}-p`} name="pct" inputMode="decimal" maxLength={6} />
            </Field>
            <Field
              label="Fixed amount (LKR)"
              htmlFor={`${id}-f`}
              hint="For a fixed amount"
              error={fieldError(state, "fixedAmount")}
            >
              <Input id={`${id}-f`} name="fixedAmount" inputMode="decimal" maxLength={14} />
            </Field>
            <Field
              label="Base cost (LKR)"
              htmlFor={`${id}-b`}
              hint="For profit share"
              error={fieldError(state, "baseCost")}
            >
              <Input id={`${id}-b`} name="baseCost" inputMode="decimal" maxLength={14} />
            </Field>
            <Field
              label="Direct costs (LKR)"
              htmlFor={`${id}-d`}
              hint="For profit share, e.g. gateway fees"
              error={fieldError(state, "directCost")}
            >
              <Input id={`${id}-d`} name="directCost" inputMode="decimal" maxLength={14} />
            </Field>
            <Field
              label="From"
              htmlFor={`${id}-e`}
              hint="Deals won from this day on"
              error={fieldError(state, "effectiveFrom")}
            >
              <Input id={`${id}-e`} name="effectiveFrom" type="date" required defaultValue={today} />
            </Field>
            <Field label="Note" htmlFor={`${id}-n`}>
              <Input id={`${id}-n`} name="note" maxLength={300} />
            </Field>
          </div>
          <div>
            <SubmitButton variant="outline">Add terms</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function OrderForm({ partners, lines }: { partners: Option[]; lines: { id: string; label: string }[] }) {
  return (
    <ActionForm action={createOrderAction} resetOnSuccess aria-label="Give a sold line to a partner">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Sold line" htmlFor="po-line" error={fieldError(state, "dealLineId")}>
              <Select id="po-line" name="dealLineId" required defaultValue="">
                <Options items={lines.map((l) => ({ id: l.id, name: l.label }))} empty="Choose…" />
              </Select>
            </Field>
            <Field label="Partner" htmlFor="po-partner" error={fieldError(state, "partnerId")}>
              <Select id="po-partner" name="partnerId" required defaultValue="">
                <Options items={partners} empty="Choose…" />
              </Select>
            </Field>
            <Field label="Deliver by" htmlFor="po-due" error={fieldError(state, "dueOn")}>
              <Input id="po-due" name="dueOn" type="date" />
            </Field>
          </div>
          <div>
            <SubmitButton>Record order</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

const NEXT: Record<string, { value: string; label: string }[]> = {
  to_deliver: [
    { value: "in_progress", label: "Started" },
    { value: "cancelled", label: "Cancelled" },
  ],
  in_progress: [
    { value: "active", label: "Delivered" },
    { value: "cancelled", label: "Cancelled" },
  ],
  active: [{ value: "cancelled", label: "Cancelled" }],
};

export function OrderStatusForm({ order }: { order: { id: string; version: number; status: string; label: string } }) {
  return (
    <ActionForm
      action={orderStatusAction}
      aria-label={`Update ${order.label}`}
      className="flex-row flex-wrap items-end gap-2"
    >
      <input type="hidden" name="id" value={order.id} />
      <input type="hidden" name="version" value={order.version} />
      <Field label="Now" htmlFor={`os-${order.id}`}>
        <Select id={`os-${order.id}`} name="status" defaultValue={NEXT[order.status]?.[0]?.value}>
          {(NEXT[order.status] ?? []).map((n) => (
            <option key={n.value} value={n.value}>
              {n.label}
            </option>
          ))}
        </Select>
      </Field>
      <SubmitButton size="sm" variant="outline">
        Update
      </SubmitButton>
    </ActionForm>
  );
}

export function LedgerForms({
  partnerId,
  lines,
}: {
  partnerId: string;
  lines: { id: string; label: string; held: boolean }[];
}) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <ActionForm action={adjustLedgerAction} resetOnSuccess aria-label="Add an adjustment">
        {(state) => (
          <>
            <input type="hidden" name="partnerId" value={partnerId} />
            <Field
              label="Adjustment (LKR)"
              htmlFor={`ad-${partnerId}`}
              hint="Negative takes away"
              error={fieldError(state, "amount")}
            >
              <Input id={`ad-${partnerId}`} name="amount" required maxLength={15} />
            </Field>
            <Field label="Reason" htmlFor={`ar-${partnerId}`} error={fieldError(state, "reason")}>
              <Input id={`ar-${partnerId}`} name="reason" required maxLength={300} />
            </Field>
            <div>
              <SubmitButton size="sm" variant="outline">
                Add adjustment
              </SubmitButton>
            </div>
          </>
        )}
      </ActionForm>
      {lines.length > 0 && (
        <ActionForm action={holdEntryAction} resetOnSuccess aria-label="Hold or release a line">
          {(state) => (
            <>
              <Field label="Disputed line" htmlFor={`hl-${partnerId}`} error={fieldError(state, "entry")}>
                <Select id={`hl-${partnerId}`} name="entry" required defaultValue="">
                  <option value="">Choose…</option>
                  {lines.map((l) => (
                    <option key={l.id} value={`${l.id}:${l.held ? "held" : "free"}`}>
                      {l.held ? "Release: " : "Hold: "}
                      {l.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Reason" htmlFor={`hr-${partnerId}`} error={fieldError(state, "reason")}>
                <Input id={`hr-${partnerId}`} name="reason" required maxLength={300} />
              </Field>
              <div>
                <SubmitButton size="sm" variant="outline">
                  Hold or release
                </SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      )}
    </div>
  );
}

export function PreparePayoutForm({ partnerId }: { partnerId: string }) {
  return (
    <ActionForm action={createPayoutAction} aria-label="Prepare a payout">
      <input type="hidden" name="partnerId" value={partnerId} />
      <div>
        <SubmitButton size="sm" variant="outline" pendingLabel="Preparing…">
          Prepare payout
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function PayoutForms({
  payout,
  today,
}: {
  payout: { id: string; version: number; canApprove: boolean; canReject: boolean; canPay: boolean };
  today: string;
}) {
  const hidden = (
    <>
      <input type="hidden" name="id" value={payout.id} />
      <input type="hidden" name="version" value={payout.version} />
    </>
  );
  return (
    <div className="flex flex-wrap items-end gap-4">
      {payout.canApprove && (
        <ActionForm action={approvePayoutAction} aria-label="Approve the payout">
          {hidden}
          <div>
            <SubmitButton size="sm" pendingLabel="Approving…">
              Approve
            </SubmitButton>
          </div>
        </ActionForm>
      )}
      {payout.canReject && (
        <ActionForm
          action={rejectPayoutAction}
          aria-label="Reject the payout"
          className="flex-row flex-wrap items-end gap-2"
        >
          {(state) => (
            <>
              {hidden}
              <Field label="Why reject?" htmlFor={`rp-${payout.id}`} error={fieldError(state, "reason")}>
                <Input id={`rp-${payout.id}`} name="reason" required maxLength={300} />
              </Field>
              <SubmitButton size="sm" variant="outline">
                Reject
              </SubmitButton>
            </>
          )}
        </ActionForm>
      )}
      {payout.canPay && (
        <ActionForm
          action={payPayoutAction}
          aria-label="Record the payout as paid"
          className="flex-row flex-wrap items-end gap-2"
        >
          {(state) => (
            <>
              {hidden}
              <Field label="Paid on" htmlFor={`pp-${payout.id}`} error={fieldError(state, "paidOn")}>
                <Input id={`pp-${payout.id}`} name="paidOn" type="date" required defaultValue={today} max={today} />
              </Field>
              <Field label="Bank reference" htmlFor={`pr-${payout.id}`} error={fieldError(state, "reference")}>
                <Input id={`pr-${payout.id}`} name="reference" required maxLength={120} />
              </Field>
              <SubmitButton size="sm" variant="outline">
                Record as paid
              </SubmitButton>
            </>
          )}
        </ActionForm>
      )}
    </div>
  );
}
