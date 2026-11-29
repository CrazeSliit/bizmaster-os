import { requireActor } from "@/server/auth/next";
import { DomainError } from "@/server/errors";
import { generateProposalPdf } from "@/server/services/crm/proposals";

export const dynamic = "force-dynamic";

/** "Generate PDF" on a draft proposal (E-59): downloads the PDF; nothing is stored, emailed or changed. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireActor();
    const { id } = await params;
    const file = await generateProposalPdf(actor, id);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(file.fileName)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    // A rule the draft doesn't meet yet (validity passed, discount awaiting approval …) is shown as plain text.
    if (e instanceof DomainError) return new Response(e.message, { status: e.status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    return new Response(null, { status: 500 });
  }
}
