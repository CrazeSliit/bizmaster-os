"use client";

import { useState } from "react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { BackupCodes } from "@/components/shared/backup-codes";
import { buttonVariants } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Callout } from "@/components/ui/status";
import { confirmEnrollmentAction } from "../../actions";

export function SetupForm() {
  const [codes, setCodes] = useState<string[] | null>(null);

  if (codes) {
    return (
      <div className="flex flex-col gap-4">
        <Callout tone="success" role="status" title="Two-factor authentication is on.">
          Save these backup codes now. Each one works once if you lose your phone. They will not be shown again.
        </Callout>
        <BackupCodes codes={codes} />
        <Link href="/" className={buttonVariants({ className: "w-full" })}>
          I&apos;ve saved them — continue
        </Link>
      </div>
    );
  }

  return (
    <ActionForm
      action={confirmEnrollmentAction}
      onSuccess={(s) => setCodes(s.data as string[])}
      aria-label="Confirm authenticator code"
    >
      {() => (
        <>
          <Field label="6-digit code" htmlFor="code">
            <Input
              id="code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]*"
              maxLength={7}
              required
              autoFocus
              className="max-w-48 tracking-widest"
            />
          </Field>
          <SubmitButton pendingLabel="Checking…">Turn on two-factor</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
