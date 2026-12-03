/**
 * E-86: sidebar badges. Each unread notification belongs to the module its link opens — the module route with the
 * longest matching path ("/finance/invoices/x" → Finance, "/command?tab=finance" → Command Centre). A link that
 * opens no module (the notifications page itself, an external page) counts only on the bell.
 */
import { MODULES } from "@/config/modules";

const ROUTES = MODULES.flatMap((m) => m.routes.map((r) => ({ href: r.href, module: m.key }))).sort(
  (a, b) => b.href.length - a.href.length,
);

/** The module a notification's link opens, or null. */
export function moduleOfLink(link: string | null | undefined): string | null {
  if (!link || !link.startsWith("/")) return null;
  const path = link.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  const hit = ROUTES.find((r) => path === r.href || path.startsWith(`${r.href}/`));
  return hit?.module ?? null;
}

/** Unread notifications per module key, from (link, count) pairs. */
export function badgesFrom(rows: { link: string | null; count: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const m = moduleOfLink(r.link);
    if (m) out[m] = (out[m] ?? 0) + r.count;
  }
  return out;
}
