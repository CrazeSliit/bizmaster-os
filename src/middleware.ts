/**
 * Edge pre-check only: without a session cookie, pages redirect to /login and
 * APIs answer 401. The real checks (session validity, 2FA gate, permissions)
 * run server-side on every request in src/server/auth/next.ts.
 *
 * It also forwards the request path to server components (PATH_HEADER) so the
 * (app) layout can refuse a forbidden route before streaming starts — that is
 * what makes the response a real HTTP 403 (11.1).
 */
import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER } from "@/server/auth/path-header";

// /api/webhooks authenticates each request itself (HMAC signature); so does /share (a signed, expiring link, E-93).
const PUBLIC_PREFIXES = [
  "/login",
  "/share",
  "/api/auth",
  "/api/health",
  "/api/webhooks",
  "/_next",
  "/brand",
  "/favicon",
  "/icon",
  "/apple-icon",
];
const SESSION_COOKIES = ["authjs.session-token", "__Secure-authjs.session-token"];

function next(req: NextRequest) {
  const headers = new Headers(req.headers);
  // Always overwrite — a client-supplied value is never trusted.
  headers.set(PATH_HEADER, req.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}.`))) {
    return next(req);
  }
  const hasSession = SESSION_COOKIES.some((name) => req.cookies.get(name)?.value);
  if (hasSession) return next(req);
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\.(?:png|svg|ico|webmanifest|txt)$).*)"],
};
