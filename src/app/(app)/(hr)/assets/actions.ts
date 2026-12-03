"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { int, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import {
  assignAsset,
  registerAsset,
  reportLoss,
  returnAsset,
  updateAsset,
  ASSET_TYPES,
} from "@/server/services/assets";
import { createVendor, rateVendor, setVendorActive, updateVendor } from "@/server/services/vendors";
import type { ActionState } from "@/lib/action-state";

type Condition = "new" | "good" | "fair" | "poor" | "damaged";

export async function registerAssetAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      const type = str(fd, "type");
      if (!(ASSET_TYPES as readonly string[]).includes(type))
        throw new ValidationError("Choose the type.", { type: "Required" });
      const a = await registerAsset(actor, {
        type: type as "laptop",
        model: str(fd, "model"),
        serial: opt(fd, "serial"),
        purchaseDate: opt(fd, "purchaseDate") ?? "",
        purchaseCost: opt(fd, "purchaseCost")?.replace(/,/g, "") ?? "",
        vendorId: opt(fd, "vendorId"),
        warrantyExpiry: opt(fd, "warrantyExpiry") ?? "",
        condition: (opt(fd, "condition") ?? "good") as Condition,
        notes: opt(fd, "notes"),
      });
      target = `/assets/${a.id}`;
    },
    { routeKey: "assets.home" },
  );
  if (!res.ok) return res;
  revalidatePath("/assets");
  redirect(target);
}

export async function assetAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "assign":
          await assignAsset(actor, id, {
            employeeId: str(fd, "employeeId"),
            condition: (opt(fd, "condition") ?? "good") as Condition,
            notes: opt(fd, "notes"),
          });
          return "Assigned.";
        case "return":
          await returnAsset(actor, id, {
            condition: (opt(fd, "condition") ?? "good") as Condition,
            notes: opt(fd, "notes"),
          });
          return "Returned and condition noted.";
        case "loss":
          await reportLoss(actor, id, { kind: str(fd, "kind") as "lost", details: str(fd, "details") });
          return "Reported — it is written off only once approved.";
        case "update":
          await updateAsset(actor, id, {
            model: opt(fd, "model"),
            serial: opt(fd, "serial"),
            warrantyExpiry: opt(fd, "warrantyExpiry") ?? "",
            condition: opt(fd, "condition") as Condition | undefined,
            notes: opt(fd, "notes"),
            version: int(fd, "version"),
          });
          return "Saved.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "asset.detail" },
  );
  if (res.ok) {
    revalidatePath("/assets");
    revalidatePath(`/assets/${id}`);
  }
  return res;
}

function vendorFields(fd: FormData) {
  return {
    name: str(fd, "name"),
    serviceProvided: str(fd, "serviceProvided"),
    paymentTerms: opt(fd, "paymentTerms"),
    contractUrl: opt(fd, "contractUrl") ?? "",
    contractExpiry: opt(fd, "contractExpiry") ?? "",
    ownerId: opt(fd, "ownerId"),
    notes: opt(fd, "notes"),
    contacts: opt(fd, "contactName")
      ? [{ name: str(fd, "contactName"), email: opt(fd, "contactEmail") ?? "", phone: opt(fd, "contactPhone") ?? "" }]
      : [],
  };
}

export async function vendorAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "create": {
          const v = await createVendor(actor, vendorFields(fd));
          return v.status === "pending_approval"
            ? "Vendor added — waiting for the Owner's approval (VEN-01)."
            : "Vendor added.";
        }
        case "update":
          await updateVendor(actor, str(fd, "id"), vendorFields(fd), int(fd, "version"));
          return "Saved.";
        case "rate":
          await rateVendor(actor, str(fd, "id"), Number(str(fd, "rating")));
          return "Rating saved.";
        case "active":
          await setVendorActive(actor, str(fd, "id"), str(fd, "active") === "true");
          return "Saved.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "vendors.home" },
  );
  if (res.ok) revalidatePath("/vendors");
  return res;
}
