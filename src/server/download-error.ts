import { DomainError } from "@/server/errors";
import { logger } from "@/server/logger";

/**
 * The answer of a download route that can't give the file: a reason the user can read instead of the browser's own
 * error page, and a log entry for anything unexpected (E-74).
 */
export function downloadError(e: unknown, what: string, context: Record<string, string>): Response {
  const text = (body: string, status: number) =>
    new Response(body, {
      status,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  if (e instanceof DomainError) return text(e.message, e.status);
  logger.error({ err: e, ...context }, `${what} failed`);
  return text("Something went wrong and the file couldn't be opened. Please try again.", 500);
}
