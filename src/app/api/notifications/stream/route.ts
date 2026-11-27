import { requireActor } from "@/server/auth/next";
import { DomainError } from "@/server/errors";
import { unreadCount } from "@/server/services/notifications";

export const dynamic = "force-dynamic";

const INTERVAL_MS = 15_000;
/** The browser reconnects automatically; short streams keep idle-timeout checks honest. */
const LIFETIME_MS = 5 * 60_000;

/** Server-sent events: the unread notification count for the bell (5.7). */
export async function GET(req: Request) {
  let actor;
  try {
    actor = await requireActor();
  } catch (e) {
    const status = e instanceof DomainError ? e.status : 500;
    return new Response(null, { status });
  }

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    async start(controller) {
      const started = Date.now();
      const send = async () => {
        try {
          const n = await unreadCount(actor);
          controller.enqueue(encoder.encode(`event: unread\ndata: ${n}\n\n`));
          if (Date.now() - started > LIFETIME_MS) {
            clearInterval(timer);
            controller.close();
          }
        } catch {
          clearInterval(timer);
          controller.close();
        }
      };
      controller.enqueue(encoder.encode(`retry: ${INTERVAL_MS}\n\n`));
      await send();
      timer = setInterval(send, INTERVAL_MS);
      req.signal.addEventListener("abort", () => clearInterval(timer));
    },
    cancel() {
      clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
