import type { InvoiceStatus } from "@prisma/client";
import type { Tone } from "@/components/ui/status";

/** Invoice status label + tone (Section 4.2). */
export const INVOICE_STATUS: Record<InvoiceStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  ready: { label: "Ready to approve", tone: "info" },
  approved: { label: "Approved — not sent", tone: "info" },
  sent: { label: "Sent", tone: "info" },
  partly_paid: { label: "Partly paid", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  overdue: { label: "Overdue", tone: "danger" },
  void: { label: "Void", tone: "neutral" },
  written_off: { label: "Written off", tone: "neutral" },
};
