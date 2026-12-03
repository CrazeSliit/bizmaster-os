import { requireActor } from "@/server/auth/next";
import { downloadError } from "@/server/download-error";
import { getPack } from "@/server/services/reviews";
import { renderReviewPackPdf } from "@/pdf/review-pack";

export const dynamic = "force-dynamic";

/** The review pack as a PDF — only the sections the reader may see. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const actor = await requireActor();
    const { pack, label, sections } = await getPack(actor, id);
    const pdf = await renderReviewPackPdf({
      title: `${pack.cadence[0].toUpperCase()}${pack.cadence.slice(1)} review`,
      period: label,
      status: pack.status,
      sections,
    });
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${pack.period}_BIZmaster_${pack.cadence}_review${pack.status === "provisional" ? "_provisional" : ""}.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return downloadError(e, "review pack PDF", { packId: id });
  }
}
