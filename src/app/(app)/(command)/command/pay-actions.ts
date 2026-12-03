"use server";

import { revalidatePath } from "next/cache";
import { int, runAction, str, type ActionState } from "@/server/actions/run";
import type { UserActor } from "@/server/policies/actor";
import {
  approveStaffPayment,
  createStaffPayment,
  markStaffPaymentPaid,
  rejectStaffPayment,
} from "@/server/services/finance/staff-payments";

/** 16H pay entries. Who may do what, the step-up and the audit are in the service. */
async function act(fd: FormData, fn: (actor: UserActor) => Promise<string>): Promise<ActionState> {
  const res = await runAction(fd, fn, { routeKey: "command.home" });
  if (res.ok) revalidatePath("/command");
  return res;
}

export async function createPayAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    const [kind, payeeId] = str(fd, "payee").split(":");
    const e = await createStaffPayment(actor, {
      employeeId: kind === "employee" ? payeeId : undefined,
      partnerId: kind === "partner" ? payeeId : undefined,
      type: str(fd, "type") as "commission",
      month: str(fd, "month"),
      amount: str(fd, "amount").replaceAll(",", ""),
      reason: str(fd, "reason"),
      correctsId: str(fd, "correctsId") || undefined,
    });
    return e.ownerRequired ? "Added. It needs Finance and then the CEO." : "Added. It needs a Finance approval.";
  });
}

export async function approvePayAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) =>
    (await approveStaffPayment(actor, str(fd, "id"), int(fd, "version"))) === "approved"
      ? "Approved. It can be paid now."
      : "Approved by Finance. It now needs the CEO.",
  );
}

export async function rejectPayAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await rejectStaffPayment(actor, str(fd, "id"), { reason: str(fd, "reason"), version: int(fd, "version") });
    return "Done. The entry stays in the list with the reason.";
  });
}

export async function markPaidAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await markStaffPaymentPaid(actor, str(fd, "id"), {
      paidOn: str(fd, "paidOn"),
      via: str(fd, "via"),
      version: int(fd, "version"),
    });
    return "Recorded as paid.";
  });
}
