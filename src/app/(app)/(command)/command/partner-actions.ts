"use server";

import { revalidatePath } from "next/cache";
import { int, runAction, str, type ActionState } from "@/server/actions/run";
import type { UserActor } from "@/server/policies/actor";
import {
  addPartnerTerm,
  adjustPartnerLedger,
  approvePartnerPayout,
  createPartnerOrder,
  createPartnerPayout,
  holdPartnerEntry,
  markPartnerPayoutPaid,
  rejectPartnerPayout,
  savePartner,
  setPartnerOrderStatus,
} from "@/server/services/partners";

/** 16G partners. Who may do what, the step-up and the audit are in the service. */
async function act(fd: FormData, fn: (actor: UserActor) => Promise<string>): Promise<ActionState> {
  const res = await runAction(fd, fn, { routeKey: "command.home" });
  if (res.ok) revalidatePath("/command");
  return res;
}
const opt = (fd: FormData, k: string) => str(fd, k) || undefined;
const money = (fd: FormData, k: string) => str(fd, k).replaceAll(",", "") || undefined;

export async function savePartnerAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    const id = str(fd, "id");
    const sla = str(fd, "slaDays");
    await savePartner(
      actor,
      {
        name: str(fd, "name"),
        services: str(fd, "services"),
        apiStatus: str(fd, "apiStatus") as "none",
        slaDays: sla ? Number(sla) : undefined,
        active: id ? fd.get("active") === "on" : true,
      },
      id ? { id, version: int(fd, "version") } : undefined,
    );
    return id ? "Partner saved." : "Partner added. Add their terms next.";
  });
}

export async function addTermAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await addPartnerTerm(actor, {
      partnerId: str(fd, "partnerId"),
      catalogItemId: opt(fd, "catalogItemId"),
      kind: str(fd, "kind") as "fixed",
      pct: opt(fd, "pct"),
      fixedAmount: money(fd, "fixedAmount"),
      baseCost: money(fd, "baseCost"),
      directCost: money(fd, "directCost"),
      effectiveFrom: str(fd, "effectiveFrom"),
      note: opt(fd, "note"),
    });
    return "Terms added. They apply to deals won from the start date on.";
  });
}

export async function createOrderAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await createPartnerOrder(actor, {
      partnerId: str(fd, "partnerId"),
      dealLineId: str(fd, "dealLineId"),
      dueOn: opt(fd, "dueOn"),
    });
    return "Order recorded.";
  });
}

export async function orderStatusAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await setPartnerOrderStatus(actor, str(fd, "id"), { status: str(fd, "status"), version: int(fd, "version") });
    return "Order updated.";
  });
}

export async function adjustLedgerAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await adjustPartnerLedger(actor, {
      partnerId: str(fd, "partnerId"),
      amount: str(fd, "amount").replaceAll(",", ""),
      reason: str(fd, "reason"),
    });
    return "Adjustment added.";
  });
}

export async function holdEntryAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    const [id, state] = str(fd, "entry").split(":");
    const hold = state !== "held";
    await holdPartnerEntry(actor, id, { hold, reason: str(fd, "reason") });
    return hold ? "Line held." : "Line released.";
  });
}

export async function createPayoutAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) =>
    (await createPartnerPayout(actor, str(fd, "partnerId"))).ownerRequired
      ? "Payout prepared. It needs Finance and then the CEO."
      : "Payout prepared. It needs an approval.",
  );
}

export async function approvePayoutAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) =>
    (await approvePartnerPayout(actor, str(fd, "id"), int(fd, "version"))) === "approved"
      ? "Approved. It can be paid now."
      : "Approved by Finance. It now needs the CEO.",
  );
}

export async function rejectPayoutAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await rejectPartnerPayout(actor, str(fd, "id"), { reason: str(fd, "reason"), version: int(fd, "version") });
    return "Payout rejected. Its lines are free again.";
  });
}

export async function payPayoutAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return act(fd, async (actor) => {
    await markPartnerPayoutPaid(actor, str(fd, "id"), {
      paidOn: str(fd, "paidOn"),
      reference: str(fd, "reference"),
      version: int(fd, "version"),
    });
    return "Recorded as paid.";
  });
}
