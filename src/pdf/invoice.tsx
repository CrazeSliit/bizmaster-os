import { Text, View, renderToBuffer } from "@react-pdf/renderer";
import { BrandedDocument, ItemsTable, Party, ThankYou, Totals, longDate, s } from "@/pdf/brand";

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

const amount = (v: string) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (v: string) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });

function InvoicePdf({ d }: { d: InvoicePdfData }) {
  const money = (v: string) => `${d.currency} ${amount(v)}`;
  const credit = d.docTitle === "Credit note";
  return (
    <BrandedDocument
      title={d.docTitle}
      number={d.number}
      details={[
        { label: "Date", value: longDate(d.issueDate) },
        { label: credit ? "Credit note No" : "Invoice No", value: d.number },
        ...(d.dueDate ? [{ label: "Due date", value: longDate(d.dueDate) }] : []),
        ...(d.reference ? [{ label: "Reference", value: d.reference }] : []),
      ]}
    >
      <Party label="Bill To:" name={d.billTo} lines={d.billToLines} />

      <ItemsTable
        columns={[
          { label: "Description", flex: 7 },
          { label: "Qty", flex: 1, align: "right" },
          { label: "Unit price", flex: 2.2, align: "right" },
          { label: "Tax", flex: 1.8, align: "right" },
          { label: `Amount (${d.currency})`, flex: 2.6, align: "right" },
        ]}
        rows={d.lines.map((l) => [
          l.description,
          qty(l.quantity),
          amount(l.unitPrice),
          Number(l.tax) > 0 ? amount(l.tax) : "—",
          amount(l.lineTotal),
        ])}
      />

      <Totals
        rows={[
          { label: "Subtotal", value: money(d.subtotal) },
          ...(Number(d.discountAmount) > 0 ? [{ label: "Discount", value: `− ${money(d.discountAmount)}` }] : []),
          ...(Number(d.taxTotal) > 0 ? [{ label: "Taxes", value: money(d.taxTotal) }] : []),
        ]}
        total={{ label: credit ? "Credit" : "Total Due", value: money(d.total) }}
      />
      {d.fxNote && <Text style={[s.muted, { marginTop: 6, textAlign: "right" }]}>{d.fxNote}</Text>}

      {d.paymentInstructions && (
        <View style={s.box} wrap={false}>
          <Text style={{ fontWeight: 600, marginBottom: 4 }}>How to pay</Text>
          <Text>{d.paymentInstructions}</Text>
        </View>
      )}
      {d.notes && <Text style={{ marginTop: 10 }}>{d.notes}</Text>}
      <ThankYou>Thank you for your business.</ThankYou>
    </BrandedDocument>
  );
}

export function renderInvoicePdf(d: InvoicePdfData): Promise<Buffer> {
  return renderToBuffer(<InvoicePdf d={d} />);
}
