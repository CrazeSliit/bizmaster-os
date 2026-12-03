"use server";

import { revalidatePath } from "next/cache";
import { int, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { addHoliday, deleteHoliday, importHolidaysCsv } from "@/server/services/calendar";
import { saveApprovalRule } from "@/server/services/approvals";
import { SETTING_LABELS, getSetting, updateSetting, type SettingKey } from "@/server/services/settings";
import { prisma } from "@/server/db";
import { SEQUENCE_KEYS } from "@/lib/numbering";
import type { ActionState } from "@/lib/action-state";

const ROUTE = { routeKey: "settings.home" };

function done(res: ActionState): ActionState {
  if (res.ok) revalidatePath("/settings");
  return res;
}

export async function saveWorkingWeekAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await updateSetting(
          actor,
          "calendar.workingWeek",
          {
            workDays: fd.getAll("workDays").map(Number),
            dayStart: str(fd, "dayStart"),
            dayEnd: str(fd, "dayEnd"),
            saturdayHalfDay: fd.get("saturdayHalfDay") === "on",
            saturdayEnd: str(fd, "saturdayEnd"),
          },
          int(fd, "version"),
        );
        return "Working week saved. Deadlines and SLAs use it from now on.";
      },
      ROUTE,
    ),
  );
}

export async function saveDueDateShiftAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await updateSetting(
          actor,
          "calendar.dueDateShift",
          { payment: str(fd, "payment"), task: str(fd, "task") },
          int(fd, "version"),
        );
        return "Saved.";
      },
      ROUTE,
    ),
  );
}

export async function saveApprovalTimingAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await updateSetting(
          actor,
          "approvals.timing",
          {
            reminderAfterWorkingDays: Number(str(fd, "reminder")),
            escalateAfterWorkingDays: Number(str(fd, "escalate")),
          },
          int(fd, "version"),
        );
        return "Approval timing saved.";
      },
      ROUTE,
    ),
  );
}

export async function saveDigestAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await updateSetting(
          actor,
          "notifications.digest",
          { enabled: fd.get("enabled") === "on", time: str(fd, "time") },
          int(fd, "version"),
        );
        return "Digest saved.";
      },
      ROUTE,
    ),
  );
}

export async function savePrefixesAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const current = await getSetting(prisma, "numbering.prefixes");
        const next = { ...current };
        for (const key of SEQUENCE_KEYS) next[key] = str(fd, `prefix_${key}`).toUpperCase();
        await updateSetting(actor, "numbering.prefixes", next, int(fd, "version"));
        return "Prefixes saved. New numbers use them; existing numbers never change.";
      },
      ROUTE,
    ),
  );
}

export async function addHolidayAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await addHoliday(actor, {
          date: str(fd, "date"),
          name: str(fd, "name"),
          kind: str(fd, "kind") as "public",
          verified: true,
        });
        return "Holiday added.";
      },
      ROUTE,
    ),
  );
}

export async function deleteHolidayAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        await deleteHoliday(actor, str(fd, "id"));
        return "Holiday removed.";
      },
      ROUTE,
    ),
  );
}

const MAX_CSV_BYTES = 200_000;

export async function importHolidaysAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const file = fd.get("file");
        let csv = str(fd, "csv");
        if (file instanceof File && file.size > 0) {
          // 11.4: file-upload type/size checks.
          if (file.size > MAX_CSV_BYTES) throw new ValidationError("The file is too large (max 200 KB).");
          if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") throw new ValidationError("Upload a .csv file.");
          csv = await file.text();
        }
        if (!csv) throw new ValidationError("Choose a CSV file or paste its contents.");
        const report = await importHolidaysCsv(actor, csv);
        if (report.errors.length) {
          const lines = report.errors
            .slice(0, 5)
            .map((e) => `line ${e.line}: ${e.message}`)
            .join("; ");
          throw new ValidationError(
            `Nothing was imported — fix these rows first: ${lines}${report.errors.length > 5 ? " …" : ""}`,
          );
        }
        return `Imported: ${report.created} new, ${report.updated} updated.`;
      },
      ROUTE,
    ),
  );
}

export async function saveRuleAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const conditions: Record<string, unknown> = {};
        const min = str(fd, "minAmount");
        const max = str(fd, "maxAmount");
        if (min) conditions.minAmount = min;
        if (max) conditions.maxAmount = max;
        for (const flag of ["newVendor", "withinBudget"] as const) {
          const v = str(fd, flag);
          if (v === "yes") conditions[flag] = true;
          if (v === "no") conditions[flag] = false;
        }
        const id = str(fd, "id") || null;
        await saveApprovalRule(
          actor,
          id,
          {
            name: str(fd, "name"),
            type: str(fd, "type"),
            priority: int(fd, "priority"),
            approverRoleKey: str(fd, "approverRoleKey"),
            conditions,
            active: fd.get("active") === "on",
          },
          id ? int(fd, "version") : undefined,
        );
        return id ? "Rule updated." : "Rule added.";
      },
      ROUTE,
    ),
  );
}

/** Module rules edited on this page. Each value is validated by its setting schema in the service. */
const MODULE_KEYS = [
  "crm.assignment",
  "crm.rules",
  "finance.salesPaymentBadge",
  "finance.reminders",
  "finance.invoicing",
  "finance.collection",
  "hr.statutory",
  "hr.payroll",
  "ops.slaHours",
  "command.dashboard",
  "finance.staffPay",
  "finance.salesSplit",
] as const satisfies readonly SettingKey[];
type ModuleKey = (typeof MODULE_KEYS)[number];

export async function saveModuleSettingAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  return done(
    await runAction(
      fd,
      async (actor) => {
        const key = str(fd, "settingKey") as ModuleKey;
        if (!MODULE_KEYS.includes(key)) throw new ValidationError("Unknown setting.");
        let next: Record<string, unknown>;
        if (key === "crm.assignment") {
          const bySource: Record<string, string> = {};
          for (const [k, v] of fd.entries())
            if (k.startsWith("src_") && typeof v === "string" && v) bySource[k.slice(4)] = v;
          next = { mode: str(fd, "mode"), bySource };
        } else {
          // Same shape as the stored value: numbers, switches and text.
          const current = (await getSetting(prisma, key)) as Record<string, unknown>;
          next = {};
          for (const [k, v] of Object.entries(current)) {
            next[k] =
              typeof v === "number"
                ? str(fd, k) === ""
                  ? Number.NaN
                  : Number(str(fd, k))
                : typeof v === "boolean"
                  ? fd.get(k) === "on"
                  : str(fd, k);
          }
        }
        await updateSetting(actor, key, next, int(fd, "version"));
        return `${SETTING_LABELS[key]} saved.`;
      },
      ROUTE,
    ),
  );
}
