"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Input } from "@/components/ui/form";
import { changeTemporaryPasswordAction } from "../actions";

export function ChangePasswordForm() {
  return (
    <ActionForm action={changeTemporaryPasswordAction} aria-label="Change password">
      {(state) => (
        <>
          <Field label="Temporary password" htmlFor="current" error={fieldError(state, "current")}>
            <Input id="current" name="current" type="password" autoComplete="current-password" required />
          </Field>
          <Field label="New password" htmlFor="next" error={fieldError(state, "next")}>
            <Input id="next" name="next" type="password" autoComplete="new-password" required minLength={12} />
          </Field>
          <Field label="New password again" htmlFor="confirm" error={fieldError(state, "confirm")}>
            <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
          </Field>
          <SubmitButton pendingLabel="Saving…">Save new password</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
