import { requireActor } from "@/server/auth/next";
import { downloadError } from "@/server/download-error";
import { invoicePrintPdf } from "@/server/services/finance/invoices";

export const dynamic = "force-dynamic";

/** E-85: an invoice for the print dialog (E-70) — the issued PDF, or a draft preview. Nothing is stored or changed. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const actor = await requireActor();
    const file = await invoicePrintPdf(actor, id);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(file.fileName)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return downloadError(e, "invoice PDF", { invoiceId: id });
  }
}
