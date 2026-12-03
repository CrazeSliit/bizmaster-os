/**
 * Document brand template (4.3) for every PDF the system produces — invoices, credit notes,
 * proposals, payslips and review packs:
 *
 *   • the BIZmaster letterhead (public/Picture2.png) across the top of every page
 *   • the "B" watermark (public/Picture1.png) behind the content of every page
 *   • a large purple title with a rule, then the document details (number, dates …)
 *   • the business-unit footer band and page numbers on every page
 *
 * Shared building blocks (party block, purple-header table, totals, thank-you line) keep the
 * documents consistent with the approved bill design.
 */
import { Document, Font, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { ReactNode } from "react";
import { DOCUMENT_FOOTER } from "@/config/brand";
import {
  INTER_400,
  INTER_400_ITALIC,
  INTER_600,
  INTER_700,
  LETTERHEAD_PNG,
  WATERMARK_PNG,
} from "@/pdf/assets.generated";

// PDF colours are print values, not UI tokens (the no-hex lint rule covers components only).
export const PDF = {
  purple: "#5d0e8b",
  ink: "#111111",
  muted: "#555555",
  line: "#d9d9d9",
  soft: "#f3e8ff",
  white: "#ffffff",
};

// A4 in points, and the artwork's aspect ratios (letterhead 794×128 px, watermark 464×548 px).
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const HEAD_H = (PAGE_W * 128) / 794;
const MARK_W = 330;
const MARK_H = (MARK_W * 548) / 464;
const SIDE = 56;

// Fonts and artwork are embedded in the bundle (scripts/pdf-assets.ts), never read by path at runtime:
// serverless hosts don't ship public/ with the function or run it from the app folder (E-58).
const woff = (base64: string) => `data:font/woff;base64,${base64}`;

let registered = false;
function registerFonts() {
  if (registered) return;
  Font.register({
    family: "Inter",
    fonts: [
      { src: woff(INTER_400), fontWeight: 400 },
      { src: woff(INTER_400_ITALIC), fontWeight: 400, fontStyle: "italic" },
      { src: woff(INTER_600), fontWeight: 600 },
      { src: woff(INTER_700), fontWeight: 700 },
    ],
  });
  Font.registerHyphenationCallback((word) => [word]);
  registered = true;
}

const ARTWORK = { letterhead: LETTERHEAD_PNG, watermark: WATERMARK_PNG };
const artwork = new Map<keyof typeof ARTWORK, Buffer>();
function png(name: keyof typeof ARTWORK): { data: Buffer; format: "png" } {
  let data = artwork.get(name);
  if (!data) {
    data = Buffer.from(ARTWORK[name], "base64");
    artwork.set(name, data);
  }
  return { data, format: "png" };
}

/** "2026-10-02" → "October 2, 2026" (as on the approved bill); anything else is shown as given. */
export function longDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export const s = StyleSheet.create({
  page: { fontFamily: "Inter", fontSize: 9.5, color: PDF.ink, paddingTop: HEAD_H + 34, paddingBottom: 72 },
  letterhead: { position: "absolute", top: 0, left: 0, width: PAGE_W, height: HEAD_H },
  watermark: {
    position: "absolute",
    top: (PAGE_H - MARK_H) / 2 + 20,
    left: (PAGE_W - MARK_W) / 2,
    width: MARK_W,
    height: MARK_H,
  },
  body: { paddingHorizontal: SIDE },
  title: { fontSize: 24, fontWeight: 700, color: PDF.purple, letterSpacing: 0.5 },
  titleRule: { borderBottomWidth: 1, borderBottomColor: PDF.purple, marginTop: 14, marginBottom: 14 },
  detail: { flexDirection: "row", marginBottom: 3 },
  detailLabel: { fontWeight: 700, marginRight: 4 },
  h2: { fontSize: 11, fontWeight: 600, marginBottom: 6, marginTop: 14 },
  muted: { color: PDF.muted },
  row: { flexDirection: "row" },
  partyLabel: { color: PDF.purple, fontWeight: 600, marginBottom: 3 },
  partyName: { fontWeight: 700 },
  // Borders sit on the rows, not the table, so a table that breaks across pages leaves no empty frame.
  table: { marginTop: 18 },
  thRow: { flexDirection: "row", backgroundColor: PDF.purple, borderWidth: 1, borderColor: PDF.purple },
  th: { color: PDF.white, fontWeight: 600, paddingVertical: 7, paddingHorizontal: 8 },
  tdRow: { flexDirection: "row", borderLeftWidth: 1, borderRightWidth: 1, borderBottomWidth: 1, borderColor: PDF.line },
  td: { paddingVertical: 7, paddingHorizontal: 8 },
  cellDivider: { borderRightWidth: 1, borderRightColor: PDF.line },
  totals: { marginTop: 18, marginLeft: "auto", width: 260 },
  totalRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 3 },
  totalLabel: { textAlign: "right", flex: 1, marginRight: 24 },
  totalRule: { borderTopWidth: 1, borderTopColor: PDF.ink, marginTop: 6, marginBottom: 6 },
  grand: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 2,
    color: PDF.purple,
    fontWeight: 700,
    fontSize: 11,
  },
  box: { backgroundColor: PDF.soft, padding: 10, borderRadius: 4, marginTop: 14 },
  thanks: { fontStyle: "italic", marginTop: 26 },
  pageNo: { position: "absolute", bottom: 38, right: SIDE, fontSize: 7.5, color: PDF.muted },
  footer: {
    position: "absolute",
    bottom: 14,
    left: 0,
    width: PAGE_W,
    borderTopWidth: 3,
    borderTopColor: PDF.purple,
    paddingTop: 6,
    paddingHorizontal: 12,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  footerItem: { fontSize: 7, fontWeight: 700, color: PDF.purple },
  footerSep: { fontSize: 7, fontWeight: 700, color: PDF.purple },
});

export function BrandedDocument({
  title,
  number,
  details,
  children,
}: {
  /** Shown large and in capitals, e.g. "Invoice" → INVOICE. */
  title: string;
  /** Document number for the file properties and page footer, e.g. "INV-2026-0001". */
  number: string;
  /** "Date: October 2, 2026"-style lines under the title. */
  details: { label: string; value: string }[];
  children: ReactNode;
}) {
  registerFonts();
  return (
    <Document title={`${title} ${number}`} author="BIZmaster Solutions" creator="BIZmaster OS" producer="BIZmaster OS">
      <Page size="A4" style={s.page}>
        {/* Painted first so the content sits on top of it. */}
        {/* eslint-disable-next-line jsx-a11y/alt-text -- @react-pdf Image has no alt */}
        <Image src={png("watermark")} style={s.watermark} fixed />
        {/* eslint-disable-next-line jsx-a11y/alt-text -- @react-pdf Image has no alt */}
        <Image src={png("letterhead")} style={s.letterhead} fixed />
        <View style={s.body}>
          <Text style={s.title}>{title.toUpperCase()}</Text>
          <View style={s.titleRule} />
          {details.map((d) => (
            <View key={d.label} style={s.detail}>
              <Text style={s.detailLabel}>{d.label}:</Text>
              <Text>{d.value}</Text>
            </View>
          ))}
          <View style={{ marginTop: 10 }}>{children}</View>
        </View>
        <Text
          style={s.pageNo}
          fixed
          render={({ pageNumber, totalPages }) => `${number} · Page ${pageNumber} of ${totalPages}`}
        />
        <View style={s.footer} fixed>
          {DOCUMENT_FOOTER.flatMap((unit, i) => [
            ...(i > 0
              ? [
                  <Text key={`sep-${unit}`} style={s.footerSep}>
                    |
                  </Text>,
                ]
              : []),
            <Text key={unit} style={s.footerItem}>
              {unit}
            </Text>,
          ])}
        </View>
      </Page>
    </Document>
  );
}

/** "Bill To:" / "Prepared For:" block — purple label, bold name, plain lines. */
export function Party({
  label,
  name,
  lines = [],
}: {
  label: string;
  name: string;
  lines?: (string | null | undefined)[];
}) {
  return (
    <View style={{ marginTop: 6 }} wrap={false}>
      <Text style={s.partyLabel}>{label}</Text>
      <Text style={s.partyName}>{name}</Text>
      {lines
        .filter((l): l is string => !!l)
        .map((l) => (
          <Text key={l}>{l}</Text>
        ))}
    </View>
  );
}

export interface Column {
  label: string;
  flex: number;
  align?: "left" | "right";
}

/** Line items with the purple header row and light cell borders. */
export function ItemsTable({ columns, rows }: { columns: Column[]; rows: string[][] }) {
  const cell = (c: Column, i: number) => [
    { flex: c.flex, textAlign: c.align ?? "left" } as const,
    i < columns.length - 1 ? s.cellDivider : {},
  ];
  return (
    <View style={s.table}>
      <View style={s.thRow} fixed>
        {columns.map((c, i) => (
          <Text key={c.label} style={[s.th, ...cell(c, i)]}>
            {c.label}
          </Text>
        ))}
      </View>
      {rows.map((r, ri) => (
        <View key={ri} style={s.tdRow} wrap={false}>
          {columns.map((c, i) => (
            <Text key={c.label} style={[s.td, ...cell(c, i)]}>
              {r[i] ?? ""}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

/** Right-aligned amounts, a rule, then the purple bold total (e.g. "Remaining Balance"). */
export function Totals({
  rows,
  total,
}: {
  rows: { label: string; value: string }[];
  total: { label: string; value: string };
}) {
  return (
    <View style={s.totals} wrap={false}>
      {rows.map((r) => (
        <View key={r.label} style={s.totalRow}>
          <Text style={s.totalLabel}>{r.label}</Text>
          <Text>{r.value}</Text>
        </View>
      ))}
      <View style={s.totalRule} />
      <View style={s.grand}>
        <Text style={s.totalLabel}>{total.label}</Text>
        <Text>{total.value}</Text>
      </View>
    </View>
  );
}

export function ThankYou({ children }: { children: ReactNode }) {
  return <Text style={s.thanks}>{children}</Text>;
}
