import type { ReactNode } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

/** Collapsible panel for secondary forms ("Add a renewal") — native <details>, keyboard accessible. */
export function Disclosure({
  title,
  children,
  defaultOpen = false,
  icon = "plus",
  className,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  icon?: "plus" | "chevron";
  className?: string;
}) {
  return (
    <details open={defaultOpen} className={cn("group rounded-lg border border-border bg-card text-card-foreground", className)}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-lg px-5 text-sm font-semibold hover:bg-muted [&::-webkit-details-marker]:hidden">
        {icon === "plus" ? (
          <Plus aria-hidden="true" className="size-4 transition-transform group-open:rotate-45" />
        ) : (
          <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />
        )}
        {title}
      </summary>
      <div className="border-t border-border p-5">{children}</div>
    </details>
  );
}
