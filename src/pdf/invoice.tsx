import { Text, View, renderToBuffer } from "@react-pdf/renderer";
import { BrandedDocument, s } from "@/pdf/brand";

export interface InvoicePdfData {
  /** "Invoice" or "Credit note". */
  docTitle: string;
  number: string;
  issueDate: string;
  dueDate?: string;
  billTo: string;
  billToLines: string[];
  reference?: string | null;
  currency: string;
  /** Shown for foreign-currency invoices: the rate used on the issue date. */
  fxNote?: string | null;
  lines: { description: string; quantity: string; unitPrice: string; tax: string; lineTotal: string }[];
  subtotal: string;
  discountAmount: string;
  taxTotal: string;
  total: string;
  paymentInstructions?: string | null;
  notes?: string | null;
}

const money = (currency: string, v: string) => `${currency} ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function InvoicePdf({ d }: { d: InvoicePdfData }) {
  return (
    <BrandedDocument title={d.docTitle} number={d.number} meta={[`Issued ${d.issueDate}`, ...(d.dueDate ? [`Due ${d.dueDate}`] : [])]}>
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <Text style={[s.muted, { fontSize: 8 }]}>BILL TO</Text>
          <Text style={{ fontSize: 11, fontWeight: 600, marginTop: 2 }}>{d.billTo}</Text>
          {d.billToLines.map((l) => (
            <Text key={l} style={s.muted}>
              {l}
            </Text>
          ))}
        </View>
        {d.reference && (
          <View style={{ width: 200 }}>
            <Text style={[s.muted, { fontSize: 8 }]}>REFERENCE</Text>
            <Text style={{ marginTop: 2 }}>{d.reference}</Text>
          </View>
        )}
      </View>

      <View style={[s.row, { marginTop: 18 }]}>
        <Text style={[s.th, { flex: 5 }]}>Description</Text>
        <Text style={[s.th, { flex: 1, textAlign: "right" }]}>Qty</Text>
        <Text style={[s.th, { flex: 2, textAlign: "right" }]}>Unit price</Text>
        <Text style={[s.th, { flex: 2, textAlign: "right" }]}>Tax</Text>
        <Text style={[s.th, { flex: 2, textAlign: "right" }]}>Amount</Text>
      </View>
      {d.lines.map((l, i) => (
        <View key={i} style={s.row} wrap={false}>
          <Text style={[s.td, { flex: 5 }]}>{l.description}</Text>
          <Text style={[s.td, { flex: 1, textAlign: "right" }]}>{l.quantity}</Text>
          <Text style={[s.td, { flex: 2, textAlign: "right" }]}>{money(d.currency, l.unitPrice)}</Text>
          <Text style={[s.td, { flex: 2, textAlign: "right" }]}>{Number(l.tax) > 0 ? money(d.currency, l.tax) : "—"}</Text>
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
            <Text>Discount</Text>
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
          <Text>{d.docTitle === "Credit note" ? "Credit" : "Total due"}</Text>
          <Text>{money(d.currency, d.total)}</Text>
        </View>
      </View>
      {d.fxNote && <Text style={[s.muted, { marginTop: 6, textAlign: "right" }]}>{d.fxNote}</Text>}
      {d.paymentInstructions && (
        <View style={s.box} wrap={false}>
          <Text style={{ fontWeight: 600, marginBottom: 4 }}>How to pay</Text>
          <Text>{d.paymentInstructions}</Text>
        </View>
      )}
      {d.notes && <Text style={[s.muted, { marginTop: 10 }]}>{d.notes}</Text>}
    </BrandedDocument>
  );
}

export function renderInvoicePdf(d: InvoicePdfData): Promise<Buffer> {
  return renderToBuffer(<InvoicePdf d={d} />);
}
