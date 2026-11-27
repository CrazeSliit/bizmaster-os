import type { ModuleAccent } from "@/config/modules";

/**
 * Module accent classes (Section 4.2): accents are used only as a 4px left
 * border on KPI tiles/cards and as an icon tint — never as text colour.
 * Literal strings so Tailwind can see them.
 */
export const ACCENT_CLASSES: Record<ModuleAccent, { border: string; icon: string; dot: string }> = {
  management: {
    border: "border-l-module-management",
    icon: "text-module-management",
    dot: "bg-module-management",
  },
  crm: { border: "border-l-module-crm", icon: "text-module-crm", dot: "bg-module-crm" },
  finance: { border: "border-l-module-finance", icon: "text-module-finance", dot: "bg-module-finance" },
  operations: {
    border: "border-l-module-operations",
    icon: "text-module-operations",
    dot: "bg-module-operations",
  },
  hr: { border: "border-l-module-hr", icon: "text-module-hr", dot: "bg-module-hr" },
  renewals: { border: "border-l-module-renewals", icon: "text-module-renewals", dot: "bg-module-renewals" },
  brand: { border: "border-l-primary", icon: "text-primary dark:text-sidebar-accent-foreground", dot: "bg-primary" },
};
