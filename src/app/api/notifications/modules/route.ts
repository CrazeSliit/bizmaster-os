import { requireActor } from "@/server/auth/next";
import { DomainError } from "@/server/errors";
import { unreadByModule } from "@/server/services/notifications";

export const dynamic = "force-dynamic";

/** E-86: unread notifications per sidebar module, fetched when the bell's live count changes. */
export async function GET() {
  try {
    const actor = await requireActor();
    return Response.json(await unreadByModule(actor), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return new Response(null, { status: e instanceof DomainError ? e.status : 500 });
  }
}
