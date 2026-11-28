import { requireActor } from "@/server/auth/next";
import { changeBus } from "@/server/cache/bus";
import { DomainError } from "@/server/errors";
import { unreadCount } from "@/server/services/notifications";
import { unreadStream } from "@/server/services/notification-stream";

export const dynamic = "force-dynamic";

/** Server-sent events: the unread notification count for the bell (5.7), pushed on change (E-51). */
export async function GET(req: Request) {
  let actor;
  try {
    actor = await requireActor();
  } catch (e) {
    const status = e instanceof DomainError ? e.status : 500;
    return new Response(null, { status });
  }
  const stream = unreadStream(actor.userId, () => unreadCount(actor), changeBus(), undefined, req.signal);
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
