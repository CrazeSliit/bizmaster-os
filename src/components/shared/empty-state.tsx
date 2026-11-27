import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import type { IconName } from "@/config/modules";
import { Icon } from "@/components/shared/icon";

/**
 * Empty states always tell the user the next action (P-2, Section 4.2).
 */
export function EmptyState({
  icon,
  title,
  nextAction,
  children,
}: {
  icon: IconName;
  title: string;
  nextAction: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-lg border border-dashed border-border bg-card p-6 text-card-foreground sm:p-8">
      <span className="flex size-12 items-center justify-center rounded-xl bg-accent-soft">
        <Icon name={icon} className="size-6 text-primary dark:text-sidebar-accent-foreground" />
      </span>
      <div className="flex flex-col gap-1.5">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <ArrowRight aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className="font-medium text-foreground">Next action: </span>
            {nextAction}
          </span>
        </p>
      </div>
      {children}
    </div>
  );
}
