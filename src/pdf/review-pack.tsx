import { Text, View, renderToBuffer } from "@react-pdf/renderer";
import { BrandedDocument, s } from "@/pdf/brand";

export interface ReviewPackPdfData {
  title: string;
  period: string;
  status: string;
  sections: { title: string; rows: { label: string; value: string }[] }[];
}

function ReviewPackPdf({ d }: { d: ReviewPackPdfData }) {
  return (
    <BrandedDocument
      title={d.title}
      number={d.period}
      details={[
        { label: "Period", value: d.period },
        { label: "Status", value: d.status === "provisional" ? "PROVISIONAL — month not closed" : "Final" },
      ]}
    >
      {d.sections.map((sec) => (
        <View key={sec.title} wrap={false}>
          <Text style={s.h2}>{sec.title}</Text>
          {sec.rows.length === 0 ? (
            <Text style={s.muted}>Nothing to report.</Text>
          ) : (
            sec.rows.map((r, i) => (
              <View key={i} style={s.totalRow}>
                <Text style={{ flex: 3 }}>{r.label}</Text>
                <Text style={{ flex: 2, textAlign: "right" }}>{r.value}</Text>
              </View>
            ))
          )}
        </View>
      ))}
    </BrandedDocument>
  );
}

export function renderReviewPackPdf(d: ReviewPackPdfData): Promise<Buffer> {
  return renderToBuffer(<ReviewPackPdf d={d} />);
}
