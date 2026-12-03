"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checked, int, opt, optInt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { fileFromForm } from "@/server/services/files";
import {
  activateRenewal,
  bulkAddDomains,
  cancelRenewal,
  completeAudit,
  confirmBudget,
  createRenewal,
  markRenewalPaid,
  openAuditNow,
  preparePayment,
  reviewAuditItem,
  reviewRenewal,
  updateRenewal,
  type RenewalInput,
} from "@/server/services/renewals";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "renewals.home" };

function input(fd: FormData): RenewalInput {
  const offsets = str(fd, "reminderOffsets");
  return {
    kind: str(fd, "kind") as RenewalInput["kind"],
    name: str(fd, "name"),
    provider: str(fd, "provider"),
    plan: opt(fd, "plan"),
    ownerId: opt(fd, "ownerId"),
    credentialHolderUserId: opt(fd, "credentialHolderUserId"),
    twoFactorHolderUserId: opt(fd, "twoFactorHolderUserId"),
    vaultReference: opt(fd, "vaultReference"),
    ownership: (str(fd, "ownership") || "company") as RenewalInput["ownership"],
    clientCompanyId: opt(fd, "clientCompanyId"),
    cost: str(fd, "cost"),
    currency: str(fd, "currency") || "LKR",
    fxRate: opt(fd, "fxRate"),
    billingCycle: str(fd, "billingCycle") as RenewalInput["billingCycle"],
    cycleMonths: optInt(fd, "cycleMonths"),
    seats: optInt(fd, "seats"),
    startDate: opt(fd, "startDate"),
    renewalDate: str(fd, "renewalDate"),
    autoRenew: checked(fd, "autoRenew"),
    registeredToCompanyAccount: checked(fd, "registeredToCompanyAccount"),
    reminderOffsets: offsets
      ? offsets
          .split(/[,\s]+/)
          .filter(Boolean)
          .map((n) => Number(n))
      : undefined,
    businessUnitId: opt(fd, "businessUnitId"),
    notes: opt(fd, "notes"),
  };
}

function done(res: ActionState, id?: string): ActionState {
  if (res.ok) {
    revalidatePath("/renewals");
    if (id) revalidatePath(`/renewals/${id}`);
  }
  return res;
}

export async function createRenewalAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let id = "";
  const res = await runAction(
    fd,
    async (actor) => {
      id = (await createRenewal(actor, input(fd))).id;
    },
    ROUTE,
  );
  if (!res.ok) return res;
  revalidatePath("/renewals");
  redirect(`/renewals/${id}?created=1`);
}

export async function updateRenewalAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  return done(
    await runAction(
      fd,
      async (actor) => {
        await updateRenewal(actor, id, input(fd), int(fd, "version"));
        return "Saved. Reminders follow the new dates.";
      },
      ROUTE,
    ),
    id,
  );
}

export async function bulkDomainsAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const res = await bulkAddDomains(actor, String(fd.get("lines") ?? ""), {
          provider: opt(fd, "provider"),
          ownerId: opt(fd, "ownerId"),
          cost: opt(fd, "cost"),
        });
        if (res.errors.length) {
          throw new ValidationError(
            `Nothing was added — fix these first: ${res.errors.map((e) => (e.line ? `line ${e.line}: ${e.message}` : e.message)).join("; ")}`,
          );
        }
        return `${res.created} domain${res.created === 1 ? "" : "s"} added. Drafts without a date or owner wait in the Drafts view.`;
      },
      ROUTE,
    ),
  );
}

export async function activateAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  return done(
    await runAction(
      fd,
      async (actor) => {
        await activateRenewal(actor, id, str(fd, "ownerId"), str(fd, "renewalDate"), int(fd, "version"));
        return "Activated — reminders are scheduled.";
      },
      ROUTE,
    ),
    id,
  );
}

export async function reviewAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const decision = str(fd, "decision");
  if (decision !== "keep" && decision !== "cancel")
    return { ok: false, error: "Choose keep or cancel.", at: Date.now() };
  return done(
    await runAction(
      fd,
      async (actor) => {
        await reviewRenewal(actor, id, { decision, reason: opt(fd, "reason"), version: int(fd, "version") });
        return decision === "keep"
          ? "Review recorded — keep it."
          : "Cancelled. A task to cancel at the provider was created.";
      },
      ROUTE,
    ),
    id,
  );
}

export async function cancelAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  return done(
    await runAction(
      fd,
      async (actor) => {
        await cancelRenewal(actor, id, str(fd, "reason"), int(fd, "version"));
        return "Cancelled. A task to cancel at the provider was created.";
      },
      ROUTE,
    ),
    id,
  );
}

export async function budgetAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  return done(
    await runAction(
      fd,
      async (actor) => {
        const res = await confirmBudget(actor, id, { newCost: opt(fd, "newCost"), version: int(fd, "version") });
        return res.approvalRequested
          ? "The higher price went for approval. It applies once approved."
          : "Budget confirmed.";
      },
      ROUTE,
    ),
    id,
  );
}

export async function prepareAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  return done(
    await runAction(
      fd,
      async (actor) => {
        await preparePayment(actor, id, int(fd, "version"));
        return "Payment prepared — Finance can now pay it.";
      },
      ROUTE,
    ),
    id,
  );
}

export async function markPaidAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  return done(
    await runAction(
      fd,
      async (actor) => {
        const receipt = await fileFromForm(fd.get("receipt"));
        const { item } = await markRenewalPaid(actor, id, {
          amount: str(fd, "amount"),
          paidOn: str(fd, "paidOn"),
          receipt,
          note: opt(fd, "note"),
          version: int(fd, "version"),
        });
        return `Paid. Next renewal: ${item.renewalDate.toISOString().slice(0, 10)}. The expense was recorded in Finance.`;
      },
      ROUTE,
    ),
    id,
  );
}

export async function openAuditAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await openAuditNow(actor);
        return "This quarter's audit is open.";
      },
      ROUTE,
    ),
  );
}

export async function reviewAuditItemAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await reviewAuditItem(actor, str(fd, "itemId"), {
          stillUsed: str(fd, "stillUsed") === "yes",
          seatsUsed: optInt(fd, "seatsUsed"),
          valueScore: int(fd, "valueScore"),
          ownerConfirmed: checked(fd, "ownerConfirmed"),
          outcome: str(fd, "outcome") as "keep" | "reduce" | "cancel",
          notes: opt(fd, "notes"),
        });
        return "Reviewed.";
      },
      ROUTE,
    ),
  );
}

export async function completeAuditAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await completeAudit(actor, str(fd, "auditId"));
        return "Audit completed.";
      },
      ROUTE,
    ),
  );
}
