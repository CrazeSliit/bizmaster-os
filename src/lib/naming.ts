/**
 * Document naming convention (DOC-02): `YYYY-MM-DD_Client_DocType_v1.0`
 * (or a status token such as `_Signed`). All generated files follow it;
 * uploads are renamed to it; "final_final2" style names are rejected.
 */

export const STATUS_TOKENS = ["Signed", "Draft", "Approved", "Executed"] as const;

const NAME_RE =
  /^(\d{4}-\d{2}-\d{2})_([A-Za-z0-9]+)_([A-Za-z0-9]+)_(v\d+\.\d+|Signed|Draft|Approved|Executed)(\.[a-z0-9]{2,5})?$/;

/** "Client A (Pvt) Ltd" → "ClientA"; keeps it short and filesystem-safe. */
export function namePart(raw: string, max = 40): string {
  const words = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\((pvt|private)\)|\b(pvt|ltd|limited|plc|inc|llc)\b\.?/gi, " ")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const joined = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  return (joined || "Unknown").slice(0, max);
}

export function documentName(input: {
  date: string;
  party: string;
  docType: string;
  version?: string;
  status?: (typeof STATUS_TOKENS)[number];
  extension?: string;
}): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("date must be YYYY-MM-DD");
  if (!input.version && !input.status) throw new Error("a version or a status token is required");
  if (input.version && !/^\d+\.\d+$/.test(input.version)) throw new Error("version must look like 1.0");
  const token = input.version ? `v${input.version}` : input.status!;
  const ext = input.extension ? `.${input.extension.replace(/^\./, "").toLowerCase()}` : "";
  return `${input.date}_${namePart(input.party)}_${namePart(input.docType, 30)}_${token}${ext}`;
}

export interface NameCheck {
  compliant: boolean;
  problems: string[];
}

export function checkName(fileName: string): NameCheck {
  const problems: string[] = [];
  const base = fileName.trim();
  if (/final/i.test(base) && !/v\d+\.\d+/i.test(base))
    problems.push('Names with "final" need a version — use v1.0, v2.1 … (never "final_final2").');
  if (!NAME_RE.test(base)) problems.push("Use YYYY-MM-DD_Client_DocType_v1.0 (or _Signed / _Draft).");
  const m = NAME_RE.exec(base);
  if (m && Number.isNaN(Date.parse(`${m[1]}T00:00:00Z`))) problems.push("The date is not a real date.");
  return { compliant: problems.length === 0, problems };
}

/** Rename preview for an upload (DOC-S2): keeps the extension, fills the convention. */
export function suggestName(
  original: string,
  ctx: { date: string; party: string; docType: string; version?: string },
): string {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(original)?.[1];
  const versionInName = /v(\d+)[._](\d+)/i.exec(original);
  const signed = /signed/i.test(original);
  return documentName({
    date: ctx.date,
    party: ctx.party,
    docType: ctx.docType,
    version: ctx.version ?? (versionInName ? `${versionInName[1]}.${versionInName[2]}` : signed ? undefined : "1.0"),
    status: !ctx.version && !versionInName && signed ? "Signed" : undefined,
    extension: ext,
  });
}
