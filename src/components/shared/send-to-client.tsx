"use client";

import { MessageCircle, Send } from "lucide-react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { buttonVariants } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Callout } from "@/components/ui/status";
import type { ActionState } from "@/lib/action-state";

type ServerAction = (state: ActionState | null, fd: FormData) => Promise<ActionState>;

/**
 * E-93: send a proposal or an invoice to the client — by email (the PDF attached) or on WhatsApp (a message with a
 * private link to the PDF, sent from WhatsApp itself). The client's email and number are filled in from the contact.
 */
export function SendToClientForm({
  action,
  hidden,
  email,
  phone,
  what,
}: {
  action: ServerAction;
  hidden: Record<string, string>;
  email: string | null;
  phone: string | null;
  what: "proposal" | "invoice";
}) {
  return (
    <ActionForm action={action} aria-label={`Send the ${what} to the client`} showMessage={false}>
      {(state) => {
        const wa = (state?.ok ? (state.data as { waUrl?: string | null } | undefined)?.waUrl : null) ?? null;
        return (
          <>
            {Object.entries(hidden).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Client email" htmlFor={`send-email-${hidden.id}`} error={fieldError(state, "email")}>
                <Input
                  id={`send-email-${hidden.id}`}
                  name="email"
                  type="email"
                  defaultValue={email ?? ""}
                  placeholder="name@client.lk"
                />
              </Field>
              <Field
                label="Client WhatsApp number"
                htmlFor={`send-phone-${hidden.id}`}
                error={fieldError(state, "phone")}
              >
                <Input
                  id={`send-phone-${hidden.id}`}
                  name="phone"
                  inputMode="tel"
                  defaultValue={phone ?? ""}
                  placeholder="077 123 4567"
                />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <SubmitButton size="sm" name="channel" value="email" pendingLabel="Sending…">
                <Send aria-hidden="true" className="size-4" /> Send by email
              </SubmitButton>
              <SubmitButton size="sm" variant="outline" name="channel" value="whatsapp" pendingLabel="Preparing…">
                <MessageCircle aria-hidden="true" className="size-4" /> Send on WhatsApp
              </SubmitButton>
            </div>
            {state && !state.ok && state.error && !state.fieldErrors?.email && !state.fieldErrors?.phone && (
              <Callout tone="danger" role="alert">
                {state.error}
              </Callout>
            )}
            {state?.ok && (
              <Callout tone="success" role="status">
                {state.message}
                {wa && (
                  <span className="mt-2 block">
                    <a href={wa} target="_blank" rel="noreferrer" className={buttonVariants({ size: "sm" })}>
                      <MessageCircle aria-hidden="true" className="size-4" /> Open WhatsApp and send
                    </a>
                  </span>
                )}
              </Callout>
            )}
          </>
        );
      }}
    </ActionForm>
  );
}
