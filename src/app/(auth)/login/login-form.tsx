"use client";

import { useState, type KeyboardEvent } from "react";
import { Eye, EyeOff, Lock, Mail } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { Field, Input } from "@/components/ui/form";
import { loginAction } from "../actions";

const icon = "pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground";

export function LoginForm({ next }: { next: string }) {
  const [reveal, setReveal] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const watchCaps = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState("CapsLock"));

  return (
    <ActionForm action={loginAction} aria-label="Sign in with email and password">
      <input type="hidden" name="next" value={next} />
      <Field label="Email" htmlFor="email">
        <div className="relative">
          <Mail aria-hidden="true" className={icon} />
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            placeholder="you@bizmastersolutions.lk"
            required
            className="pl-10"
          />
        </div>
      </Field>
      <Field label="Password" htmlFor="password">
        <div className="relative">
          <Lock aria-hidden="true" className={icon} />
          <Input
            id="password"
            name="password"
            type={reveal ? "text" : "password"}
            autoComplete="current-password"
            required
            className="pr-12 pl-10"
            onKeyDown={watchCaps}
            onKeyUp={watchCaps}
            onBlur={() => setCapsLock(false)}
            aria-describedby={capsLock ? "password-caps" : undefined}
          />
          <button
            type="button"
            onClick={() => setReveal((v) => !v)}
            aria-label={reveal ? "Hide password" : "Show password"}
            aria-pressed={reveal}
            aria-controls="password"
            className="absolute top-1/2 right-1 flex size-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent-soft hover:text-foreground"
          >
            {reveal ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
          </button>
        </div>
        {capsLock && (
          <p id="password-caps" role="status" className="flex items-center gap-1.5 text-xs text-foreground">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-status-warning" />
            Caps Lock is on.
          </p>
        )}
      </Field>
      <SubmitButton pendingLabel="Signing in…" className="w-full">
        Sign in
      </SubmitButton>
    </ActionForm>
  );
}
