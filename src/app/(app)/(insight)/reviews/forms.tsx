"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { Checkbox, Field, Select } from "@/components/ui/form";
import { generatePackAction } from "./actions";

type Options = Record<"daily" | "weekly" | "monthly" | "quarterly", { key: string; label: string }[]>;

export function GeneratePackForm({ options }: { options: Options }) {
  const [cadence, setCadence] = useState<keyof Options>("monthly");
  return (
    <ActionForm action={generatePackAction} aria-label="Generate a review pack">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Cadence" htmlFor="rp-cadence">
          <Select
            id="rp-cadence"
            name="cadence"
            value={cadence}
            onChange={(e) => setCadence(e.target.value as keyof Options)}
          >
            <option value="daily">Daily (10 min)</option>
            <option value="weekly">Weekly (45 min)</option>
            <option value="monthly">Monthly (2 hrs)</option>
            <option value="quarterly">Quarterly (half day)</option>
          </Select>
        </Field>
        <Field label="Period" htmlFor="rp-period">
          <Select id="rp-period" name="period" key={cadence} defaultValue={options[cadence][0]?.key}>
            {options[cadence].map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
        {cadence === "monthly" && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="provisional" /> Provisional (the month isn&apos;t closed)
          </label>
        )}
        <SubmitButton>Generate</SubmitButton>
      </div>
    </ActionForm>
  );
}
