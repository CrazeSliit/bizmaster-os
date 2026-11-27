import type { ReactNode } from "react";
import type { IconName, ModuleAccent } from "@/config/modules";
import { Icon } from "@/components/shared/icon";
import { cn } from "@/lib/utils";

const GLOW_ICON: Record<ModuleAccent, string> = {
  management: "text-module-management",
  crm: "text-module-crm",
  finance: "text-module-finance",
  operations: "text-module-operations",
  hr: "text-module-hr",
  renewals: "text-module-renewals",
  brand: "text-hero-foreground",
};

/** Module page header on the dark hero band (Section 4.2). */
export function PageHeader({
  eyebrow,
  title,
  description,
  icon,
  accent = "brand",
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  icon?: IconName;
  accent?: ModuleAccent;
  children?: ReactNode;
}) {
  return (
    <section className="hero-band px-4 py-8 sm:px-6 sm:py-10 lg:px-10">
      <div className="mx-auto flex max-w-6xl flex-col gap-3">
        {eyebrow && <p className="text-xs font-semibold tracking-widest text-hero-muted uppercase">{eyebrow}</p>}
        <div className="flex items-center gap-3">
          {icon && (
            <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-hero-foreground/10">
              <Icon name={icon} className={cn("size-6", GLOW_ICON[accent])} />
            </span>
          )}
          <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{title}</h1>
        </div>
        {description && <p className="max-w-3xl text-sm leading-relaxed text-hero-muted sm:text-base">{description}</p>}
        {children}
      </div>
    </section>
  );
}
