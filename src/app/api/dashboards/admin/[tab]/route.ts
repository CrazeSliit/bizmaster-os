import { requireActor } from "@/server/auth/next";
import { DomainError } from "@/server/errors";
import { logger } from "@/server/logger";
import { isBusinessView, tabReport } from "@/server/services/command-centre/report";
import { isCommandTab } from "@/lib/command";

export const dynamic = "force-dynamic";

/** GET /api/dashboards/admin/{tab}?period= (16I): the same tables as the screen. The service decides who may read them. */
export async function GET(req: Request, { params }: { params: Promise<{ tab: string }> }) {
  try {
    const actor = await requireActor();
    const { tab } = await params;
    if (!isCommandTab(tab)) return Response.json({ error: "Unknown tab." }, { status: 404 });
    const q = new URL(req.url).searchParams;
    const get = (k: string) => q.get(k) || undefined;
    const view = get("view");
    const report = await tabReport(actor, tab, isBusinessView(view) ? view : "performance", {
      period: get("period"),
      from: get("from"),
      to: get("to"),
      teamId: get("team"),
      memberId: get("member"),
      productId: get("product"),
      partnerId: get("partner"),
      state: get("state"),
    });
    return Response.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof DomainError) return Response.json({ error: e.message }, { status: e.status });
    logger.error({ err: e }, "command centre data failed");
    return Response.json({ error: "Something went wrong." }, { status: 500 });
  }
}
