"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useId,
  useRef,
  type FormEvent,
  type ReactNode,
} from "react";
import { ShieldCheck } from "lucide-react";
import type { ActionState } from "@/lib/action-state";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Callout } from "@/components/ui/status";
import { cn } from "@/lib/utils";

type ServerAction = (state: ActionState | null, formData: FormData) => Promise<ActionState>;

const PendingContext = createContext(false);

export function SubmitButton({ children, pendingLabel, ...props }: ButtonProps & { pendingLabel?: string }) {
  const pending = useContext(PendingContext);
  return (
    <Button type="submit" disabled={pending || props.disabled} aria-busy={pending} {...props}>
      {pending ? (pendingLabel ?? "Saving…") : children}
    </Button>
  );
}

/**
 * Form bound to a server action (src/server/actions/run.ts). When the server
 * answers `step_up_required` (money / salary / contract / role / export —
 * 5.6, 11.4), an authenticator-code field appears and the same form is
 * resubmitted with it.
 *
 * Submits through `onSubmit` + `startTransition` rather than the `action`
 * prop: React resets uncontrolled fields after a form action finishes, which
 * would wipe what the user typed (and the chosen file) on a validation error
 * or a step-up prompt. Fields are only reset when `resetOnSuccess` is set.
 */
export function ActionForm({
  action,
  children,
  className,
  onSuccess,
  resetOnSuccess = false,
  showMessage = true,
  "aria-label": ariaLabel,
}: {
  action: ServerAction;
  children: ReactNode | ((state: ActionState | null) => ReactNode);
  className?: string;
  onSuccess?: (state: ActionState) => void;
  resetOnSuccess?: boolean;
  showMessage?: boolean;
  "aria-label"?: string;
}) {
  const [state, dispatch, pending] = useActionState(action, null);
  const formRef = useRef<HTMLFormElement>(null);
  const stepUpId = useId();
  const stepUp = state?.code === "step_up_required";

  useEffect(() => {
    if (state?.ok) {
      if (resetOnSuccess) formRef.current?.reset();
      onSuccess?.(state);
    }
    // `at` changes on every submit, so repeat results still trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.at]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
    const data = new FormData(e.currentTarget, submitter && submitter.getAttribute("name") ? submitter : undefined);
    startTransition(() => dispatch(data));
  };

  return (
    <PendingContext.Provider value={pending}>
      <form
        ref={formRef}
        onSubmit={onSubmit}
        className={cn("flex flex-col gap-4", className)}
        aria-label={ariaLabel}
        aria-busy={pending}
        noValidate
      >
        {typeof children === "function" ? children(state) : children}
        {stepUp && (
          <div className="flex flex-col gap-3 rounded-xl border border-border bg-accent-soft p-4">
            <p className="flex items-center gap-2 text-sm font-medium text-foreground">
              <ShieldCheck aria-hidden="true" className="size-4" />
              Confirm it&apos;s you — enter the 6-digit code from your authenticator app.
            </p>
            <Field label="Authenticator code" htmlFor={stepUpId}>
              <Input
                id={stepUpId}
                name="stepUpCode"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                required
                maxLength={11}
                className="max-w-48 tracking-widest"
              />
            </Field>
            <div>
              <SubmitButton pendingLabel="Confirming…">Confirm and continue</SubmitButton>
            </div>
          </div>
        )}
        {showMessage && state && !stepUp && (state.error || state.message) && (
          <Callout tone={state.ok ? "success" : "danger"} role={state.ok ? "status" : "alert"}>
            {state.ok ? state.message : state.error}
          </Callout>
        )}
      </form>
    </PendingContext.Provider>
  );
}

export function fieldError(state: ActionState | null, name: string): string | undefined {
  return state?.fieldErrors?.[name];
}
