"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Input, Select } from "@/components/ui/form";
import {
  approvePayAction,
  createPayAction,
  markPaidAction,
  rejectPayAction,
} from "@/app/(app)/(command)/command/pay-actions";

interface Entry {
  id: string;
  version: number;
  label: string;
}

const Hidden = ({ e }: { e: Entry }) => (
  <>
    <input type="hidden" name="id" value={e.id} />
    <input type="hidden" name="version" value={e.version} />
  </>
);

/** Step 1 and 2 of 16H: choose the person and type, then the amount and the reason. */
export function AddPayForm({
  month,
  employees,
  partners,
  corrections,
}: {
  month: string;
  employees: { id: string; name: string }[];
  partners: { id: string; name: string }[];
  corrections: { id: string; label: string }[];
}) {
  return (
    <ActionForm action={createPayAction} resetOnSuccess aria-label="Add a pay entry">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Person or partner" htmlFor="pay-person" error={fieldError(state, "employeeId")}>
              <Select id="pay-person" name="payee" required defaultValue="">
                <option value="">Choose…</option>
                <optgroup label="People">
                  {employees.map((p) => (
                    <option key={p.id} value={`employee:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
                {partners.length > 0 && (
                  <optgroup label="Partners">
                    {partners.map((p) => (
                      <option key={p.id} value={`partner:${p.id}`}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
            </Field>
            <Field
              label="Type"
              htmlFor="pay-type"
              hint="Salary and promotion come from payroll; partner commission from the ledger"
              error={fieldError(state, "type")}
            >
              <Select id="pay-type" name="type" required defaultValue="">
                <option value="">Choose…</option>
                <option value="commission">Commission</option>
                <option value="incentive">Incentive</option>
                <option value="bonus">Bonus</option>
              </Select>
            </Field>
            <Field label="Month" htmlFor="pay-month" error={fieldError(state, "month")}>
              <Input id="pay-month" name="month" type="month" required defaultValue={month} />
            </Field>
            <Field label="Amount (LKR)" htmlFor="pay-amount" error={fieldError(state, "amount")}>
              <Input id="pay-amount" name="amount" inputMode="decimal" required maxLength={14} />
            </Field>
            <Field
              label="Reason"
              htmlFor="pay-reason"
              hint="Target reached, sales of the month, project delivered on time …"
              error={fieldError(state, "reason")}
            >
              <Input id="pay-reason" name="reason" required maxLength={300} />
            </Field>
            <Field
              label="Corrects"
              htmlFor="pay-corrects"
              hint="Only for a correction; the amount may then be negative"
              error={fieldError(state, "correctsId")}
            >
              <Select id="pay-corrects" name="correctsId" defaultValue="">
                <option value="">Not a correction</option>
                {corrections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div>
            <SubmitButton>Add entry</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function ApprovePayForm({ entry }: { entry: Entry }) {
  return (
    <ActionForm action={approvePayAction} aria-label={`Approve ${entry.label}`}>
      <Hidden e={entry} />
      <div>
        <SubmitButton size="sm" pendingLabel="Approving…">
          Approve
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function RejectPayForm({ entry, withdraw }: { entry: Entry; withdraw: boolean }) {
  return (
    <ActionForm
      action={rejectPayAction}
      aria-label={`${withdraw ? "Withdraw" : "Reject"} ${entry.label}`}
      className="flex-row flex-wrap items-end gap-2"
    >
      {(state) => (
        <>
          <Hidden e={entry} />
          <Field
            label={withdraw ? "Why withdraw?" : "Why reject?"}
            htmlFor={`no-${entry.id}`}
            error={fieldError(state, "reason")}
          >
            <Input id={`no-${entry.id}`} name="reason" required maxLength={300} />
          </Field>
          <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">
            {withdraw ? "Withdraw" : "Reject"}
          </SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

export function MarkPaidForm({ entry, today }: { entry: Entry; today: string }) {
  return (
    <ActionForm
      action={markPaidAction}
      aria-label={`Record payment of ${entry.label}`}
      className="flex-row flex-wrap items-end gap-2"
    >
      {(state) => (
        <>
          <Hidden e={entry} />
          <Field label="Paid on" htmlFor={`on-${entry.id}`} error={fieldError(state, "paidOn")}>
            <Input id={`on-${entry.id}`} name="paidOn" type="date" required defaultValue={today} max={today} />
          </Field>
          <Field label="With" htmlFor={`via-${entry.id}`} error={fieldError(state, "via")}>
            <Select id={`via-${entry.id}`} name="via" required defaultValue="payroll">
              <option value="payroll">Payroll run</option>
              <option value="payout">Payout</option>
            </Select>
          </Field>
          <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">
            Record as paid
          </SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
