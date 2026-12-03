import { Text, View, renderToBuffer } from "@react-pdf/renderer";
import { BrandedDocument, ItemsTable, Party, ThankYou, Totals, longDate, s } from "@/pdf/brand";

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

const amount = (v: string) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (v: string) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });

/** Laid out like the approved bill: title, details, "Prepared For", purple-header table, totals, thank-you. */
function ProposalPdf({ d }: { d: ProposalPdfData }) {
  const money = (v: string) => `${d.currency} ${amount(v)}`;
  return (
    <BrandedDocument
      title="Proposal"
      number={`${d.number} v${d.revision}`}
      details={[
        { label: "Date", value: longDate(d.date) },
        { label: "Proposal No", value: `${d.number} (v${d.revision})` },
        { label: "Valid until", value: longDate(d.validUntil) },
      ]}
    >
      <Party
        label="Prepared For:"
        name={d.clientName}
        lines={[d.contactName ? `Attention: ${d.contactName}` : null, d.title]}
      />

      <ItemsTable
        columns={[
          { label: "Description", flex: 7 },
          { label: "Qty", flex: 1, align: "right" },
          { label: "Unit price", flex: 2.4, align: "right" },
          { label: `Amount (${d.currency})`, flex: 2.8, align: "right" },
        ]}
        rows={d.lines.map((l) => [
          `${l.description}${l.recurring ? " (recurring)" : ""}`,
          qty(l.quantity),
          amount(l.unitPrice),
          amount(l.lineTotal),
        ])}
      />

      <Totals
        rows={[
          { label: "Subtotal", value: money(d.subtotal) },
          ...(Number(d.discountAmount) > 0
            ? [{ label: `Discount (${d.discountPct}%)`, value: `− ${money(d.discountAmount)}` }]
            : []),
          ...(Number(d.taxTotal) > 0 ? [{ label: "Taxes", value: money(d.taxTotal) }] : []),
        ]}
        total={{ label: "Total", value: money(d.total) }}
      />

      {d.terms && (
        <View style={s.box} wrap={false}>
          <Text style={{ fontWeight: 600, marginBottom: 4 }}>Terms</Text>
          <Text>{d.terms}</Text>
        </View>
      )}
      {d.notes && <Text style={{ marginTop: 10 }}>{d.notes}</Text>}
      <Text style={[s.muted, { marginTop: 14 }]}>
        This proposal is valid until {longDate(d.validUntil)}. Prices exclude taxes unless shown above.
      </Text>
      <ThankYou>Thank you for the opportunity to work with you.</ThankYou>
    </BrandedDocument>
  );
}

export function renderProposalPdf(d: ProposalPdfData): Promise<Buffer> {
  return renderToBuffer(<ProposalPdf d={d} />);
}
