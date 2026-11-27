"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { BackupCodes } from "@/components/shared/backup-codes";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { changePasswordAction, regenerateCodesAction, savePreferencesAction, signOutOthersAction } from "./actions";

export function PasswordForm({ hasPassword }: { hasPassword: boolean }) {
  return (
    <ActionForm action={changePasswordAction} resetOnSuccess aria-label="Change password">
      {(state) => (
        <>
          {hasPassword && (
            <Field label="Current password" htmlFor="current" error={fieldError(state, "current")}>
              <Input id="current" name="current" type="password" autoComplete="current-password" required />
            </Field>
          )}
          <Field
            label="New password"
            htmlFor="next"
            hint="At least 12 characters — a short sentence works well."
            error={fieldError(state, "next")}
          >
            <Input id="next" name="next" type="password" autoComplete="new-password" required />
          </Field>
          <Field label="New password again" htmlFor="confirm" error={fieldError(state, "confirm")}>
            <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
          </Field>
          <div>
            <SubmitButton>{hasPassword ? "Change password" : "Add password"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function BackupCodesForm() {
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <div className="flex flex-col gap-4">
      {codes && <BackupCodes codes={codes} />}
      <ActionForm
        action={regenerateCodesAction}
        onSuccess={(s) => setCodes(s.data as string[])}
        aria-label="New backup codes"
      >
        <div>
          <SubmitButton variant="outline" pendingLabel="Creating…">
            Create new backup codes
          </SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}

export function SignOutOthersForm() {
  return (
    <ActionForm action={signOutOthersAction} aria-label="Sign out other sessions">
      <div>
        <SubmitButton variant="outline" pendingLabel="Signing out…">
          Sign out everywhere else
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function PreferencesForm({
  types,
  quietStart,
  quietEnd,
}: {
  types: { type: string; label: string; description: string; inApp: boolean; email: boolean; mandatory: boolean }[];
  quietStart: string | null;
  quietEnd: string | null;
}) {
  return (
    <ActionForm action={savePreferencesAction} aria-label="Notification preferences">
      <div className="-mx-5 overflow-x-auto px-5">
        <table className="w-full min-w-[520px] border-collapse text-sm">
          <thead>
            <tr>
              <th className="border-b border-border px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">
                Event
              </th>
              <th className="border-b border-border px-3 py-2 text-center text-xs font-semibold text-muted-foreground uppercase">
                In app
              </th>
              <th className="border-b border-border px-3 py-2 text-center text-xs font-semibold text-muted-foreground uppercase">
                Email
              </th>
            </tr>
          </thead>
          <tbody>
            {types.map((t) => (
              <tr key={t.type}>
                <td className="border-b border-border px-3 py-3">
                  <p className="font-medium">{t.label}</p>
                  <p className="text-xs text-muted-foreground">{t.description}</p>
                </td>
                <td className="border-b border-border px-3 py-3 text-center">
                  <Checkbox
                    name={`${t.type}.inApp`}
                    defaultChecked={t.inApp}
                    disabled={t.mandatory}
                    aria-label={`${t.label} in app`}
                  />
                  {t.mandatory && <input type="hidden" name={`${t.type}.inApp`} value="on" />}
                </td>
                <td className="border-b border-border px-3 py-3 text-center">
                  <Checkbox name={`${t.type}.email`} defaultChecked={t.email} aria-label={`${t.label} by email`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <fieldset className="grid grid-cols-2 gap-4 sm:max-w-md">
        <legend className="mb-2 text-sm font-medium">
          Quiet hours (emails wait until they end; urgent items still arrive)
        </legend>
        <Field label="From" htmlFor="quietStart">
          <Input id="quietStart" name="quietStart" type="time" defaultValue={quietStart ?? ""} />
        </Field>
        <Field label="Until" htmlFor="quietEnd">
          <Input id="quietEnd" name="quietEnd" type="time" defaultValue={quietEnd ?? ""} />
        </Field>
      </fieldset>
      <div>
        <SubmitButton>Save preferences</SubmitButton>
      </div>
    </ActionForm>
  );
}
