/**
 * Accounting system boundary (FIN-14). The statutory books live in the
 * accounting system; BIZmaster OS hands it invoices, payments, expenses and
 * payroll journals through this interface. The CSV adapter (below) produces the
 * documented export format (docs/ACCOUNTING_EXPORT.md); an API adapter such as
 * Zoho Books implements the same three calls once its credentials exist.
 */
import { toCsv } from "@/lib/csv";

export interface ExportInvoice {
  number: string;
  issueDate: string;
  dueDate: string;
  customer: string;
  currency: string;
  fxRate: string;
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
  status: string;
  lines: { description: string; quantity: string; unitPrice: string; tax: string; amount: string }[];
}

export interface ExportPayment {
  number: string;
  receivedOn: string;
  customer: string;
  method: string;
  reference: string;
  currency: string;
  fxRate: string;
  amount: string;
  status: string;
  allocations: { invoice: string; amount: string; fxGainLoss: string }[];
  unallocated: string;
}

export interface ExportExpense {
  number: string;
  date: string;
  category: string;
  payee: string;
  description: string;
  currency: string;
  fxRate: string;
  amount: string;
  amountLkr: string;
  method: string;
  status: string;
  type: string;
  receipt: boolean;
}

export interface AccountingAdapter {
  readonly name: string;
  pushInvoice(inv: ExportInvoice): Promise<void>;
  pushPayment(p: ExportPayment): Promise<void>;
  pushExpense(e: ExportExpense): Promise<void>;
}

/** Collects pushes into the documented CSV files. */
export class CsvAccountingAdapter implements AccountingAdapter {
  readonly name = "csv";
  private invoices: ExportInvoice[] = [];
  private payments: ExportPayment[] = [];
  private expenses: ExportExpense[] = [];

  async pushInvoice(inv: ExportInvoice) {
    this.invoices.push(inv);
  }
  async pushPayment(p: ExportPayment) {
    this.payments.push(p);
  }
  async pushExpense(e: ExportExpense) {
    this.expenses.push(e);
  }

  invoicesCsv(): string {
    return toCsv(
      [
        "invoice_number",
        "issue_date",
        "due_date",
        "customer",
        "currency",
        "fx_rate",
        "line_description",
        "quantity",
        "unit_price",
        "line_tax",
        "line_amount",
        "invoice_subtotal",
        "invoice_discount",
        "invoice_tax",
        "invoice_total",
        "status",
      ],
      this.invoices.flatMap((i) =>
        i.lines.map((l) => [
          i.number,
          i.issueDate,
          i.dueDate,
          i.customer,
          i.currency,
          i.fxRate,
          l.description,
          l.quantity,
          l.unitPrice,
          l.tax,
          l.amount,
          i.subtotal,
          i.discount,
          i.tax,
          i.total,
          i.status,
        ]),
      ),
    );
  }

  paymentsCsv(): string {
    return toCsv(
      [
        "payment_number",
        "received_on",
        "customer",
        "method",
        "reference",
        "currency",
        "fx_rate",
        "payment_amount",
        "status",
        "invoice_number",
        "allocated_amount",
        "fx_gain_loss_lkr",
        "unallocated_credit",
      ],
      this.payments.flatMap((p) =>
        (p.allocations.length ? p.allocations : [{ invoice: "", amount: "0.00", fxGainLoss: "0.00" }]).map((a) => [
          p.number,
          p.receivedOn,
          p.customer,
          p.method,
          p.reference,
          p.currency,
          p.fxRate,
          p.amount,
          p.status,
          a.invoice,
          a.amount,
          a.fxGainLoss,
          p.unallocated,
        ]),
      ),
    );
  }

  expensesCsv(type?: "payroll"): string {
    const rows = this.expenses.filter((e) => (type === "payroll" ? e.type === "payroll" : e.type !== "payroll"));
    return toCsv(
      [
        "expense_number",
        "date",
        "category",
        "payee",
        "description",
        "currency",
        "fx_rate",
        "amount",
        "amount_lkr",
        "payment_method",
        "status",
        "type",
        "receipt_attached",
      ],
      rows.map((e) => [
        e.number,
        e.date,
        e.category,
        e.payee,
        e.description,
        e.currency,
        e.fxRate,
        e.amount,
        e.amountLkr,
        e.method,
        e.status,
        e.type,
        e.receipt ? "yes" : "no",
      ]),
    );
  }
}
