import Link from "next/link";
import type { ModuleAccent } from "@/config/modules";
import { ACCENT_CLASSES } from "@/components/shared/module-accent";
import { cn } from "@/lib/utils";

/**
 * KPI tile (4.2): flat card with the module accent as a 4 px left border.
 * Every tile links to the list behind the number (DSH-S3 drill-down).
 */
export function KpiTile({
  label,
  value,
  hint,
  href,
  accent = "brand",
  alert = false,
}: {
  label: string;
  value: string | number;
  hint?: string;
  href?: string;
  accent?: ModuleAccent;
  alert?: boolean;
}) {
  const body = (
    <>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </>
  );
  const cls = cn(
    "flex min-h-24 flex-col gap-1 rounded-lg border border-l-4 border-border bg-card p-4 text-card-foreground",
    alert ? "border-l-status-danger" : ACCENT_CLASSES[accent].border,
    href && "hover:bg-muted",
  );
  return href ? (
    <Link href={href} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}
