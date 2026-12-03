"use client";

import Image from "next/image";
import Link from "next/link";
import { Menu, PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { AppSidebar } from "@/components/shell/app-sidebar";
import { CommandPalette } from "@/components/shell/command-palette";
import { NotificationBell } from "@/components/shell/notification-bell";
import { useNavBadges } from "@/components/shell/use-nav-badges";
import { ThemeSync, ThemeToggle } from "@/components/shell/theme-toggle";
import { UserMenu } from "@/components/shell/user-menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const COLLAPSE_KEY = "bizmaster.sidebar.collapsed";

function BrandMark({ compact }: { compact?: boolean }) {
  return (
    <Link href="/" className="flex items-center gap-2 rounded-xl" aria-label="BIZmaster OS home">
      <span className="flex h-9 items-center rounded-lg bg-primary px-2">
        {compact ? (
          <Image src="/brand/logo-mark-white.png" alt="" width={24} height={24} priority />
        ) : (
          <Image src="/brand/logo-white.png" alt="" width={96} height={31} priority />
        )}
      </span>
      {!compact && <span className="text-sm font-semibold tracking-tight">OS</span>}
    </Link>
  );
}

export interface ShellUser {
  name: string;
  email: string;
}

/**
 * App shell (Section 4.2): desktop-first collapsible sidebar, off-canvas drawer
 * on mobile (≥ 360 px), top bar with search (Ctrl/⌘ + K), notifications,
 * theme toggle (persisted per user) and the user menu.
 */
export function AppShell({
  children,
  user,
  allowedHrefs,
  unread,
  badges: initialBadges,
  theme,
  signOut,
}: {
  children: ReactNode;
  user: ShellUser;
  allowedHrefs: string[];
  unread: number;
  /** E-86: unread notifications per sidebar module. */
  badges: Record<string, number>;
  theme: "light" | "dark";
  signOut: () => Promise<void>;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const badges = useNavBadges(initialBadges);

  useEffect(() => {
    try {
      // Reading a stored preference after mount avoids a hydration mismatch.
      setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {
      /* storage unavailable (private mode) — keep the default */
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      } catch {
        /* storage unavailable — preference just won't persist */
      }
      return !c;
    });
  };

  return (
    <div className="flex min-h-dvh bg-background text-foreground">
      <ThemeSync theme={theme} />
      <a
        href="#main"
        className="sr-only z-50 rounded-xl bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside
        className={cn(
          "sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto border-r border-sidebar-border bg-sidebar lg:flex",
          collapsed ? "w-18" : "w-64",
        )}
      >
        <div className={cn("flex h-16 shrink-0 items-center px-4", collapsed && "justify-center px-0")}>
          <BrandMark compact={collapsed} />
        </div>
        <AppSidebar collapsed={collapsed} allowedHrefs={allowedHrefs} badges={badges} />
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button
            type="button"
            className="absolute inset-0 bg-foreground/40"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative flex h-full w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-sidebar-border bg-sidebar">
            <div className="flex h-16 shrink-0 items-center justify-between px-4">
              <BrandMark />
              <Button variant="ghost" size="icon" aria-label="Close navigation" onClick={() => setMobileOpen(false)}>
                <X aria-hidden="true" />
              </Button>
            </div>
            <AppSidebar
              collapsed={false}
              allowedHrefs={allowedHrefs}
              badges={badges}
              onNavigate={() => setMobileOpen(false)}
            />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-1 border-b border-border bg-background/90 px-2 backdrop-blur sm:gap-2 sm:px-4">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
          >
            <Menu aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="hidden lg:inline-flex"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={toggleCollapsed}
          >
            {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
          </Button>
          <div className="hidden sm:block lg:hidden">
            <BrandMark />
          </div>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="ml-1 flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border bg-input px-3 text-sm text-muted-foreground hover:bg-muted sm:max-w-sm"
            aria-label="Search and go to (Ctrl+K)"
          >
            <Search aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">Go to…</span>
            <kbd className="ml-auto hidden rounded-md border border-border px-1.5 font-sans text-xs md:inline">
              Ctrl K
            </kbd>
          </button>
          <div className="ml-auto flex items-center gap-0.5">
            <NotificationBell initial={unread} />
            <ThemeToggle />
            <UserMenu user={user} signOut={signOut} />
          </div>
        </header>
        <main id="main" className="flex-1">
          {children}
        </main>
        <footer className="border-t border-border px-4 py-4 text-xs text-muted-foreground sm:px-6">
          BIZmaster Solutions | More Scale. Less Complexity.
        </footer>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} allowedHrefs={allowedHrefs} />
    </div>
  );
}
