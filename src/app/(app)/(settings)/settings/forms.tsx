"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { Callout } from "@/components/ui/status";
import {
  addHolidayAction,
  deleteHolidayAction,
  importHolidaysAction,
  saveApprovalTimingAction,
  saveDigestAction,
  saveDueDateShiftAction,
  savePrefixesAction,
  saveModuleSettingAction,
  saveRuleAction,
  saveWorkingWeekAction,
} from "./actions";

const DAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [7, "Sun"],
] as const;

function ReadOnlyNote({ disabled }: { disabled: boolean }) {
  return disabled ? <p className="text-xs text-muted-foreground">Only an Owner can change this.</p> : null;
}

export function WorkingWeekForm({
  value,
  version,
  disabled,
}: {
  value: { workDays: number[]; dayStart: string; dayEnd: string; saturdayHalfDay: boolean; saturdayEnd: string };
  version: number;
  disabled: boolean;
}) {
  return (
    <ActionForm action={saveWorkingWeekAction} aria-label="Working week">
      {(state) => (
        <fieldset disabled={disabled} className="flex flex-col gap-4">
          <input type="hidden" name="version" value={version} />
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Working days</legend>
            <div className="flex flex-wrap gap-2">
              {DAYS.map(([n, label]) => (
                <label
                  key={n}
                  className="flex min-h-11 items-center gap-2 rounded-xl border border-border px-3 text-sm has-[:checked]:bg-accent-soft"
                >
                  <Checkbox name="workDays" value={n} defaultChecked={value.workDays.includes(n)} />
                  {label}
                </label>
              ))}
            </div>
            {fieldError(state, "workDays") && <p className="mt-1 text-xs">{fieldError(state, "workDays")}</p>}
          </fieldset>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Day starts" htmlFor="dayStart" error={fieldError(state, "dayStart")}>
              <Input id="dayStart" name="dayStart" type="time" defaultValue={value.dayStart} required />
            </Field>
            <Field label="Day ends" htmlFor="dayEnd" error={fieldError(state, "dayEnd")}>
              <Input id="dayEnd" name="dayEnd" type="time" defaultValue={value.dayEnd} required />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="saturdayHalfDay" defaultChecked={value.saturdayHalfDay} />
            Saturday half-day
          </label>
          <Field
            label="Saturday ends"
            htmlFor="saturdayEnd"
            error={fieldError(state, "saturdayEnd") ?? fieldError(state, "saturdayHalfDay")}
          >
            <Input id="saturdayEnd" name="saturdayEnd" type="time" defaultValue={value.saturdayEnd} />
          </Field>
          <div>
            <SubmitButton>Save working week</SubmitButton>
          </div>
        </fieldset>
      )}
    </ActionForm>
  );
}

export function DueDateShiftForm({
  value,
  version,
  disabled,
}: {
  value: { payment: string; task: string };
  version: number;
  disabled: boolean;
}) {
  return (
    <ActionForm action={saveDueDateShiftAction} aria-label="Due dates on holidays">
      <fieldset disabled={disabled} className="flex flex-col gap-4">
        <input type="hidden" name="version" value={version} />
        <Field label="Payments due on a non-working day" htmlFor="payment">
          <Select id="payment" name="payment" defaultValue={value.payment}>
            <option value="previous">Move to the previous working day (pay early)</option>
            <option value="next">Move to the next working day</option>
          </Select>
        </Field>
        <Field label="Tasks due on a non-working day" htmlFor="task">
          <Select id="task" name="task" defaultValue={value.task}>
            <option value="next">Move to the next working day</option>
            <option value="previous">Move to the previous working day</option>
          </Select>
        </Field>
        <div>
          <SubmitButton>Save</SubmitButton>
        </div>
      </fieldset>
    </ActionForm>
  );
}

export function ApprovalTimingForm({
  value,
  version,
  disabled,
}: {
  value: { reminderAfterWorkingDays: number; escalateAfterWorkingDays: number };
  version: number;
  disabled: boolean;
}) {
  return (
    <ActionForm action={saveApprovalTimingAction} aria-label="Approval timing">
      {(state) => (
        <fieldset disabled={disabled} className="flex flex-col gap-4">
          <input type="hidden" name="version" value={version} />
          <div className="grid grid-cols-2 gap-4">
            <Field
              label="Remind after (working days)"
              htmlFor="reminder"
              error={fieldError(state, "reminderAfterWorkingDays")}
            >
              <Input
                id="reminder"
                name="reminder"
                type="number"
                min={0.5}
                step={0.5}
                defaultValue={value.reminderAfterWorkingDays}
              />
            </Field>
            <Field
              label="Escalate after (working days)"
              htmlFor="escalate"
              error={fieldError(state, "escalateAfterWorkingDays")}
            >
              <Input
                id="escalate"
                name="escalate"
                type="number"
                min={1}
                step={0.5}
                defaultValue={value.escalateAfterWorkingDays}
              />
            </Field>
          </div>
          <ReadOnlyNote disabled={disabled} />
          <div>
            <SubmitButton>Save timing</SubmitButton>
          </div>
        </fieldset>
      )}
    </ActionForm>
  );
}

export function DigestForm({
  value,
  version,
  disabled,
}: {
  value: { enabled: boolean; time: string };
  version: number;
  disabled: boolean;
}) {
  return (
    <ActionForm action={saveDigestAction} aria-label="Daily digest">
      <fieldset disabled={disabled} className="flex flex-col gap-4">
        <input type="hidden" name="version" value={version} />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox name="enabled" defaultChecked={value.enabled} />
          Send the daily digest on working days
        </label>
        <Field label="Time (Asia/Colombo)" htmlFor="digestTime">
          <Input id="digestTime" name="time" type="time" defaultValue={value.time} className="max-w-40" />
        </Field>
        <div>
          <SubmitButton>Save digest</SubmitButton>
        </div>
      </fieldset>
    </ActionForm>
  );
}

export function AddHolidayForm() {
  return (
    <ActionForm action={addHolidayAction} resetOnSuccess aria-label="Add a holiday">
      <h3 className="text-sm font-semibold">Add one holiday</h3>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Date" htmlFor="h-date">
          <Input id="h-date" name="date" type="date" required />
        </Field>
        <Field label="Kind" htmlFor="h-kind">
          <Select id="h-kind" name="kind" defaultValue="public">
            <option value="public">Public</option>
            <option value="bank">Bank</option>
            <option value="poya">Poya</option>
            <option value="mercantile">Mercantile</option>
          </Select>
        </Field>
      </div>
      <Field label="Name" htmlFor="h-name">
        <Input id="h-name" name="name" required maxLength={120} placeholder="Duruthu Full Moon Poya Day" />
      </Field>
      <div>
        <SubmitButton>Add holiday</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ImportHolidaysForm() {
  return (
    <ActionForm action={importHolidaysAction} resetOnSuccess aria-label="Import holidays CSV">
      <h3 className="text-sm font-semibold">Import the yearly CSV</h3>
      <p className="text-xs text-muted-foreground">
        Header <code className="font-mono">date,name,kind,verified</code> — kind is public, bank, poya or mercantile. If
        any row is invalid, nothing is imported.
      </p>
      <Field label="CSV file" htmlFor="h-file">
        <Input id="h-file" name="file" type="file" accept=".csv,text/csv" className="py-2" />
      </Field>
      <Field label="…or paste the rows" htmlFor="h-csv">
        <Textarea
          id="h-csv"
          name="csv"
          className="font-mono text-xs"
          placeholder={"date,name,kind\n2027-01-22,Duruthu Full Moon Poya Day,poya"}
        />
      </Field>
      <div>
        <SubmitButton pendingLabel="Importing…">Import</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function DeleteHolidayForm({ id }: { id: string }) {
  return (
    <ActionForm action={deleteHolidayAction} showMessage={false} aria-label="Remove holiday">
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant="ghost" size="sm" pendingLabel="Removing…">
        Remove
      </SubmitButton>
    </ActionForm>
  );
}

export function PrefixesForm({
  sequences,
  version,
  disabled,
}: {
  sequences: {
    key: string;
    label: string;
    prefix: string;
    gapFree: boolean;
    issued: number;
    nextNumber: string;
    year: number;
  }[];
  version: number;
  disabled: boolean;
}) {
  return (
    <ActionForm action={savePrefixesAction} aria-label="Document number prefixes">
      {(state) => (
        <fieldset disabled={disabled} className="flex flex-col gap-4">
          <input type="hidden" name="version" value={version} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {sequences.map((s) => (
              <Field
                key={s.key}
                label={`${s.label}${s.gapFree ? " (gap-free)" : ""}`}
                htmlFor={`prefix_${s.key}`}
                hint={`${s.issued} issued in ${s.year} · next ${s.nextNumber}`}
                error={fieldError(state, s.key)}
              >
                <Input
                  id={`prefix_${s.key}`}
                  name={`prefix_${s.key}`}
                  defaultValue={s.prefix}
                  maxLength={10}
                  className="uppercase"
                />
              </Field>
            ))}
          </div>
          <ReadOnlyNote disabled={disabled} />
          <div>
            <SubmitButton>Save prefixes</SubmitButton>
          </div>
        </fieldset>
      )}
    </ActionForm>
  );
}

interface RuleRow {
  id: string;
  name: string;
  type: string;
  priority: number;
  approverRoleKey: string;
  conditions: Record<string, unknown>;
  active: boolean;
  version: number;
}

const TYPES: [string, string][] = [
  ["expense_recurring", "Recurring expense"],
  ["expense_one_off", "One-off expense"],
  ["new_vendor", "New vendor"],
  ["salary_change", "Salary change"],
  ["contract", "Contract"],
  ["pricing_discount_exception", "Pricing / discount exception"],
  ["payment", "Payment"],
  ["refund", "Refund"],
  ["payroll_run", "Payroll run"],
  ["tool_request", "New tool request"],
];
const ROLE_OPTIONS: [string, string][] = [
  ["owner", "Owner / CEO"],
  ["admin_ops", "Admin / Operations"],
  ["finance", "Finance"],
  ["hr", "HR"],
  ["sales", "Sales"],
  ["project_team", "Project team"],
];

function flag(v: unknown): string {
  return v === true ? "yes" : v === false ? "no" : "";
}

/** Owner-only rule editor (5.6). */
export function RuleForm({ rules }: { rules: RuleRow[] }) {
  const [selected, setSelected] = useState<string>("");
  const rule = rules.find((r) => r.id === selected);
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <Field label="Edit a rule" htmlFor="rule-pick">
        <Select id="rule-pick" value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">+ New rule</option>
          {rules.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </Field>
      <ActionForm key={selected || "new"} action={saveRuleAction} aria-label="Approval rule">
        <input type="hidden" name="id" value={rule?.id ?? ""} />
        <input type="hidden" name="version" value={rule?.version ?? 0} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="r-name">
            <Input id="r-name" name="name" defaultValue={rule?.name} required maxLength={120} />
          </Field>
          <Field label="Type" htmlFor="r-type">
            <Select id="r-type" name="type" defaultValue={rule?.type ?? "expense_one_off"}>
              {TYPES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Approver" htmlFor="r-role">
            <Select id="r-role" name="approverRoleKey" defaultValue={rule?.approverRoleKey ?? "owner"}>
              {ROLE_OPTIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Priority" htmlFor="r-priority" hint="Lower numbers are checked first.">
            <Input id="r-priority" name="priority" type="number" min={1} defaultValue={rule?.priority ?? 50} />
          </Field>
          <Field label="Minimum amount (LKR, inclusive)" htmlFor="r-min">
            <Input
              id="r-min"
              name="minAmount"
              inputMode="decimal"
              defaultValue={String(rule?.conditions.minAmount ?? "")}
            />
          </Field>
          <Field label="Maximum amount (LKR, exclusive)" htmlFor="r-max">
            <Input
              id="r-max"
              name="maxAmount"
              inputMode="decimal"
              defaultValue={String(rule?.conditions.maxAmount ?? "")}
            />
          </Field>
          <Field label="New vendor" htmlFor="r-nv">
            <Select id="r-nv" name="newVendor" defaultValue={flag(rule?.conditions.newVendor)}>
              <option value="">Any</option>
              <option value="yes">Only new vendors</option>
              <option value="no">Only existing vendors</option>
            </Select>
          </Field>
          <Field label="Within budget" htmlFor="r-wb">
            <Select id="r-wb" name="withinBudget" defaultValue={flag(rule?.conditions.withinBudget)}>
              <option value="">Any</option>
              <option value="yes">Only within budget</option>
              <option value="no">Only over budget</option>
            </Select>
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox name="active" defaultChecked={rule?.active ?? true} />
          Active
        </label>
        <Callout tone="info">
          Approving money, salary and contract requests always needs a person signed in with two-factor, whatever the
          rule.
        </Callout>
        <div>
          <SubmitButton>{rule ? "Save rule" : "Add rule"}</SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}

export type SettingField =
  | { name: string; label: string; kind: "number"; hint?: string; step?: string }
  | { name: string; label: string; kind: "switch"; hint?: string }
  | { name: string; label: string; kind: "text"; hint?: string }
  | { name: string; label: string; kind: "select"; options: { value: string; label: string }[]; hint?: string };

/** One card of module rules: plain fields over one setting key (validated on the server). */
export function ModuleSettingForm({
  settingKey,
  fields,
  value,
  version,
  disabled,
}: {
  settingKey: string;
  fields: SettingField[];
  value: Record<string, unknown>;
  version: number;
  disabled: boolean;
}) {
  const id = settingKey.replace(/\W/g, "-");
  return (
    <ActionForm action={saveModuleSettingAction} aria-label={settingKey}>
      {(state) => (
        <fieldset disabled={disabled} className="flex flex-col gap-3">
          <input type="hidden" name="settingKey" value={settingKey} />
          <input type="hidden" name="version" value={version} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {fields.map((f) => {
              const fid = `${id}-${f.name}`;
              const v = value[f.name];
              if (f.kind === "switch")
                return (
                  <label key={f.name} className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
                    <Checkbox name={f.name} defaultChecked={v === true} /> {f.label}
                  </label>
                );
              return (
                <Field
                  key={f.name}
                  label={f.label}
                  htmlFor={fid}
                  hint={f.hint}
                  error={fieldError(state, f.name)}
                  className={f.kind === "text" ? "sm:col-span-2" : undefined}
                >
                  {f.kind === "select" ? (
                    <Select id={fid} name={f.name} defaultValue={typeof v === "string" ? v : ""}>
                      {f.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </Select>
                  ) : f.kind === "text" ? (
                    <Textarea
                      id={fid}
                      name={f.name}
                      defaultValue={typeof v === "string" ? v : ""}
                      className="min-h-20"
                    />
                  ) : (
                    <Input
                      id={fid}
                      name={f.name}
                      inputMode="decimal"
                      step={f.step}
                      defaultValue={typeof v === "number" ? String(v) : ""}
                    />
                  )}
                </Field>
              );
            })}
          </div>
          <ReadOnlyNote disabled={disabled} />
          <div>
            <SubmitButton size="sm">Save</SubmitButton>
          </div>
        </fieldset>
      )}
    </ActionForm>
  );
}
