"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { createGoalAction, updateGoalAction } from "./actions";

type Option = { id: string; name: string };
type PeriodOption = { key: string; label: string };
export type PeriodOptions = Record<"month" | "quarter" | "year", PeriodOption[]>;
type Metric = { key: string; label: string; unit: string };

export function GoalForm({
  users,
  me,
  periods,
  metrics,
  parents,
}: {
  users: Option[];
  me: string;
  periods: PeriodOptions;
  metrics: Metric[];
  parents: Option[];
}) {
  const [kind, setKind] = useState<"month" | "quarter" | "year">("quarter");
  const [metric, setMetric] = useState("");
  return (
    <ActionForm action={createGoalAction} resetOnSuccess aria-label="New goal">
      {(state) => (
        <>
          <Field label="Goal" htmlFor="g-title" hint="e.g. “Q1 revenue LKR 10M”" error={fieldError(state, "title")}>
            <Input id="g-title" name="title" required maxLength={200} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Period" htmlFor="g-period">
              <Select id="g-period" name="period" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="month">Monthly</option>
                <option value="quarter">Quarterly</option>
                <option value="year">Annual</option>
              </Select>
            </Field>
            <Field label="Which" htmlFor="g-key" error={fieldError(state, "periodKey")}>
              <Select id="g-key" name="periodKey" key={kind} defaultValue={periods[kind][0]?.key}>
                {periods[kind].map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Measured by"
              htmlFor="g-metric"
              hint="A KPI keeps the actual up to date by itself"
              error={fieldError(state, "metricKey")}
            >
              <Select id="g-metric" name="metricKey" value={metric} onChange={(e) => setMetric(e.target.value)}>
                <option value="">Manual — I update the actual</option>
                {metrics.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </Field>
            {!metric && (
              <Field label="Unit" htmlFor="g-unit">
                <Select id="g-unit" name="unit" defaultValue="lkr">
                  <option value="lkr">LKR</option>
                  <option value="count">Count</option>
                  <option value="pct">Percent</option>
                </Select>
              </Field>
            )}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Target" htmlFor="g-target" error={fieldError(state, "target")}>
              <Input id="g-target" name="target" inputMode="decimal" required placeholder="10000000" />
            </Field>
            <Field label="Owner" htmlFor="g-owner" error={fieldError(state, "ownerId")}>
              <Select id="g-owner" name="ownerId" defaultValue={me}>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Part of"
              htmlFor="g-parent"
              hint="Optional: a longer-period goal"
              error={fieldError(state, "parentGoalId")}
            >
              <Select id="g-parent" name="parentGoalId" defaultValue="">
                <option value="">—</option>
                {parents.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Notes" htmlFor="g-notes">
            <Textarea id="g-notes" name="notes" className="min-h-16" />
          </Field>
          <div>
            <SubmitButton>Set goal</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function GoalEditForm({
  goal,
  users,
}: {
  goal: {
    id: string;
    version: number;
    title: string;
    target: string;
    ownerId: string;
    notes: string;
    manual: boolean;
    actual: string;
  };
  users: Option[];
}) {
  const p = `ge-${goal.id}`;
  return (
    <ActionForm action={updateGoalAction} aria-label={`Edit ${goal.title}`}>
      {(state) => (
        <>
          <input type="hidden" name="id" value={goal.id} />
          <input type="hidden" name="version" value={goal.version} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Goal" htmlFor={`${p}-title`}>
              <Input id={`${p}-title`} name="title" defaultValue={goal.title} required maxLength={200} />
            </Field>
            <Field label="Target" htmlFor={`${p}-target`} error={fieldError(state, "target")}>
              <Input id={`${p}-target`} name="target" inputMode="decimal" defaultValue={goal.target} required />
            </Field>
            {goal.manual && (
              <Field label="Actual so far" htmlFor={`${p}-actual`}>
                <Input id={`${p}-actual`} name="actual" inputMode="decimal" defaultValue={goal.actual} />
              </Field>
            )}
            <Field label="Owner" htmlFor={`${p}-owner`}>
              <Select id={`${p}-owner`} name="ownerId" defaultValue={goal.ownerId}>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Notes" htmlFor={`${p}-notes`}>
            <Textarea id={`${p}-notes`} name="notes" defaultValue={goal.notes} className="min-h-16" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <SubmitButton variant="outline" size="sm">
              Save
            </SubmitButton>
            <SubmitButton variant="ghost" size="sm" name="status" value="archived">
              Archive
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
