import { requireActor } from "@/server/auth/next";
import { downloadError } from "@/server/download-error";
import { generateProposalPdf } from "@/server/services/crm/proposals";

export const dynamic = "force-dynamic";

/** "Generate PDF" on a draft proposal (E-59): the PDF, for the print dialog (E-70); nothing is stored, emailed or changed. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const actor = await requireActor();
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
    // A rule the draft doesn't meet yet (validity passed, discount awaiting approval …) is shown to the user.
    return downloadError(e, "proposal PDF", { proposalId: id });
  }
}
