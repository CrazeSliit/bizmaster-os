"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { MODULES } from "@/config/modules";
import { Icon } from "@/components/shared/icon";
import { cn } from "@/lib/utils";

interface Entry {
  href: string;
  label: string;
  module: string;
  icon: (typeof MODULES)[number]["icon"];
}

/**
 * Command palette shell (5.9, M1): Ctrl/⌘ + K jumps to any screen the user may
 * open. Record search (companies, invoices …) and quick actions join as their
 * modules are built (M3+), through the same permission filter.
 */
export function CommandPalette({
  open,
  onClose,
  allowedHrefs,
}: {
  open: boolean;
  onClose: () => void;
  allowedHrefs: string[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const allowed = new Set(allowedHrefs);
    return MODULES.flatMap((m) =>
      m.routes
        .filter((r) => allowed.has(r.href))
        .map((r) => ({ href: r.href, label: r.label, module: m.label, icon: r.icon })),
    );
  }, [allowedHrefs]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => `${e.label} ${e.module}`.toLowerCase().includes(q));
  }, [entries, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  if (!open) return null;

  const go = (href: string) => {
    onClose();
    router.push(href);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Go to"
    >
      <button type="button" className="absolute inset-0 bg-foreground/40" aria-label="Close" onClick={onClose} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-sm">
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            }
            if (e.key === "Enter" && results[active]) go(results[active].href);
          }}
          placeholder="Type a screen name…"
          aria-label="Search screens"
          aria-controls="palette-results"
          aria-activedescendant={results[active] ? `palette-${active}` : undefined}
          className="h-12 w-full border-b border-border bg-transparent px-4 text-sm outline-none placeholder:text-muted-foreground"
        />
        <ul id="palette-results" role="listbox" className="max-h-80 overflow-y-auto p-2">
          {results.length === 0 && (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">No screen matches “{query}”.</li>
          )}
          {results.map((r, i) => (
            <li
              key={r.href}
              id={`palette-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => go(r.href)}
              className={cn(
                "flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm",
                i === active && "bg-muted",
              )}
            >
              <Icon name={r.icon} className="size-4 text-muted-foreground" />
              <span>{r.label}</span>
              <span className="ml-auto text-xs text-muted-foreground">{r.module}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
