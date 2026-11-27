import * as React from "react";
import { cn } from "@/lib/utils";

/** Flat card (Section 4.2): --card, 1 px border, radius 1rem, no heavy shadow. */
export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("rounded-lg border border-border bg-card p-5 text-card-foreground", className)} {...props} />
  );
}

export function CardHeader({
  title,
  description,
  action,
  id,
}: {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  id?: string;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/** Responsive table wrapper — scrolls horizontally on narrow screens instead of breaking the layout. */
export function TableWrap({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <div className="-mx-5 overflow-x-auto px-5" role="region" aria-label={label} tabIndex={0}>
      <table className="w-full min-w-[640px] border-collapse text-sm">{children}</table>
    </div>
  );
}

export const th =
  "border-b border-border px-3 py-2 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase";
export const td = "border-b border-border px-3 py-3 align-top";
