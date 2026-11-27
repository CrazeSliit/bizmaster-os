"use client";

import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { Field, Input } from "@/components/ui/form";
import { verifyTwoFactorAction } from "../../actions";

export function VerifyForm({ next }: { next: string }) {
  return (
    <ActionForm action={verifyTwoFactorAction} aria-label="Two-factor code">
      <input type="hidden" name="next" value={next} />
      <Field label="Code" htmlFor="code" hint="6 digits from the app, or a backup code like abcde-12345.">
        <Input
          id="code"
          name="code"
          autoComplete="one-time-code"
          required
          autoFocus
          maxLength={11}
          className="max-w-56 tracking-widest"
        />
      </Field>
      <SubmitButton pendingLabel="Checking…">Verify</SubmitButton>
    </ActionForm>
  );
}
