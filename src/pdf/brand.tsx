/**
 * PDF brand template (4.3): Inter, BIZ Purple header band, logo, footer
 * "BIZmaster Solutions | More Scale. Less Complexity.", page numbers,
 * document number, version and validity. Used by proposals, invoices,
 * payslips and review packs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Document, Font, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { ReactNode } from "react";

// PDF colours are print values, not UI tokens (the no-hex lint rule covers components only).
export const PDF = {
  purple: "#5d0e8b",
  ink: "#111111",
  muted: "#555555",
  line: "#e5e5e5",
  soft: "#f3e8ff",
};

let registered = false;
function registerFonts() {
  if (registered) return;
  const dir = join(process.cwd(), "node_modules", "@fontsource", "inter", "files");
  Font.register({
    family: "Inter",
    fonts: [
      { src: join(dir, "inter-latin-400-normal.woff"), fontWeight: 400 },
      { src: join(dir, "inter-latin-600-normal.woff"), fontWeight: 600 },
      { src: join(dir, "inter-latin-700-normal.woff"), fontWeight: 700 },
    ],
  });
  Font.registerHyphenationCallback((word) => [word]);
  registered = true;
}

let logo: Buffer | null = null;
function logoPng(): Buffer {
  logo ??= readFileSync(join(process.cwd(), "public", "brand", "logo-white.png"));
  return logo;
}

export const s = StyleSheet.create({
  page: { fontFamily: "Inter", fontSize: 9.5, color: PDF.ink, paddingBottom: 56 },
  band: { backgroundColor: PDF.purple, color: "#ffffff", paddingHorizontal: 36, paddingVertical: 22, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  bandTitle: { fontSize: 18, fontWeight: 700 },
  bandMeta: { fontSize: 9, textAlign: "right", lineHeight: 1.5 },
  body: { paddingHorizontal: 36, paddingTop: 22 },
  h2: { fontSize: 11, fontWeight: 600, marginBottom: 6, marginTop: 14 },
  muted: { color: PDF.muted },
  row: { flexDirection: "row" },
  th: { fontWeight: 600, borderBottomWidth: 1, borderBottomColor: PDF.line, paddingVertical: 5 },
  td: { borderBottomWidth: 1, borderBottomColor: PDF.line, paddingVertical: 5 },
  totals: { marginTop: 10, marginLeft: "auto", width: 220 },
  totalRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 3 },
  grand: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 6, marginTop: 4, borderTopWidth: 1.5, borderTopColor: PDF.purple, fontWeight: 700, fontSize: 11 },
  footer: { position: "absolute", bottom: 22, left: 36, right: 36, flexDirection: "row", justifyContent: "space-between", fontSize: 8, color: PDF.muted, borderTopWidth: 1, borderTopColor: PDF.line, paddingTop: 6 },
  box: { backgroundColor: PDF.soft, padding: 10, borderRadius: 4, marginTop: 12 },
});

export function BrandedDocument({
  title,
  number,
  meta,
  children,
}: {
  title: string;
  /** e.g. QUO-2026-0001 v1.1 */
  number: string;
  meta: string[];
  children: ReactNode;
}) {
  registerFonts();
  return (
    <Document title={`${title} ${number}`} author="BIZmaster Solutions" creator="BIZmaster OS" producer="BIZmaster OS">
      <Page size="A4" style={s.page}>
        <View style={s.band} fixed>
          <View>
            {/* eslint-disable-next-line jsx-a11y/alt-text -- @react-pdf Image has no alt */}
            <Image src={{ data: logoPng(), format: "png" }} style={{ width: 120, marginBottom: 8 }} />
            <Text style={s.bandTitle}>{title}</Text>
          </View>
          <View>
            <Text style={s.bandMeta}>{number}</Text>
            {meta.map((m) => (
              <Text key={m} style={s.bandMeta}>
                {m}
              </Text>
            ))}
          </View>
        </View>
        <View style={s.body}>{children}</View>
        <View style={s.footer} fixed>
          <Text>BIZmaster Solutions | More Scale. Less Complexity.</Text>
          <Text render={({ pageNumber, totalPages }) => `${number} · page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
