# Accounting export format (FIN-14)

BIZmaster OS keeps the management view; the statutory books stay in the accounting
system. Finance (or an Owner) downloads one CSV per month and record type from
**Finance → Month close → Export for the accountant**. Each export needs a fresh
2FA confirmation and is written to the audit log (SEC-S5). Payroll journals are
HR-sensitive: only the Owner sees their audit entries.

Files are UTF-8, comma-separated, CRLF line endings, one header row. Amounts are
plain decimals with two places (`125000.00`); dates are `YYYY-MM-DD`; FX rates are
LKR per one unit of the document currency. A month that is not closed yet is
exported as `YYYY-MM_BIZmaster_<kind>_provisional.csv`; after the close the
`_provisional` suffix is dropped.

Cells that start with `=`, `+`, `-` or `@` (and are not numbers) are prefixed with
`'` so spreadsheets do not run them as formulas.

## invoices — one row per invoice line

| Column                                                         | Meaning                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| invoice_number                                                 | `INV-YYYY-NNNN` (gap-free)                                          |
| issue_date, due_date                                           | Issue date (set on approval) and due date                           |
| customer                                                       | Company name                                                        |
| currency, fx_rate                                              | Invoice currency and its LKR rate on the issue date                 |
| line_description, quantity, unit_price, line_tax, line_amount  | The line (amount before tax, after nothing)                         |
| invoice_subtotal, invoice_discount, invoice_tax, invoice_total | Repeated on every line of the invoice                               |
| status                                                         | approved · sent · partly_paid · paid · overdue · void · written_off |

Credit notes (`CN-YYYY-NNNN`) reduce the invoice's balance; their PDFs are on the
invoice page. Revenue in the management P&L = subtotal − discount, excluding tax,
less credit notes.

## payments — one row per allocation (a payment with no allocation has one row)

| Column                                   | Meaning                                                      |
| ---------------------------------------- | ------------------------------------------------------------ |
| payment_number                           | `RCPT-YYYY-NNNN`                                             |
| received_on, customer, method, reference | method: bank · cheque · cash · card · online                 |
| currency, fx_rate, payment_amount        | As received                                                  |
| status                                   | recorded (cheque not yet realised) · realised · bounced      |
| invoice_number, allocated_amount         | Amount applied to that invoice, in the **invoice** currency  |
| fx_gain_loss_lkr                         | Realised FX gain (+) / loss (−) on that allocation (FIN-S12) |
| unallocated_credit                       | What remains as the customer's credit (FIN-S4)               |

## expenses and payroll — one row per expense

| Column                                | Meaning                                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| expense_number                        | `EXP-YYYY-NNNN`                                                                         |
| date, category, payee, description    |                                                                                         |
| currency, fx_rate, amount, amount_lkr | amount_lkr = amount × fx_rate                                                           |
| payment_method, status                | status: approved · paid                                                                 |
| type                                  | one_off · monthly_recurring · annual_recurring (expenses file) · payroll (payroll file) |
| receipt_attached                      | yes / no                                                                                |

## API adapters

`src/server/integrations/accounting/adapter.ts` defines `AccountingAdapter`
(`pushInvoice`, `pushPayment`, `pushExpense`). The CSV adapter implements it today;
an API adapter (e.g. Zoho Books) implements the same three calls once credentials
exist, and `pushPeriod()` drives either.
