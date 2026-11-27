import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Status semantics (Section 4.2): overdue = danger, due ≤ 7 days = warning,
 * done/paid = success, info = blue. The colour is an indicator dot/border;
 * the text stays in --foreground for contrast (E-04).
 */
export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

const DOT: Record<Tone, string> = {
  success: "bg-status-success",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
  info: "bg-status-info",
  neutral: "bg-muted-foreground",
};

const BORDER: Record<Tone, string> = {
  success: "border-l-status-success",
  warning: "border-l-status-warning",
  danger: "border-l-status-danger",
  info: "border-l-status-info",
  neutral: "border-l-border",
};

export function StatusBadge({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-xs font-medium text-foreground",
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[tone])} />
      {children}
    </span>
  );
}

/** Callout with a 4 px status border — banners, warnings, confirmations. */
export function Callout({
  tone,
  title,
  children,
  className,
  role,
}: {
  tone: Tone;
  title?: string;
  children?: React.ReactNode;
  className?: string;
  role?: "status" | "alert";
}) {
  return (
    <div
      role={role}
      className={cn(
        "rounded-xl border border-l-4 border-border bg-card px-4 py-3 text-sm text-card-foreground",
        BORDER[tone],
        className,
      )}
    >
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={cn(title && "mt-1", "text-muted-foreground")}>{children}</div>}
    </div>
  );
}

/** Due-date tone for open items (Section 4.2). */
export function dueTone(due: Date | null | undefined, now: Date = new Date()): Tone {
  if (!due) return "neutral";
  const ms = due.getTime() - now.getTime();
  if (ms < 0) return "danger";
  if (ms <= 7 * 86400_000) return "warning";
  return "info";
}
