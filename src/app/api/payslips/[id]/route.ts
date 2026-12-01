import { requireActor } from "@/server/auth/next";
import { downloadError } from "@/server/download-error";
import { getPayslip } from "@/server/services/hr/payroll";
import { renderPayslipPdf } from "@/pdf/payslip";

export const dynamic = "force-dynamic";

/** A payslip PDF, rendered on request after the access check (own payslip once paid; HR, Finance, Owner). Viewing is audited. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const actor = await requireActor();
    const data = await getPayslip(actor, id);
    const pdf = await renderPayslipPdf(data);
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${data.period}_${data.empNo}_Payslip.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return downloadError(e, "payslip PDF", { payslipId: id });
  }
}
