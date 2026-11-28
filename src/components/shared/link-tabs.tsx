import Link from "next/link";
import { cn } from "@/lib/utils";

/** URL-driven tabs/filters (server-rendered, shareable, back-button friendly). */
export function LinkTabs({
  items,
  current,
  label,
  className,
}: {
  items: { key: string; label: string; href: string; count?: number }[];
  current: string;
  label: string;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("flex flex-wrap gap-2", className)}>
      {items.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === current ? "page" : undefined}
          className={cn(
            "inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-3 text-sm",
            t.key === current ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "hover:bg-muted",
          )}
        >
          {t.label}
          {t.count !== undefined && (
            <span className="rounded-full bg-muted px-2 text-xs text-muted-foreground tabular-nums">{t.count}</span>
          )}
        </Link>
      ))}
    </nav>
  );
}
