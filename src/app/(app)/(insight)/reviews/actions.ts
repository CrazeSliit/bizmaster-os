"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checked, runAction, str } from "@/server/actions/run";
import { CADENCES, generatePack, type Cadence } from "@/server/services/reviews";
import { ValidationError } from "@/server/errors";
import type { ActionState } from "@/lib/action-state";

export async function generatePackAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      const cadence = str(fd, "cadence");
      if (!(CADENCES as readonly string[]).includes(cadence)) throw new ValidationError("Choose the cadence.");
      const pack = await generatePack(actor, cadence as Cadence, str(fd, "period"), {
        provisional: checked(fd, "provisional"),
      });
      target = `/reviews?pack=${pack.id}`;
    },
    { routeKey: "reviews.home" },
  );
  if (!res.ok) return res;
  revalidatePath("/reviews");
  redirect(target);
}
