/**
 * Next.js request glue: resolve the current session once per request and
 * enforce the gate (SEC-S1) and route access (11.1) for pages, server
 * actions and route handlers.
 */
import "server-only";
import { headers } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import { cache } from "react";
import { auth, requestMeta } from "@/auth";
import { getRoute } from "@/config/modules";
import { prisma } from "@/server/db";
import { writeAudit } from "@/server/audit/logger";
import { sessionGate, type GatePurpose } from "@/server/auth/gate";
import { PATH_HEADER } from "@/server/auth/path-header";
import { ForbiddenError, TwoFactorRequiredError, UnauthenticatedError } from "@/server/errors";
import type { UserActor } from "@/server/policies/actor";
import { canOpenRoute, routeForPath } from "@/server/policies/routes";
import { validateSession, type SessionResult } from "@/server/services/auth";

/** Validated once per request (React cache) — permissions are read fresh from the DB each request (SEC-S3). */
export const currentSession = cache(async (): Promise<SessionResult> => {
  const session = await auth();
  return validateSession(session?.sid, await requestMeta());
});

/** Page guard: redirects through the 2FA gate; 403 page if the route is not allowed. */
export async function requirePage(purpose: GatePurpose = "app", routeKey?: string): Promise<UserActor> {
  const result = await currentSession();
  const gate = sessionGate(result, purpose);
  if (gate.kind === "redirect") redirect(gate.to);
  if (!result.ok) redirect("/login");
  if (routeKey && !canOpenRoute(result.actor, getRoute(routeKey).route)) forbidden();
  return result.actor;
}

/**
 * Layout guard for every (app) route: the 2FA gate, then route access for the
 * requested path (from the middleware header). Runs before any streaming, so a
 * denied route answers HTTP 403 — and the denial is audited (SEC-S4).
 */
export async function requireAppRoute(): Promise<UserActor> {
  const actor = await requirePage("app");
  const pathname = (await headers()).get(PATH_HEADER);
  const route = pathname ? routeForPath(pathname) : null;
  if (route && !canOpenRoute(actor, route)) {
    await writeAudit(prisma, {
      actor,
      action: "route.open",
      entityType: "Route",
      entityId: route.href,
      outcome: "denied",
      meta: { path: pathname },
    });
    forbidden();
  }
  return actor;
}

/** For server actions and route handlers: throws typed errors instead of redirecting. */
export async function requireActor(routeKey?: string): Promise<UserActor> {
  const result = await currentSession();
  if (!result.ok) throw new UnauthenticatedError();
  if (sessionGate(result, "app").kind !== "allow") throw new TwoFactorRequiredError();
  if (routeKey && !canOpenRoute(result.actor, getRoute(routeKey).route)) throw new ForbiddenError();
  return result.actor;
}

/** For the 2FA pages' actions: signed in (first factor) but not necessarily verified. */
export async function requirePartialActor(): Promise<UserActor> {
  const result = await currentSession();
  if (!result.ok) throw new UnauthenticatedError();
  return result.actor;
}
