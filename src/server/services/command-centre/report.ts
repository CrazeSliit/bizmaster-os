/**
 * The Command Centre tabs as data and as files. The screen, the JSON endpoint, the CSV and the PDF all
 * come from the same tables, so a number can't differ between them (16A). Exports are sensitive: they need
 * a fresh 2FA step-up and are written to the audit log — as HR entries for the HR tab (11.4, SEC-S5).
 */
import { ValidationError } from "@/server/errors";
import type { Actor } from "@/server/policies/actor";
import { PAY_AND_HR } from "@/server/policies/command";
import { requireSensitiveExport } from "@/server/services/audit-query";
import { clients, clientsTables } from "@/server/services/command-centre/clients";
import { expenses, expensesTables } from "@/server/services/command-centre/expenses";
import { partners, partnersTables } from "@/server/services/command-centre/partners";
import { pay, payTables } from "@/server/services/command-centre/pay";
import { operation, operationTables } from "@/server/services/command-centre/operation";
import { people, peopleTables } from "@/server/services/command-centre/people";
import { performance, performanceTables } from "@/server/services/command-centre/performance";
import { pipeline, pipelineTables } from "@/server/services/command-centre/pipeline";
import { renewals, renewalsTables } from "@/server/services/command-centre/renewals";
import { sales, salesTables } from "@/server/services/command-centre/sales";
import { today, todayTables } from "@/server/services/command-centre/today";
import type { CommandFilters } from "@/server/services/command-centre/filters";
import { TAB_LABELS, type CommandTab, type ReportTable } from "@/lib/command";
import { csvCell } from "@/lib/csv";
import { TIME_ZONE } from "@/config/brand";
import { toDateKey } from "@/lib/workdays";
import { renderCommandReportPdf } from "@/pdf/command-report";

export const BUSINESS_VIEWS = ["performance", "sales"] as const;
export type BusinessView = (typeof BUSINESS_VIEWS)[number];
export const isBusinessView = (v: string | undefined): v is BusinessView =>
  (BUSINESS_VIEWS as readonly string[]).includes(v ?? "");

export interface TabReport {
  tab: CommandTab;
  title: string;
  period: string;
  tables: ReportTable[];
}

/** Every table of a tab. Performance carries the team and the member version, Sales the monthly and the cumulative one. */
export async function tabReport(
  actor: Actor,
  tab: CommandTab,
  view: BusinessView,
  f: CommandFilters,
  now: Date = new Date(),
): Promise<TabReport> {
  const asAt = `As at ${toDateKey(now, TIME_ZONE)}`;
  switch (tab) {
    case "today":
      return { tab, title: TAB_LABELS.today, period: asAt, tables: todayTables(await today(actor, now)) };
    case "partners": {
      const p = await partners(actor, f, now);
      return { tab, title: TAB_LABELS.partners, period: p.range.label, tables: partnersTables(p) };
    }
    case "pipeline": {
      const p = await pipeline(actor, f, now);
      return { tab, title: TAB_LABELS.pipeline, period: p.range.label, tables: pipelineTables(p) };
    }
    case "operation": {
      const o = await operation(actor, f, now);
      return { tab, title: TAB_LABELS.operation, period: o.range.label, tables: operationTables(o) };
    }
    case "clients":
      return { tab, title: TAB_LABELS.clients, period: asAt, tables: clientsTables(await clients(actor, now)) };
    case "hr": {
      const p = await people(actor, now);
      return { tab, title: TAB_LABELS.hr, period: p.month, tables: peopleTables(p) };
    }
    case "finance": {
      const p = await pay(actor, f, now);
      return { tab, title: TAB_LABELS.finance, period: p.label, tables: payTables(p) };
    }
    case "renewals":
      return { tab, title: TAB_LABELS.renewals, period: asAt, tables: renewalsTables(await renewals(actor, f, now)) };
    case "expenses": {
      const x = await expenses(actor, f, now);
      return { tab, title: TAB_LABELS.expenses, period: x.range.label, tables: expensesTables(x) };
    }
    case "business": {
      if (view === "sales") {
        const s = await sales(actor, f, now);
        return { tab, title: "Sales", period: s.range.label, tables: salesTables(s) };
      }
      const p = await performance(actor, f, now);
      return {
        tab,
        title: "Performance",
        period: p.range.label,
        tables: [...performanceTables(p, "team"), ...performanceTables(p, "member")],
      };
    }
  }
}

/** Spreadsheets need numbers: "1,010,000" → 1010000 and "+7.9%" → 7.9%. A negative percentage is a number too, not a formula. */
function csvValue(cell: string): string {
  const v = /^-?\d{1,3}(,\d{3})+$/.test(cell) ? cell.replaceAll(",", "") : cell.replace(/^\+(?=\d)/, "");
  return /^-?\d+(\.\d+)?%$/.test(v) ? v : csvCell(v);
}

export function reportCsv(r: TabReport): string {
  const line = (cells: string[]) => cells.map(csvValue).join(",");
  const blocks = r.tables.map((t) =>
    [
      csvCell(`${t.title} — ${r.period}`),
      line(t.columns.map((c) => c.label)),
      ...t.rows.map(line),
      ...(t.total ? [line(t.total)] : []),
    ].join("\r\n"),
  );
  return blocks.join("\r\n\r\n") + "\r\n";
}

export interface ExportedFile {
  fileName: string;
  contentType: string;
  base64: string;
}

export async function exportTab(
  actor: Actor,
  tab: CommandTab,
  view: BusinessView,
  f: CommandFilters,
  format: string,
  now: Date = new Date(),
): Promise<ExportedFile> {
  if (format !== "csv" && format !== "pdf") throw new ValidationError("Choose CSV or PDF.");
  const r = await tabReport(actor, tab, view, f, now);
  await requireSensitiveExport(
    actor,
    {
      entityType: "CommandCentre",
      description: `${r.title} ${r.period} (${format})`,
      rowCount: r.tables.reduce((n, t) => n + t.rows.length, 0),
      sensitivity: PAY_AND_HR.includes(tab) ? "hr" : "normal",
    },
    now,
  );
  const name = `${toDateKey(now, TIME_ZONE)}_BIZmaster_${r.title.replace(/[^A-Za-z]+/g, "-")}.${format}`;
  // The BOM lets Excel read the dashes and names as UTF-8.
  if (format === "csv")
    return {
      fileName: name,
      contentType: "text/csv;charset=utf-8",
      base64: Buffer.from(`﻿${reportCsv(r)}`, "utf8").toString("base64"),
    };
  return {
    fileName: name,
    contentType: "application/pdf",
    base64: (await renderCommandReportPdf(r)).toString("base64"),
  };
}
