"use client";

import Link from "next/link";
import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { UNREAD_EVENT } from "./use-nav-badges";

/** In-app bell (5.7). The unread count updates live via server-sent events. */
export function NotificationBell({ initial }: { initial: number }) {
  const [count, setCount] = useState(initial);

  useEffect(() => setCount(initial), [initial]);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let source: EventSource | null = null;
    // Open the stream only after `load`: an EventSource opened during loading keeps the page "loading".
    const start = () => {
      source = new EventSource("/api/notifications/stream");
      source.addEventListener("unread", (e) => {
        const n = Number((e as MessageEvent).data);
        if (!Number.isFinite(n)) return;
        setCount(n);
        // E-86: the sidebar's module badges follow the same live count.
        window.dispatchEvent(new CustomEvent(UNREAD_EVENT, { detail: n }));
      });
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => {
      window.removeEventListener("load", start);
      source?.close();
    };
  }, []);

  const label = count ? `Notifications, ${count} unread` : "Notifications";
  return (
    <Link
      href="/notifications"
      className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "relative")}
      aria-label={label}
      title={label}
    >
      <Bell aria-hidden="true" />
      {count > 0 && (
        <span
          aria-hidden="true"
          className="absolute top-1.5 right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground"
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </Link>
  );
}
