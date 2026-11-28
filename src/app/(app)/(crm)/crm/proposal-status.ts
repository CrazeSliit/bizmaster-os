import type { ProposalStatus } from "@prisma/client";
import type { Tone } from "@/components/ui/status";

/** Proposal status label + tone (Section 4.2 status semantics). */
export const PROPOSAL_STATUS: Record<ProposalStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  internal_review: { label: "Discount approval", tone: "info" },
  sent: { label: "Sent", tone: "info" },
  viewed: { label: "Viewed", tone: "info" },
  accepted: { label: "Accepted", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  expired: { label: "Expired", tone: "warning" },
  superseded: { label: "Superseded", tone: "neutral" },
};
