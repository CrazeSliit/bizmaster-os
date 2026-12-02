"use client";

import { useEffect, useRef, useState } from "react";

/** The bell announces each new unread count on this window event (E-86). */
export const UNREAD_EVENT = "bizmaster:unread";

/**
 * E-86: unread notifications per sidebar module. Starts from the server's numbers and re-reads them whenever the
 * bell's live count changes, so a badge appears when something new arrives and goes when it has been read.
 */
export function useNavBadges(initial: Record<string, number>): Record<string, number> {
  const [badges, setBadges] = useState(initial);
  const last = useRef<number>(Object.values(initial).reduce((t, n) => t + n, 0));

  useEffect(() => setBadges(initial), [initial]);

  useEffect(() => {
    let cancelled = false;
    const onUnread = (e: Event) => {
      const n = Number((e as CustomEvent<number>).detail);
      if (!Number.isFinite(n) || n === last.current) return;
      last.current = n;
      fetch("/api/notifications/modules", { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<Record<string, number>>) : null))
        .then((next) => {
          if (next && !cancelled) setBadges(next);
        })
        .catch(() => {
          /* offline or signed out — the badges catch up on the next change */
        });
    };
    window.addEventListener(UNREAD_EVENT, onUnread);
    return () => {
      cancelled = true;
      window.removeEventListener(UNREAD_EVENT, onUnread);
    };
  }, []);

  return badges;
}
