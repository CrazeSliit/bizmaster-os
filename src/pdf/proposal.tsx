import { Text, View, renderToBuffer } from "@react-pdf/renderer";
import { BrandedDocument, s } from "@/pdf/brand";

export interface ProposalPdfData {
  number: string;
  revision: string;
  date: string;
  validUntil: string;
  clientName: string;
  contactName?: string | null;
  title: string;
  currency: string;
  lines: { description: string; quantity: string; unitPrice: string; lineTotal: string; recurring: boolean }[];
  subtotal: string;
  discountPct: string;
  discountAmount: string;
  taxTotal: string;
  total: string;
  terms?: string | null;
  notes?: string | null;
}

const money = (currency: string, v: string) => `${currency} ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function ProposalPdf({ d }: { d: ProposalPdfData }) {
  return (
    <BrandedDocument title="Proposal" number={`${d.number} · v${d.revision}`} meta={[`Date ${d.date}`, `Valid until ${d.validUntil}`]}>
      <Text style={{ fontSize: 13, fontWeight: 600 }}>{d.title}</Text>
      <Text style={[s.muted, { marginTop: 4 }]}>
        Prepared for {d.clientName}
        {d.contactName ? ` · attention ${d.contactName}` : ""}
      </Text>

      <Text style={s.h2}>Scope and pricing</Text>
      <View style={s.row}>
        <Text style={[s.th, { flex: 5 }]}>Item</Text>
        <Text style={[s.th, { flex: 1, textAlign: "right" }]}>Qty</Text>
        <Text style={[s.th, { flex: 2, textAlign: "right" }]}>Unit price</Text>
        <Text style={[s.th, { flex: 2, textAlign: "right" }]}>Amount</Text>
      </View>
      {d.lines.map((l, i) => (
        <View key={i} style={s.row} wrap={false}>
          <Text style={[s.td, { flex: 5 }]}>
            {l.description}
            {l.recurring ? " (recurring)" : ""}
          </Text>
          <Text style={[s.td, { flex: 1, textAlign: "right" }]}>{l.quantity}</Text>
          <Text style={[s.td, { flex: 2, textAlign: "right" }]}>{money(d.currency, l.unitPrice)}</Text>
          <Text style={[s.td, { flex: 2, textAlign: "right" }]}>{money(d.currency, l.lineTotal)}</Text>
        </View>
      ))}
      <View style={s.totals}>
        <View style={s.totalRow}>
          <Text>Subtotal</Text>
          <Text>{money(d.currency, d.subtotal)}</Text>
        </View>
        {Number(d.discountAmount) > 0 && (
          <View style={s.totalRow}>
            <Text>Discount ({d.discountPct}%)</Text>
            <Text>− {money(d.currency, d.discountAmount)}</Text>
          </View>
        )}
        {Number(d.taxTotal) > 0 && (
          <View style={s.totalRow}>
            <Text>Taxes</Text>
            <Text>{money(d.currency, d.taxTotal)}</Text>
          </View>
        )}
        <View style={s.grand}>
          <Text>Total</Text>
          <Text>{money(d.currency, d.total)}</Text>
        </View>
      </View>
      {d.terms && (
        <View style={s.box} wrap={false}>
          <Text style={{ fontWeight: 600, marginBottom: 4 }}>Terms</Text>
          <Text>{d.terms}</Text>
        </View>
      )}
      {d.notes && <Text style={[s.muted, { marginTop: 10 }]}>{d.notes}</Text>}
      <Text style={[s.muted, { marginTop: 14 }]}>This proposal is valid until {d.validUntil}. Prices exclude taxes unless shown above.</Text>
    </BrandedDocument>
  );
}

export function renderProposalPdf(d: ProposalPdfData): Promise<Buffer> {
  return renderToBuffer(<ProposalPdf d={d} />);
}
