"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { decideAction, recordDecisionAction } from "./actions";

type Option = { id: string; name: string };

export function DecisionForm({ users, me, defaultReview }: { users: Option[]; me: string; defaultReview: string }) {
  return (
    <ActionForm action={recordDecisionAction} resetOnSuccess aria-label="Record a decision">
      {(state) => (
        <>
          <Field
            label="Decision to make"
            htmlFor="d-title"
            hint="e.g. “Hire a second developer”, “Approve vendor X”, “Raise website prices 10%”"
            error={fieldError(state, "title")}
          >
            <Input id="d-title" name="title" required maxLength={200} />
          </Field>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Field label="Context" htmlFor="d-context" error={fieldError(state, "context")}>
              <Textarea id="d-context" name="context" required />
            </Field>
            <Field
              label="Options considered"
              htmlFor="d-options"
              hint="One per line"
              error={fieldError(state, "options")}
            >
              <Textarea id="d-options" name="options" required />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Owner" htmlFor="d-owner">
              <Select id="d-owner" name="ownerId" defaultValue={me}>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Decide by / review on" htmlFor="d-review" error={fieldError(state, "reviewDate")}>
              <Input id="d-review" name="reviewDate" type="date" defaultValue={defaultReview} required />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="isConfidential" /> Confidential — only the Owner sees it
          </label>
          <div>
            <SubmitButton>Record decision</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function DecideForm({
  id,
  version,
  defaultReview,
  allowDefer,
}: {
  id: string;
  version: number;
  defaultReview: string;
  allowDefer: boolean;
}) {
  const [outcome, setOutcome] = useState<"decided" | "deferred">("decided");
  const p = `dd-${id}`;
  return (
    <ActionForm action={decideAction} aria-label="Decide">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={version} />
          {allowDefer && (
            <fieldset className="flex flex-wrap gap-4 text-sm">
              <legend className="sr-only">Outcome</legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="outcome"
                  value="decided"
                  checked={outcome === "decided"}
                  onChange={() => setOutcome("decided")}
                  className="accent-primary"
                />{" "}
                Decided
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="outcome"
                  value="deferred"
                  checked={outcome === "deferred"}
                  onChange={() => setOutcome("deferred")}
                  className="accent-primary"
                />{" "}
                Defer
              </label>
            </fieldset>
          )}
          {!allowDefer && <input type="hidden" name="outcome" value="decided" />}
          {outcome === "decided" && (
            <Field label="What was decided" htmlFor={`${p}-decision`} error={fieldError(state, "decision")}>
              <Textarea id={`${p}-decision`} name="decision" required className="min-h-16" />
            </Field>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field
              label="Rationale"
              htmlFor={`${p}-why`}
              error={fieldError(state, "rationale")}
              className="sm:col-span-2"
            >
              <Textarea id={`${p}-why`} name="rationale" required className="min-h-16" />
            </Field>
            <Field
              label={outcome === "decided" ? "Review the outcome on" : "Decide by"}
              htmlFor={`${p}-review`}
              error={fieldError(state, "reviewDate")}
            >
              <Input id={`${p}-review`} name="reviewDate" type="date" defaultValue={defaultReview} required />
            </Field>
          </div>
          <div>
            <SubmitButton size="sm">{outcome === "decided" ? "Record the decision" : "Defer"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
