/**
 * Route-level access (11.1/11.2) — the same decision drives the page guard,
 * the sidebar, the command palette and the table-driven access-matrix test.
 * Deny by default (P-5): a route with no resolvable area is closed.
 */
import { ALL_ROUTES, MODULES, type ModuleDef, type RouteDef } from "@/config/modules";
import { atLeast, type AccessLevel, type Area } from "@/server/policies/matrix";

export interface AccessSubject {
  access: Record<Area, AccessLevel>;
  isOwner: boolean;
}

const MODULE_OF = new Map<string, ModuleDef>();
for (const m of MODULES) for (const r of m.routes) MODULE_OF.set(r.key, m);

export function routeArea(route: RouteDef): Area | null {
  return route.access?.area ?? MODULE_OF.get(route.key)?.area ?? null;
}

export function canOpenRoute(subject: AccessSubject, route: RouteDef): boolean {
  if (route.access?.ownerOnly) return subject.isOwner;
  if (route.access?.everyone) return true;
  const area = routeArea(route);
  if (!area) return false;
  return atLeast(subject.access[area], route.access?.min ?? "limited");
}

/** Match a concrete pathname to its route definition (dynamic segments like [clientId] included). */
export function routeForPath(pathname: string): RouteDef | null {
  const clean = pathname.replace(/\/+$/, "") || "/";
  let best: RouteDef | null = null;
  for (const r of ALL_ROUTES) {
    const pattern = new RegExp(`^${r.href.replace(/\[[^\]]+\]/g, "[^/]+")}(/.*)?$`);
    if (pattern.test(clean) && (!best || r.href.length > best.href.length)) best = r;
  }
  return best;
}

/** Hrefs this subject may open — passed to the client sidebar / command palette. */
export function openableHrefs(subject: AccessSubject): string[] {
  return ALL_ROUTES.filter((r) => canOpenRoute(subject, r)).map((r) => r.href);
}
