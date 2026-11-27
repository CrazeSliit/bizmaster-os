"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { setThemeAction } from "@/app/(app)/shell-actions";

const subscribe = () => () => {};

/** Top-bar toggle, labelled like the website: "Switch to Dark / Light" (Section 4.2). Persisted per user. */
export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  // Theme is only known on the client; render a neutral label on the server.
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const isDark = mounted && resolvedTheme === "dark";
  const label = isDark ? "Switch to Light" : "Switch to Dark";

  const toggle = () => {
    const next = isDark ? "light" : "dark";
    setTheme(next);
    void setThemeAction(next);
  };

  return (
    <Button variant="ghost" size="icon" aria-label={label} title={label} onClick={toggle}>
      {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
    </Button>
  );
}

/** Applies the user's saved theme on a new device / browser (4.2 "persisted per user"). */
export function ThemeSync({ theme }: { theme: "light" | "dark" }) {
  const { setTheme } = useTheme();
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current) return;
    applied.current = true;
    setTheme(theme);
  }, [theme, setTheme]);
  return null;
}
