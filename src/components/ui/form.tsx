import * as React from "react";
import { cn } from "@/lib/utils";

/** Form primitives on design tokens only (rule 17.8). 44 px targets for one-handed mobile use (Section 12). */

const control =
  "w-full rounded-xl border border-border bg-input px-3 text-sm text-foreground placeholder:text-muted-foreground disabled:opacity-60 aria-[invalid=true]:border-destructive";

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(control, "h-11", className)} {...props} />;
}

export function Textarea({ className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(control, "min-h-24 py-2.5", className)} {...props} />;
}

export function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(control, "h-11 pr-8", className)} {...props} />;
}

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-sm font-medium text-foreground", className)} {...props} />;
}

export function Checkbox({ className, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">) {
  return <input type="checkbox" className={cn("size-5 rounded border-border accent-primary", className)} {...props} />;
}

/** Label + control + hint + error, wired for screen readers. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && !error && (
        <p id={`${htmlFor}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${htmlFor}-error`} className="flex items-center gap-1.5 text-xs text-foreground">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-status-danger" />
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Tick one or more options, shown as chips. Posts one `name` value per ticked option, in the
 * order the options are listed — so "the first ticked" is well defined (E-54).
 */
export function CheckboxGroup({
  id,
  legend,
  name,
  options,
  defaultValue = [],
  hint,
  error,
  className,
}: {
  id: string;
  legend: string;
  name: string;
  options: { value: string; label: string }[];
  defaultValue?: string[];
  hint?: string;
  error?: string;
  className?: string;
}) {
  return (
    <fieldset
      id={id}
      className={cn("flex min-w-0 flex-col gap-1.5", className)}
      aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
    >
      <legend className="mb-1.5 text-sm font-medium text-foreground">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-border px-3 text-sm has-checked:border-primary has-checked:bg-accent-soft"
          >
            <Checkbox name={name} value={o.value} defaultChecked={defaultValue.includes(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
      {hint && !error && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="flex items-center gap-1.5 text-xs text-foreground">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-status-danger" />
          {error}
        </p>
      )}
    </fieldset>
  );
}
