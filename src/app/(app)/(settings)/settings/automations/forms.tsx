"use client";

import Link from "next/link";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Input } from "@/components/ui/form";
import { automationAction } from "./actions";

type Variant = "primary" | "outline" | "ghost" | "destructive";

export function ToggleRuleForm({ ruleKey, enabled }: { ruleKey: string; enabled: boolean }) {
  return (
    <ActionForm action={automationAction} aria-label={enabled ? "Switch off" : "Switch on"}>
      <input type="hidden" name="step" value="toggle" />
      <input type="hidden" name="key" value={ruleKey} />
      <input type="hidden" name="enabled" value={String(!enabled)} />
      <div>
        <SubmitButton variant={enabled ? "outline" : "primary"} size="sm">
          {enabled ? "Switch off" : "Switch on"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function GlobalSwitchForm({ enabled }: { enabled: boolean }) {
  return (
    <ActionForm action={automationAction} aria-label="Global automation switch">
      <input type="hidden" name="step" value="global" />
      <input type="hidden" name="enabled" value={String(!enabled)} />
      <div>
        <SubmitButton variant={enabled ? "destructive" : "primary"} size="sm">
          {enabled ? "Stop every automation" : "Start automations again"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ThresholdForm({
  ruleKey,
  threshold,
  label,
  value,
  canEdit,
}: {
  ruleKey: string;
  threshold: string;
  label: string;
  value: number;
  canEdit: boolean;
}) {
  const id = `th-${ruleKey}-${threshold}`;
  return (
    <ActionForm action={automationAction} aria-label={label}>
      {(state) => (
        <>
          <input type="hidden" name="step" value="threshold" />
          <input type="hidden" name="key" value={ruleKey} />
          <input type="hidden" name="threshold" value={threshold} />
          <div className="flex flex-wrap items-end gap-2">
            <Field label={label} htmlFor={id} error={fieldError(state, "value")}>
              <Input
                id={id}
                name="value"
                inputMode="decimal"
                defaultValue={value}
                disabled={!canEdit}
                className="w-28"
              />
            </Field>
            {canEdit && (
              <SubmitButton variant="ghost" size="sm">
                Save
              </SubmitButton>
            )}
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** AUT-E2: the dry run shows its findings under the button. */
export function PreviewForm({ ruleKey }: { ruleKey: string }) {
  return (
    <ActionForm action={automationAction} aria-label={`Test ${ruleKey}`}>
      {(state) => {
        const items = ((state?.ok && (state.data as { items?: { label: string; href?: string }[] })?.items) || []) as {
          label: string;
          href?: string;
        }[];
        return (
          <>
            <input type="hidden" name="step" value="preview" />
            <input type="hidden" name="key" value={ruleKey} />
            <div>
              <SubmitButton variant="outline" size="sm" pendingLabel="Testing…">
                Test mode — what would it do now?
              </SubmitButton>
            </div>
            {items.length > 0 && (
              <ul className="flex flex-col gap-1 text-sm">
                {items.map((i, n) => (
                  <li key={n}>
                    {i.href ? (
                      <Link href={i.href} className="underline">
                        {i.label}
                      </Link>
                    ) : (
                      i.label
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        );
      }}
    </ActionForm>
  );
}

export function ReplayForm({ eventId, variant = "outline" }: { eventId: string; variant?: Variant }) {
  return (
    <ActionForm action={automationAction} aria-label="Retry event">
      <input type="hidden" name="step" value="replay" />
      <input type="hidden" name="eventId" value={eventId} />
      <div>
        <SubmitButton variant={variant} size="sm">
          Retry
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
