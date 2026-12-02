/**
 * Document numbering (BUILD_PROMPT 5.5): `PREFIX-YYYY-NNNN`, yearly reset,
 * proposal versions as `QUO-2026-0001-v2`. Pure formatting/parsing — the
 * allocation (transactional, gap-free) lives in src/server/services/numbering.ts.
 */

export const SEQUENCE_KEYS = [
  "LEAD",
  "OPP",
  "QUO",
  "DEAL",
  "PRJ",
  "INV",
  "CN",
  "RCPT",
  "EXP",
  "REN",
  "AST",
  "EMP",
  "VEN",
  "TKT",
] as const;

export type SequenceKey = (typeof SEQUENCE_KEYS)[number];

export interface SequenceDef {
  label: string;
  /** Invoices and credit notes must never skip a number (tax/audit requirement). */
  gapFree: boolean;
}

export const SEQUENCES: Record<SequenceKey, SequenceDef> = {
  LEAD: { label: "Lead", gapFree: false },
  OPP: { label: "Project (CRM)", gapFree: false },
  QUO: { label: "Quotation / proposal", gapFree: false },
  DEAL: { label: "Deal", gapFree: false },
  PRJ: { label: "Delivery project", gapFree: false },
  INV: { label: "Invoice", gapFree: true },
  CN: { label: "Credit note", gapFree: true },
  RCPT: { label: "Receipt", gapFree: false },
  EXP: { label: "Expense", gapFree: false },
  REN: { label: "Renewal", gapFree: false },
  AST: { label: "Asset", gapFree: false },
  EMP: { label: "Employee", gapFree: false },
  VEN: { label: "Vendor", gapFree: false },
  TKT: { label: "Support ticket", gapFree: false },
};

export const NUMBER_PADDING = 4;

const PREFIX_RE = /^[A-Z][A-Z0-9]{1,9}$/;

export function isValidPrefix(prefix: string): boolean {
  return PREFIX_RE.test(prefix);
}

export function formatNumber(prefix: string, year: number, value: number, version?: number): string {
  if (!isValidPrefix(prefix)) throw new Error(`Invalid prefix "${prefix}"`);
  if (!Number.isInteger(year) || year < 2000 || year > 9999) throw new Error(`Invalid year ${year}`);
  if (!Number.isInteger(value) || value < 1) throw new Error(`Invalid sequence value ${value}`);
  const base = `${prefix}-${year}-${String(value).padStart(NUMBER_PADDING, "0")}`;
  return version && version > 1 ? `${base}-v${version}` : base;
}

export interface ParsedNumber {
  prefix: string;
  year: number;
  value: number;
  version: number;
}

const NUMBER_RE = /^([A-Z][A-Z0-9]{1,9})-(\d{4})-(\d{4,})(?:-v(\d+))?$/;

export function parseNumber(input: string): ParsedNumber | null {
  const m = NUMBER_RE.exec(input.trim());
  if (!m) return null;
  return { prefix: m[1], year: Number(m[2]), value: Number(m[3]), version: m[4] ? Number(m[4]) : 1 };
}

/** Next proposal version of an existing number: QUO-2026-0001 → QUO-2026-0001-v2. */
export function nextVersion(number: string): string {
  const p = parseNumber(number);
  if (!p) throw new Error(`Not a document number: ${number}`);
  return formatNumber(p.prefix, p.year, p.value, p.version + 1);
}
