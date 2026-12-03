"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Select } from "@/components/ui/form";
import { reassignLeadAction } from "@/app/(app)/(command)/command/actions";

export function ReassignForm({
  leads,
  people,
}: {
  leads: { value: string; label: string }[];
  people: { id: string; name: string }[];
}) {
  return (
    <ActionForm
      action={reassignLeadAction}
      aria-label="Reassign a lead"
      className="grid grid-cols-1 items-end gap-4 sm:grid-cols-[2fr_1fr_auto]"
    >
      {(state) => (
        <>
          <Field label="Lead" htmlFor="reassign-lead" error={fieldError(state, "lead")}>
            <Select id="reassign-lead" name="lead" required defaultValue="">
              <option value="">Choose…</option>
              {leads.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="New owner" htmlFor="reassign-owner" error={fieldError(state, "ownerId")}>
            <Select id="reassign-owner" name="ownerId" required defaultValue="">
              <option value="">Choose…</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <div>
            <SubmitButton variant="outline">Reassign</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
