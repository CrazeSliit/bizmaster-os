"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { activateAction, budgetAction, cancelAction, markPaidAction, prepareAction, reviewAction } from "../actions";

function Hidden({ id, version }: { id: string; version: number }) {
  return (
    <>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
    </>
  );
}

export function ActivateForm({
  id,
  version,
  users,
  renewalDate,
  ownerId,
}: {
  id: string;
  version: number;
  users: { id: string; name: string }[];
  renewalDate: string;
  ownerId: string | null;
}) {
  return (
    <ActionForm action={activateAction} aria-label="Activate draft">
      <p className="text-sm text-muted-foreground">
        This is a draft. Confirm the owner and the renewal date to start reminders.
      </p>
      <Hidden id={id} version={version} />
      <Field label="Owner" htmlFor="act-owner">
        <Select id="act-owner" name="ownerId" defaultValue={ownerId ?? ""} required>
          <option value="">— choose —</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Renewal date" htmlFor="act-date">
        <Input id="act-date" name="renewalDate" type="date" defaultValue={renewalDate} required />
      </Field>
      <div>
        <SubmitButton>Activate</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ReviewForm({ id, version }: { id: string; version: number }) {
  return (
    <ActionForm action={reviewAction} aria-label="Review need and price">
      <Hidden id={id} version={version} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">90-day review: still needed at this price?</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="decision" value="keep" required className="accent-primary" /> Keep it
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="decision" value="cancel" required className="accent-primary" /> Not needed — cancel
        </label>
      </fieldset>
      <Field label="Reason / note" htmlFor="rev-reason" hint="Required when cancelling">
        <Input id="rev-reason" name="reason" maxLength={300} />
      </Field>
      <div>
        <SubmitButton variant="outline" size="sm">
          Record review
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function BudgetForm({
  id,
  version,
  currency,
  cost,
}: {
  id: string;
  version: number;
  currency: string;
  cost: string;
}) {
  return (
    <ActionForm action={budgetAction} aria-label="Confirm budget">
      <Hidden id={id} version={version} />
      <Field
        label={`60-day budget: new price (${currency})`}
        htmlFor="budget-cost"
        hint={`Leave empty to confirm ${currency} ${cost}. A higher price goes for approval.`}
      >
        <Input id="budget-cost" name="newCost" inputMode="decimal" />
      </Field>
      <div>
        <SubmitButton variant="outline" size="sm">
          Confirm budget
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function PrepareForm({ id, version }: { id: string; version: number }) {
  return (
    <ActionForm action={prepareAction} aria-label="Prepare payment">
      <Hidden id={id} version={version} />
      <div>
        <SubmitButton variant="outline" size="sm">
          Mark payment prepared (30-day step)
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function MarkPaidForm({
  id,
  version,
  amount,
  today,
  currency,
}: {
  id: string;
  version: number;
  amount: string;
  today: string;
  currency: string;
}) {
  return (
    <ActionForm action={markPaidAction} aria-label="Record payment">
      {(state) => (
        <>
          <Hidden id={id} version={version} />
          <p className="text-sm font-medium">Record the payment (Finance)</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label={`Amount paid (${currency})`} htmlFor="paid-amount" error={fieldError(state, "amount")}>
              <Input id="paid-amount" name="amount" inputMode="decimal" defaultValue={amount} required />
            </Field>
            <Field label="Paid on" htmlFor="paid-on" error={fieldError(state, "paidOn")}>
              <Input id="paid-on" name="paidOn" type="date" defaultValue={today} max={today} required />
            </Field>
          </div>
          <Field label="Receipt (PDF or photo)" htmlFor="paid-receipt" error={fieldError(state, "receipt")}>
            <Input
              id="paid-receipt"
              name="receipt"
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp"
              capture="environment"
              required
              className="py-2"
            />
          </Field>
          <Field label="Note" htmlFor="paid-note">
            <Input id="paid-note" name="note" maxLength={300} />
          </Field>
          <div>
            <SubmitButton size="sm">Mark paid</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function CancelForm({ id, version }: { id: string; version: number }) {
  return (
    <details className="rounded-xl border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Cancel this renewal</summary>
      <ActionForm action={cancelAction} aria-label="Cancel renewal" className="mt-3">
        <Hidden id={id} version={version} />
        <Field label="Why is it no longer needed?" htmlFor="cancel-reason">
          <Textarea id="cancel-reason" name="reason" required minLength={5} maxLength={300} />
        </Field>
        <div>
          <SubmitButton variant="destructive" size="sm">
            Cancel renewal
          </SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}
