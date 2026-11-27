"use client";

import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { decideAction, delegateAction, endDelegationAction, withdrawAction } from "./actions";

export function DecideForm({ id, version }: { id: string; version: number }) {
  return (
    <ActionForm action={decideAction} aria-label="Decide this request">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      {/* The decision is a field, not the clicked button, so it survives the step-up resubmit. */}
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-2 text-sm font-medium">Decision</legend>
        <label className="flex min-h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm has-[:checked]:bg-accent-soft">
          <input type="radio" name="decision" value="approve" required className="accent-primary" />
          Approve
        </label>
        <label className="flex min-h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm has-[:checked]:bg-accent-soft">
          <input type="radio" name="decision" value="reject" required className="accent-primary" />
          Reject
        </label>
      </fieldset>
      <Field label="Comment" htmlFor={`comment-${id}`} hint="Required when rejecting — the requester sees it.">
        <Textarea id={`comment-${id}`} name="comment" maxLength={2000} />
      </Field>
      <div>
        <SubmitButton pendingLabel="Saving…">Submit decision</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function WithdrawForm({ id, version }: { id: string; version: number }) {
  return (
    <ActionForm action={withdrawAction} aria-label="Withdraw this request">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <div>
        <SubmitButton variant="outline" pendingLabel="Withdrawing…">
          Withdraw request
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function DelegateForm({ people }: { people: { id: string; name: string }[] }) {
  return (
    <ActionForm action={delegateAction} resetOnSuccess aria-label="Delegate approvals">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Delegate" htmlFor="toUserId">
          <Select id="toUserId" name="toUserId" required defaultValue="">
            <option value="" disabled>
              Choose a person
            </option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reason" htmlFor="reason">
          <Input id="reason" name="reason" placeholder="Annual leave" required maxLength={200} />
        </Field>
        <Field label="First day" htmlFor="startsOn">
          <Input id="startsOn" name="startsOn" type="date" required />
        </Field>
        <Field label="Last day" htmlFor="endsOn">
          <Input id="endsOn" name="endsOn" type="date" required />
        </Field>
      </div>
      <div>
        <SubmitButton pendingLabel="Saving…">Save delegation</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EndDelegationForm({ id }: { id: string }) {
  return (
    <ActionForm action={endDelegationAction} showMessage={false} aria-label="End delegation">
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant="ghost" pendingLabel="Ending…">
        End now
      </SubmitButton>
    </ActionForm>
  );
}
