"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { adoptionAction } from "./actions";

type Option = { id: string; name: string };
type Variant = "primary" | "outline" | "ghost" | "destructive";

export function AdoptionStep({
  step,
  label,
  variant = "outline",
  hidden,
  children,
  resetOnSuccess,
  showMessage,
}: {
  step: string;
  label: string;
  variant?: Variant;
  hidden?: Record<string, string>;
  children?: React.ReactNode;
  resetOnSuccess?: boolean;
  showMessage?: boolean;
}) {
  return (
    <ActionForm action={adoptionAction} aria-label={label} resetOnSuccess={resetOnSuccess} showMessage={showMessage}>
      <input type="hidden" name="step" value={step} />
      {Object.entries(hidden ?? {}).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {children}
      <div>
        <SubmitButton variant={variant} size="sm">
          {label}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ToolForm({ users, me, canRecord }: { users: Option[]; me: string; canRecord: boolean }) {
  return (
    <ActionForm action={adoptionAction} resetOnSuccess aria-label="Add a tool">
      {(state) => (
        <>
          <input type="hidden" name="step" value="tool" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Tool" htmlFor="tl-name" error={fieldError(state, "name")}>
              <Input id="tl-name" name="name" required maxLength={120} />
            </Field>
            <Field label="Owner" htmlFor="tl-owner">
              <Select id="tl-owner" name="ownerId" defaultValue={me}>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="System-of-record category" htmlFor="tl-sor" hint="e.g. accounting, files, chat">
              <Input id="tl-sor" name="sorCategory" required maxLength={40} />
            </Field>
            <Field label="Why we need it" htmlFor="tl-reason">
              <Input id="tl-reason" name="reason" required maxLength={500} />
            </Field>
            <Field label="Data it holds" htmlFor="tl-data">
              <Input id="tl-data" name="dataStored" required maxLength={500} />
            </Field>
          </div>
          {canRecord && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="existing" /> Already in use — record it without an approval
            </label>
          )}
          <div>
            <SubmitButton variant="outline" size="sm">
              {canRecord ? "Add tool" : "Request this tool"}
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function FeedbackForm() {
  return (
    <ActionForm action={adoptionAction} resetOnSuccess aria-label="Give feedback">
      <input type="hidden" name="step" value="feedback" />
      <Field label="What gets in your way?" htmlFor="fb-msg">
        <Textarea id="fb-msg" name="message" required className="min-h-20" />
      </Field>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="How useful is the system? (1–5)" htmlFor="fb-rating">
          <Select id="fb-rating" name="rating" defaultValue="">
            <option value="">—</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </Select>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox name="anonymous" /> Send anonymously
        </label>
        <SubmitButton size="sm">Send feedback</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function RiskForm({
  risk,
  users,
}: {
  risk: { id: string; status: string; ownerId: string; mitigation: string; reviewDate: string };
  users: Option[];
}) {
  const p = `rk-${risk.id}`;
  return (
    <AdoptionStep step="risk" label="Save" hidden={{ id: risk.id }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Status" htmlFor={`${p}-st`}>
          <Select id={`${p}-st`} name="status" defaultValue={risk.status}>
            <option value="open">Open</option>
            <option value="monitoring">Monitoring</option>
            <option value="closed">Closed</option>
          </Select>
        </Field>
        <Field label="Owner" htmlFor={`${p}-ow`}>
          <Select id={`${p}-ow`} name="ownerId" defaultValue={risk.ownerId}>
            <option value="">—</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Review on" htmlFor={`${p}-rv`}>
          <Input id={`${p}-rv`} name="reviewDate" type="date" defaultValue={risk.reviewDate} />
        </Field>
      </div>
      <Field label="Mitigation" htmlFor={`${p}-mi`}>
        <Textarea id={`${p}-mi`} name="mitigation" defaultValue={risk.mitigation} className="min-h-16" />
      </Field>
    </AdoptionStep>
  );
}

export function TargetsForm({ targets }: { targets: Record<string, number> }) {
  const labels: Record<string, string> = {
    openOppsComplete: "Open opps complete (%)",
    leadsContacted: "Leads contacted in 1 day (%)",
    renewalsOnTime: "Renewals on time (%)",
    expensesComplete: "Expenses complete (%)",
    overdueTasks7d: "Tasks > 7 days late (max)",
  };
  return (
    <AdoptionStep step="targets" label="Save targets">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {Object.entries(labels).map(([k, l]) => (
          <Field key={k} label={l} htmlFor={`tg-${k}`}>
            <Input id={`tg-${k}`} name={k} inputMode="decimal" defaultValue={targets[k]} />
          </Field>
        ))}
      </div>
    </AdoptionStep>
  );
}

export function RestoreTestForm({ today }: { today: string }) {
  return (
    <AdoptionStep step="restore" label="Record the restore test" resetOnSuccess>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Tested on" htmlFor="rt-date">
          <Input id="rt-date" name="testedOn" type="date" defaultValue={today} max={today} required />
        </Field>
        <Field label="Result" htmlFor="rt-result">
          <Select id="rt-result" name="result" defaultValue="pass">
            <option value="pass">Pass — data restored and checked</option>
            <option value="fail">Fail</option>
          </Select>
        </Field>
      </div>
      <Field label="What was restored and checked" htmlFor="rt-notes">
        <Textarea id="rt-notes" name="notes" required className="min-h-16" />
      </Field>
    </AdoptionStep>
  );
}
