import { Text, View, renderToBuffer } from "@react-pdf/renderer";
import { BrandedDocument, PDF, s } from "@/pdf/brand";
import type { ReportTable } from "@/lib/command";

export interface CommandReportPdfData {
  title: string;
  period: string;
  tables: ReportTable[];
}

/** Wide tables (the funnel has 12 columns) need small type to fit an A4 page. */
const sizeFor = (columns: number) => (columns > 9 ? 5.6 : columns > 6 ? 6.6 : 8);

function Table({ t }: { t: ReportTable }) {
  const fontSize = sizeFor(t.columns.length);
  // The first column names the row, so it gets the most room; plain numbers need the least.
  const cell = (i: number) => ({
    flex: i === 0 ? 2.2 : t.columns[i].align === "right" ? 1 : 1.6,
    textAlign: t.columns[i].align ?? ("left" as const),
    fontSize,
    paddingVertical: 3.5,
    paddingHorizontal: 3,
  });
  return (
    <View style={{ marginTop: 14 }} minPresenceAhead={90}>
      <View wrap={false} minPresenceAhead={60}>
        <Text style={s.h2}>{t.title}</Text>
        {t.note && <Text style={[s.muted, { fontSize: 7.5, marginBottom: 4 }]}>{t.note}</Text>}
      </View>
      {t.rows.length === 0 ? (
        <Text style={s.muted}>Nothing to report in this period.</Text>
      ) : (
        <>
          <View style={s.thRow} fixed>
            {t.columns.map((c, i) => (
              <Text key={i} style={{ ...cell(i), color: PDF.white, fontWeight: 600 }}>
                {c.label}
              </Text>
            ))}
          </View>
          {t.rows.map((r, ri) => (
            <View key={ri} style={s.tdRow} wrap={false}>
              {t.columns.map((_, i) => (
                <Text key={i} style={cell(i)}>
                  {r[i] ?? ""}
                </Text>
              ))}
            </View>
          ))}
          {t.total && (
            <View style={[s.tdRow, { backgroundColor: PDF.soft }]} wrap={false}>
              {t.columns.map((_, i) => (
                <Text key={i} style={{ ...cell(i), fontWeight: 700 }}>
                  {t.total![i] ?? ""}
                </Text>
              ))}
            </View>
          )}
        </>
      )}
    </View>
  );
}

export function renderCommandReportPdf(d: CommandReportPdfData): Promise<Buffer> {
  return renderToBuffer(
    <BrandedDocument title={d.title} number={d.period} details={[{ label: "Period", value: d.period }]}>
      {d.tables.map((t, i) => (
        <Table key={`${t.key}-${i}`} t={t} />
      ))}
    </BrandedDocument>,
  );
}
