"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MODULES, type ModuleDef } from "@/config/modules";
import { Icon } from "@/components/shared/icon";
import { ACCENT_CLASSES } from "@/components/shared/module-accent";
import { cn } from "@/lib/utils";

const GROUPS: { key: ModuleDef["group"]; label: string }[] = [
  { key: "run", label: "Run the business" },
  { key: "insight", label: "Insight" },
  { key: "system", label: "System" },
];

/** A route is active on its own path; module landing pages also match their sub-paths. */
export function isActivePath(pathname: string, href: string, allHrefs: string[]): boolean {
  if (pathname === href) return true;
  if (!pathname.startsWith(`${href}/`)) return false;
  // Don't light up "/crm" when a more specific sibling such as "/crm/leads" matches.
  return !allHrefs.some(
    (h) => h !== href && h.startsWith(`${href}/`) && (pathname === h || pathname.startsWith(`${h}/`)),
  );
}

const ALL_HREFS = MODULES.flatMap((m) => m.routes.map((r) => r.href));

/** Navigation shows only routes the user's role may open (P-5) — the server decides, the sidebar follows. */
export function AppSidebar({
  collapsed,
  allowedHrefs,
  badges = {},
  onNavigate,
}: {
  collapsed: boolean;
  allowedHrefs: string[];
  /** E-86: unread notifications per module key. */
  badges?: Record<string, number>;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const allowed = new Set(allowedHrefs);

  return (
    <nav aria-label="Modules" className="flex flex-col gap-6 px-3 py-4">
      {GROUPS.map((group) => {
        // `open` keeps a module's sub-pages showing on a page that is not listed (E-90), such as a company.
        const modules = MODULES.map((m) => ({
          ...m,
          open: m.routes.filter((r) => allowed.has(r.href)),
          routes: m.routes.filter((r) => allowed.has(r.href) && !r.hideInNav),
        })).filter((m) => m.group === group.key && m.routes.length > 0);
        if (!modules.length) return null;
        return (
          <div key={group.key} className="flex flex-col gap-1">
            {!collapsed && (
              <p className="px-3 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {group.label}
              </p>
            )}
            <ul className="flex flex-col gap-0.5">
              {modules.map((m) => {
                // Sub-pages are listed only for the module you are in, to keep the menu short.
                const moduleOpen = m.open.some((r) => isActivePath(pathname, r.href, ALL_HREFS));
                return m.routes.map((r, i) => {
                  const active = isActivePath(pathname, r.href, ALL_HREFS);
                  const isSub = i > 0;
                  if (isSub && (collapsed || !moduleOpen)) return null;
                  // E-86: the module row carries the count of its unread notifications.
                  const count = isSub ? 0 : (badges[m.key] ?? 0);
                  const name = isSub ? r.label : m.label;
                  const news = count ? `, ${count} new` : "";
                  return (
                    <li key={r.key}>
                      <Link
                        href={r.href}
                        onClick={onNavigate}
                        aria-current={active ? "page" : undefined}
                        title={collapsed ? `${r.label}${news}` : undefined}
                        className={cn(
                          "flex min-h-10 items-center gap-3 rounded-xl px-3 text-sm transition-colors",
                          isSub && "pl-10 text-[13px]",
                          collapsed && "justify-center px-0",
                          active
                            ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                            : "text-sidebar-foreground hover:bg-muted",
                        )}
                      >
                        {!isSub && (
                          <span className="relative flex shrink-0">
                            <Icon name={m.icon} className={cn("size-[18px] shrink-0", ACCENT_CLASSES[m.accent].icon)} />
                            {collapsed && count > 0 && (
                              <span
                                aria-hidden="true"
                                className="absolute -top-1 -right-1 size-2.5 rounded-full bg-primary ring-2 ring-sidebar"
                              />
                            )}
                          </span>
                        )}
                        {collapsed ? (
                          <span className="sr-only">{`${r.label}${news}`}</span>
                        ) : (
                          <>
                            <span className="truncate">{name}</span>
                            {count > 0 && (
                              <span className="ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground tabular-nums">
                                <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
                                <span className="sr-only">{`${count} new`}</span>
                              </span>
                            )}
                          </>
                        )}
                      </Link>
                    </li>
                  );
                });
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
