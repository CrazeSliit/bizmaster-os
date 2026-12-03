"use client";

import { useMemo, useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { LineEditor, type LineCatalogItem } from "@/components/shared/line-editor";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import type { ActionState } from "@/lib/action-state";
import {
  bankLineAction,
  createBankAccountAction,
  createExpenseAction,
  createInvoiceAction,
  createRecurringAction,
  creditNoteAction,
  expenseStepAction,
  exportAction,
  forecastEntryAction,
  importStatementAction,
  invoiceStepAction,
  monthCloseAction,
  paymentStepAction,
  recordPaymentAction,
  saveInvoiceAction,
  setBudgetAction,
  toggleRecurringAction,
  updateBankAccountAction,
} from "./actions";

type Option = { id: string; name: string };
type Variant = "primary" | "outline" | "ghost" | "destructive";

function Options({ items, empty }: { items: Option[]; empty?: string }) {
  return (
    <>
      {empty !== undefined && <option value="">{empty}</option>}
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </>
  );
}

const METHODS = [
  ["bank", "Bank transfer"],
  ["cheque", "Cheque"],
  ["cash", "Cash"],
  ["card", "Card"],
  ["online", "Online gateway"],
] as const;

// ─── Invoices ────────────────────────────────────────────────────────────────

export function InvoiceForm({
  mode,
  companies,
  catalog,
  taxRates,
  values,
}: {
  mode: "create" | "edit";
  companies: Option[];
  catalog: LineCatalogItem[];
  taxRates: Option[];
  values: {
    id?: string;
    version?: number;
    companyId: string;
    dueDate: string;
    currency: string;
    fxRate: string;
    discountPct: string;
    scheduleLabel: string;
    paymentInstructions: string;
    notes: string;
    lines: { description: string; quantity: string; unitPrice: string; taxRateId?: string }[];
  };
}) {
  const [currency, setCurrency] = useState(values.currency || "LKR");
  return (
    <ActionForm
      action={mode === "create" ? createInvoiceAction : saveInvoiceAction}
      aria-label={mode === "create" ? "New invoice" : "Edit invoice draft"}
    >
      {(state) => (
        <>
          {values.id && <input type="hidden" name="id" value={values.id} />}
          {values.version && <input type="hidden" name="version" value={values.version} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {mode === "create" ? (
              <Field label="Client" htmlFor="inv-company" error={fieldError(state, "companyId")}>
                <Select id="inv-company" name="companyId" defaultValue={values.companyId} required>
                  <Options items={companies} empty="Choose" />
                </Select>
              </Field>
            ) : (
              <input type="hidden" name="companyId" value={values.companyId} />
            )}
            <Field label="Due date" htmlFor="inv-due" error={fieldError(state, "dueDate")}>
              <Input id="inv-due" name="dueDate" type="date" defaultValue={values.dueDate} required />
            </Field>
            <Field label="Currency" htmlFor="inv-cur" error={fieldError(state, "currency")}>
              <Input
                id="inv-cur"
                name="currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                maxLength={3}
                className="uppercase"
              />
            </Field>
            {currency !== "LKR" && (
              <Field
                label={`1 ${currency || "…"} in LKR (issue date)`}
                htmlFor="inv-fx"
                error={fieldError(state, "fxRate")}
              >
                <Input id="inv-fx" name="fxRate" inputMode="decimal" defaultValue={values.fxRate} required />
              </Field>
            )}
            <Field label="Discount %" htmlFor="inv-disc">
              <Input id="inv-disc" name="discountPct" inputMode="decimal" defaultValue={values.discountPct || "0"} />
            </Field>
            <Field label="Reference" htmlFor="inv-ref" hint="e.g. 50% advance, Milestone 2">
              <Input id="inv-ref" name="scheduleLabel" defaultValue={values.scheduleLabel} maxLength={80} />
            </Field>
          </div>
          <LineEditor catalog={catalog} taxRates={taxRates} withTax initial={values.lines} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Field label="Payment instructions" htmlFor="inv-pay" hint="Printed on the invoice — default in Settings">
              <Textarea
                id="inv-pay"
                name="paymentInstructions"
                defaultValue={values.paymentInstructions}
                className="min-h-16"
              />
            </Field>
            <Field label="Notes" htmlFor="inv-notes">
              <Textarea id="inv-notes" name="notes" defaultValue={values.notes} className="min-h-16" />
            </Field>
          </div>
          <div>
            <SubmitButton>{mode === "create" ? "Create draft" : "Save draft"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** One button (optionally with a reason) for an invoice / payment / expense step. */
export function StepForm({
  kind,
  id,
  version,
  step,
  label,
  variant = "outline",
  reason,
  extra,
}: {
  kind: "invoice" | "payment" | "expense" | "bank";
  id: string;
  version?: number;
  step: string;
  label: string;
  variant?: Variant;
  reason?: string;
  extra?: React.ReactNode;
}) {
  const action =
    kind === "invoice"
      ? invoiceStepAction
      : kind === "payment"
        ? paymentStepAction
        : kind === "expense"
          ? expenseStepAction
          : bankLineAction;
  const fid = `${kind}-${step}-${id}`;
  return (
    <ActionForm action={action} aria-label={label}>
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          {version !== undefined && <input type="hidden" name="version" value={version} />}
          <input type="hidden" name="step" value={step} />
          {reason && (
            <Field label={reason} htmlFor={`${fid}-reason`} error={fieldError(state, "reason")}>
              <Input id={`${fid}-reason`} name="reason" required maxLength={300} />
            </Field>
          )}
          {extra}
          <div>
            <SubmitButton variant={variant} size="sm">
              {label}
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function CreditNoteForm({ id, max, currency }: { id: string; max: string; currency: string }) {
  return (
    <ActionForm action={creditNoteAction} aria-label="Issue a credit note">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label={`Amount (${currency}, up to ${max})`} htmlFor="cn-amount" error={fieldError(state, "amount")}>
              <Input id="cn-amount" name="amount" inputMode="decimal" required />
            </Field>
            <Field label="Reason" htmlFor="cn-reason" error={fieldError(state, "reason")} className="sm:col-span-2">
              <Input id="cn-reason" name="reason" required maxLength={300} />
            </Field>
          </div>
          <div>
            <SubmitButton variant="outline" size="sm">
              Issue credit note
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

// ─── Payments ────────────────────────────────────────────────────────────────

type OpenCompany = {
  id: string;
  name: string;
  invoices: { id: string; number: string; currency: string; balance: string; dueDate: string }[];
};

export function PaymentForm({
  companies,
  allCompanies,
  today,
  presetCompanyId,
}: {
  companies: OpenCompany[];
  allCompanies: Option[];
  today: string;
  presetCompanyId?: string;
}) {
  const [companyId, setCompanyId] = useState(presetCompanyId ?? "");
  const [currency, setCurrency] = useState("LKR");
  const [method, setMethod] = useState("bank");
  const open = useMemo(() => companies.find((c) => c.id === companyId)?.invoices ?? [], [companies, companyId]);
  return (
    <ActionForm action={recordPaymentAction} resetOnSuccess aria-label="Record a payment">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Client" htmlFor="pay-company" error={fieldError(state, "companyId")}>
              <Select
                id="pay-company"
                name="companyId"
                value={companyId}
                onChange={(e) => setCompanyId(e.target.value)}
                required
              >
                <option value="">Choose</option>
                {companies.length > 0 && (
                  <optgroup label="With open invoices">
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="All clients">
                  {allCompanies
                    .filter((c) => !companies.some((o) => o.id === c.id))
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </optgroup>
              </Select>
            </Field>
            <Field label="Amount received" htmlFor="pay-amount" error={fieldError(state, "amount")}>
              <Input id="pay-amount" name="amount" inputMode="decimal" required />
            </Field>
            <Field label="Currency" htmlFor="pay-cur">
              <Input
                id="pay-cur"
                name="currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                maxLength={3}
                className="uppercase"
              />
            </Field>
            {currency !== "LKR" && (
              <Field label={`1 ${currency} in LKR today`} htmlFor="pay-fx" error={fieldError(state, "fxRate")}>
                <Input id="pay-fx" name="fxRate" inputMode="decimal" required />
              </Field>
            )}
            <Field label="Method" htmlFor="pay-method">
              <Select id="pay-method" name="method" value={method} onChange={(e) => setMethod(e.target.value)}>
                {METHODS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={method === "cheque" ? "Cheque number" : "Bank reference"}
              htmlFor="pay-ref"
              error={fieldError(state, "reference")}
            >
              <Input id="pay-ref" name="reference" maxLength={120} required={method === "cheque"} />
            </Field>
            <Field label="Received on" htmlFor="pay-date" error={fieldError(state, "receivedOn")}>
              <Input id="pay-date" name="receivedOn" type="date" defaultValue={today} max={today} required />
            </Field>
          </div>
          {companyId && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">Allocate to invoices</legend>
              {open.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No open invoices — the whole amount becomes the client&apos;s credit.
                </p>
              ) : (
                open.map((i) => (
                  <div
                    key={i.id}
                    className="grid grid-cols-1 items-end gap-2 rounded-xl border border-border p-3 sm:grid-cols-[1fr_160px_160px]"
                  >
                    <input type="hidden" name="allocInvoiceId" value={i.id} />
                    <p className="text-sm">
                      <span className="font-medium">{i.number}</span>
                      <span className="block text-xs text-muted-foreground">
                        Balance {i.currency} {Number(i.balance).toLocaleString("en-US", { minimumFractionDigits: 2 })} ·
                        due {i.dueDate}
                      </span>
                    </p>
                    <Field label={`Apply (${currency})`} htmlFor={`alloc-${i.id}`}>
                      <Input id={`alloc-${i.id}`} name="allocAmount" inputMode="decimal" placeholder="0.00" />
                    </Field>
                    {i.currency !== currency && currency === "LKR" ? (
                      <Field label={`Bank rate LKR per ${i.currency}`} htmlFor={`rate-${i.id}`}>
                        <Input id={`rate-${i.id}`} name="allocRate" inputMode="decimal" />
                      </Field>
                    ) : (
                      <input type="hidden" name="allocRate" value="" />
                    )}
                  </div>
                ))
              )}
              <p className="text-xs text-muted-foreground">
                Anything not allocated stays as the client&apos;s credit (FIN-S4).
              </p>
            </fieldset>
          )}
          <Field label="Notes" htmlFor="pay-notes">
            <Input id="pay-notes" name="notes" maxLength={1000} />
          </Field>
          <div>
            <SubmitButton>Record payment</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function DateStepForm({
  kind,
  id,
  version,
  step,
  label,
  today,
  field = "date",
}: {
  kind: "payment" | "expense";
  id: string;
  version?: number;
  step: string;
  label: string;
  today: string;
  field?: string;
}) {
  return (
    <StepForm
      kind={kind}
      id={id}
      version={version}
      step={step}
      label={label}
      extra={
        <Field label="Date" htmlFor={`${step}-${id}-date`}>
          <Input id={`${step}-${id}-date`} name={field} type="date" defaultValue={today} max={today} required />
        </Field>
      }
    />
  );
}

export function ApplyCreditForm({
  id,
  invoices,
  currency,
}: {
  id: string;
  invoices: { id: string; number: string; currency: string; balance: string }[];
  currency: string;
}) {
  return (
    <ActionForm action={paymentStepAction} aria-label="Apply credit">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="step" value="credit" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Invoice" htmlFor={`credit-inv-${id}`}>
          <Select id={`credit-inv-${id}`} name="invoiceId" required defaultValue="">
            <Options
              items={invoices.map((i) => ({ id: i.id, name: `${i.number} (${i.currency} ${i.balance})` }))}
              empty="Choose"
            />
          </Select>
        </Field>
        <Field label={`Amount (${currency})`} htmlFor={`credit-amt-${id}`}>
          <Input id={`credit-amt-${id}`} name="amount" inputMode="decimal" required />
        </Field>
        <Field label="Bank rate (foreign invoice)" htmlFor={`credit-rate-${id}`}>
          <Input id={`credit-rate-${id}`} name="rate" inputMode="decimal" />
        </Field>
      </div>
      <div>
        <SubmitButton variant="outline" size="sm">
          Apply credit
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function RefundForm({ id, currency }: { id: string; currency: string }) {
  return (
    <ActionForm action={paymentStepAction} aria-label="Request a refund">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="step" value="refund" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label={`Refund (${currency})`} htmlFor={`refund-amt-${id}`} error={fieldError(state, "amount")}>
              <Input id={`refund-amt-${id}`} name="amount" inputMode="decimal" required />
            </Field>
            <Field
              label="Reason"
              htmlFor={`refund-reason-${id}`}
              error={fieldError(state, "reason")}
              className="sm:col-span-2"
            >
              <Input id={`refund-reason-${id}`} name="reason" required maxLength={300} />
            </Field>
          </div>
          <div>
            <SubmitButton variant="outline" size="sm">
              Ask the Owner to approve the refund
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

// ─── Bank ────────────────────────────────────────────────────────────────────

const DATE_FORMATS = [
  "DD/MM/YYYY",
  "YYYY-MM-DD",
  "MM/DD/YYYY",
  "DD-MM-YYYY",
  "DD.MM.YYYY",
  "DD-MMM-YYYY",
  "DD MMM YYYY",
];

function MappingFields({ prefix, values }: { prefix: string; values?: Record<string, string | number | undefined> }) {
  const v = values ?? {};
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Field label="Date column" htmlFor={`${prefix}-mdate`}>
        <Input id={`${prefix}-mdate`} name="mapDate" defaultValue={String(v.date ?? "Date")} />
      </Field>
      <Field label="Date format" htmlFor={`${prefix}-mfmt`}>
        <Select id={`${prefix}-mfmt`} name="dateFormat" defaultValue={String(v.dateFormat ?? "DD/MM/YYYY")}>
          {DATE_FORMATS.map((f) => (
            <option key={f}>{f}</option>
          ))}
        </Select>
      </Field>
      <Field label="Description column" htmlFor={`${prefix}-mdesc`}>
        <Input id={`${prefix}-mdesc`} name="mapDescription" defaultValue={String(v.description ?? "Description")} />
      </Field>
      <Field label="Reference column" htmlFor={`${prefix}-mref`}>
        <Input id={`${prefix}-mref`} name="mapReference" defaultValue={String(v.reference ?? "Reference")} />
      </Field>
      <Field
        label="Debit column (money out)"
        htmlFor={`${prefix}-mdebit`}
        hint="Or leave debit/credit empty and use one signed amount column"
      >
        <Input id={`${prefix}-mdebit`} name="mapDebit" defaultValue={String(v.debit ?? "Debit")} />
      </Field>
      <Field label="Credit column (money in)" htmlFor={`${prefix}-mcredit`}>
        <Input id={`${prefix}-mcredit`} name="mapCredit" defaultValue={String(v.credit ?? "Credit")} />
      </Field>
      <Field label="Signed amount column" htmlFor={`${prefix}-mamount`}>
        <Input id={`${prefix}-mamount`} name="mapAmount" defaultValue={String(v.amount ?? "")} />
      </Field>
      <Field label="Lines before the header" htmlFor={`${prefix}-mskip`}>
        <Input id={`${prefix}-mskip`} name="skipRows" inputMode="numeric" defaultValue={String(v.skipRows ?? 0)} />
      </Field>
    </div>
  );
}

export function BankAccountForm({ today }: { today: string }) {
  return (
    <ActionForm action={createBankAccountAction} resetOnSuccess aria-label="Add a bank account">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Name" htmlFor="ba-name" hint="e.g. Current account">
              <Input id="ba-name" name="name" required maxLength={80} />
            </Field>
            <Field label="Bank" htmlFor="ba-bank">
              <Input id="ba-bank" name="bankName" required maxLength={80} placeholder="Commercial Bank" />
            </Field>
            <Field label="Last 4 digits" htmlFor="ba-last4" error={fieldError(state, "accountLast4")}>
              <Input id="ba-last4" name="accountLast4" inputMode="numeric" maxLength={4} required />
            </Field>
            <Field label="Currency" htmlFor="ba-cur">
              <Input id="ba-cur" name="currency" defaultValue="LKR" maxLength={3} className="uppercase" />
            </Field>
            <Field label="Balance" htmlFor="ba-bal">
              <Input id="ba-bal" name="balance" inputMode="decimal" required />
            </Field>
            <Field label="Balance as of" htmlFor="ba-asof">
              <Input id="ba-asof" name="balanceAsOf" type="date" defaultValue={today} required />
            </Field>
          </div>
          <p className="text-sm font-medium">Statement CSV columns</p>
          <MappingFields prefix="ba" />
          <div>
            <SubmitButton variant="outline">Add bank account</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function BankBalanceForm({
  id,
  balance,
  asOf,
  mapping,
}: {
  id: string;
  balance: string;
  asOf: string;
  mapping: Record<string, string | number | undefined>;
}) {
  return (
    <ActionForm action={updateBankAccountAction} aria-label="Update balance and mapping">
      <input type="hidden" name="id" value={id} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Balance" htmlFor={`bal-${id}`}>
          <Input id={`bal-${id}`} name="balance" inputMode="decimal" defaultValue={balance} />
        </Field>
        <Field label="As of" htmlFor={`asof-${id}`}>
          <Input id={`asof-${id}`} name="balanceAsOf" type="date" defaultValue={asOf} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox name="saveMapping" /> Also update the column mapping
      </label>
      <MappingFields prefix={`m-${id}`} values={mapping} />
      <div>
        <SubmitButton variant="outline" size="sm">
          Save
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function StatementImportForm({ accounts }: { accounts: Option[] }) {
  return (
    <ActionForm action={importStatementAction} resetOnSuccess aria-label="Import a bank statement">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Account" htmlFor="st-acct">
              <Select id="st-acct" name="bankAccountId" required defaultValue={accounts[0]?.id}>
                <Options items={accounts} />
              </Select>
            </Field>
            <Field label="Statement (CSV, up to 2 MB)" htmlFor="st-file" error={fieldError(state, "statement")}>
              <Input id="st-file" name="statement" type="file" accept=".csv,text/csv" required />
            </Field>
          </div>
          <div>
            <SubmitButton>Import and match</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function BankMatchForm({ id, candidates }: { id: string; candidates: { value: string; label: string }[] }) {
  return (
    <ActionForm action={bankLineAction} aria-label="Match bank line">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="step" value="match" />
          <div className="flex flex-wrap items-end gap-2">
            <Field
              label="Match to"
              htmlFor={`match-${id}`}
              error={fieldError(state, "target")}
              className="min-w-56 flex-1"
            >
              <Select id={`match-${id}`} name="target" defaultValue="">
                <option value="">Choose a payment or paid expense</option>
                {candidates.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </Field>
            <SubmitButton variant="outline" size="sm">
              Match
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

// ─── Expenses ────────────────────────────────────────────────────────────────

export function ExpenseForm({
  categories,
  vendors,
  users,
  me,
  today,
}: {
  categories: Option[];
  vendors: { id: string; name: string; status: string }[];
  users: Option[];
  me: string;
  today: string;
}) {
  const [currency, setCurrency] = useState("LKR");
  return (
    <ActionForm action={createExpenseAction} resetOnSuccess aria-label="Record an expense">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Date" htmlFor="ex-date" error={fieldError(state, "date")}>
              <Input id="ex-date" name="date" type="date" defaultValue={today} max={today} required />
            </Field>
            <Field label="Category" htmlFor="ex-cat" error={fieldError(state, "categoryId")}>
              <Select id="ex-cat" name="categoryId" required defaultValue="">
                <Options items={categories} empty="Choose" />
              </Select>
            </Field>
            <Field
              label="Vendor"
              htmlFor="ex-vendor"
              hint="New vendors need the Owner's approval first"
              error={fieldError(state, "vendorId")}
            >
              <Select id="ex-vendor" name="vendorId" required defaultValue="">
                <Options
                  items={vendors.map((v) => ({
                    id: v.id,
                    name: v.status === "approved" ? v.name : `${v.name} (awaiting approval)`,
                  }))}
                  empty="Choose"
                />
              </Select>
            </Field>
            <Field label="Type" htmlFor="ex-type">
              <Select id="ex-type" name="type" defaultValue="one_off">
                <option value="one_off">One-off</option>
                <option value="monthly_recurring">Monthly recurring</option>
                <option value="annual_recurring">Annual recurring</option>
              </Select>
            </Field>
          </div>
          <Field label="Description" htmlFor="ex-desc" error={fieldError(state, "description")}>
            <Input id="ex-desc" name="description" required maxLength={300} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Amount" htmlFor="ex-amount" error={fieldError(state, "amount")}>
              <Input id="ex-amount" name="amount" inputMode="decimal" required />
            </Field>
            <Field label="Currency" htmlFor="ex-cur" error={fieldError(state, "currency")}>
              <Input
                id="ex-cur"
                name="currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                maxLength={3}
                className="uppercase"
              />
            </Field>
            {currency !== "LKR" && (
              <Field label={`1 ${currency} in LKR`} htmlFor="ex-fx" error={fieldError(state, "fxRate")}>
                <Input id="ex-fx" name="fxRate" inputMode="decimal" required />
              </Field>
            )}
            <Field label="Paid by" htmlFor="ex-method">
              <Select id="ex-method" name="paymentMethod" defaultValue="bank">
                {METHODS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Responsible person" htmlFor="ex-resp">
              <Select id="ex-resp" name="responsibleUserId" defaultValue={me}>
                <Options items={users} />
              </Select>
            </Field>
          </div>
          <Field
            label="Receipt or bill (PDF / photo)"
            htmlFor="ex-receipt"
            hint="No receipt yet? It's saved as “receipt pending” with a 3-working-day task — it blocks the month close"
          >
            <Input
              id="ex-receipt"
              name="receipt"
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp"
              capture="environment"
            />
          </Field>
          <div>
            <SubmitButton>Record expense</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function ReceiptForm({ id }: { id: string }) {
  return (
    <ActionForm action={expenseStepAction} aria-label="Attach receipt">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="step" value="receipt" />
          <div className="flex flex-wrap items-end gap-2">
            <Field
              label="Receipt"
              htmlFor={`rc-${id}`}
              error={fieldError(state, "receipt")}
              className="min-w-48 flex-1"
            >
              <Input
                id={`rc-${id}`}
                name="receipt"
                type="file"
                accept="application/pdf,image/png,image/jpeg,image/webp"
                capture="environment"
                required
              />
            </Field>
            <SubmitButton variant="outline" size="sm">
              Attach
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function BudgetForm({ categories, month }: { categories: Option[]; month: string }) {
  return (
    <ActionForm action={setBudgetAction} aria-label="Set a budget">
      <input type="hidden" name="month" value={month} />
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Category" htmlFor="bud-cat" className="min-w-48 flex-1">
          <Select id="bud-cat" name="categoryId" required defaultValue="">
            <Options items={categories} empty="Choose" />
          </Select>
        </Field>
        <Field label="Budget (LKR)" htmlFor="bud-amount">
          <Input id="bud-amount" name="amount" inputMode="decimal" required />
        </Field>
        <SubmitButton variant="outline" size="sm">
          Save budget
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function RecurringForm({
  categories,
  vendors,
  users,
  me,
  today,
}: {
  categories: Option[];
  vendors: Option[];
  users: Option[];
  me: string;
  today: string;
}) {
  return (
    <ActionForm action={createRecurringAction} resetOnSuccess aria-label="Add a recurring expense">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Name" htmlFor="re-name" hint="e.g. Office rent">
              <Input id="re-name" name="name" required maxLength={120} />
            </Field>
            <Field label="Vendor" htmlFor="re-vendor" error={fieldError(state, "vendorId")}>
              <Select id="re-vendor" name="vendorId" required defaultValue="">
                <Options items={vendors} empty="Choose" />
              </Select>
            </Field>
            <Field label="Category" htmlFor="re-cat">
              <Select id="re-cat" name="categoryId" required defaultValue="">
                <Options items={categories} empty="Choose" />
              </Select>
            </Field>
            <Field label="Amount" htmlFor="re-amount">
              <Input id="re-amount" name="amount" inputMode="decimal" required />
            </Field>
            <Field label="Repeats" htmlFor="re-cycle">
              <Select id="re-cycle" name="cycle" defaultValue="monthly">
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="annual">Annually</option>
              </Select>
            </Field>
            <Field label="Next due" htmlFor="re-due">
              <Input id="re-due" name="nextDueDate" type="date" defaultValue={today} required />
            </Field>
            <Field
              label="Raise it … days before"
              htmlFor="re-lead"
              hint="FIN-S9: rent due on the 5th is raised on the 1st"
            >
              <Input id="re-lead" name="leadDays" inputMode="numeric" defaultValue="4" />
            </Field>
            <Field label="Responsible" htmlFor="re-owner">
              <Select id="re-owner" name="ownerId" defaultValue={me}>
                <Options items={users} />
              </Select>
            </Field>
          </div>
          <div>
            <SubmitButton>Add recurring expense</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function ToggleRecurringForm({ id, active }: { id: string; active: boolean }) {
  return (
    <ActionForm action={toggleRecurringAction} aria-label={active ? "Pause" : "Resume"} showMessage={false}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={String(!active)} />
      <div>
        <SubmitButton variant="ghost" size="sm">
          {active ? "Pause" : "Resume"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

// ─── Cash flow and close ─────────────────────────────────────────────────────

export function ForecastEntryForm({ today }: { today: string }) {
  return (
    <ActionForm action={forecastEntryAction} resetOnSuccess aria-label="Add a forecast entry">
      {(state) => (
        <>
          <input type="hidden" name="step" value="add" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <Field label="Date" htmlFor="fc-date" error={fieldError(state, "date")}>
              <Input id="fc-date" name="date" type="date" defaultValue={today} required />
            </Field>
            <Field label="Direction" htmlFor="fc-dir">
              <Select id="fc-dir" name="direction" defaultValue="outflow">
                <option value="outflow">Money out</option>
                <option value="inflow">Money in</option>
              </Select>
            </Field>
            <Field label="What" htmlFor="fc-label" hint="Loan instalment, tax payment …">
              <Input id="fc-label" name="label" required maxLength={120} />
            </Field>
            <Field label="Amount (LKR)" htmlFor="fc-amount">
              <Input id="fc-amount" name="amount" inputMode="decimal" required />
            </Field>
          </div>
          <div>
            <SubmitButton variant="outline" size="sm">
              Add to forecast
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function RemoveEntryForm({ id }: { id: string }) {
  return (
    <ActionForm action={forecastEntryAction} aria-label="Remove entry" showMessage={false}>
      <input type="hidden" name="step" value="remove" />
      <input type="hidden" name="id" value={id} />
      <div>
        <SubmitButton variant="ghost" size="sm">
          Remove
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function MonthCloseStep({
  period,
  step,
  label,
  variant = "outline",
  needsReason,
}: {
  period: string;
  step: string;
  label: string;
  variant?: Variant;
  needsReason?: boolean;
}) {
  return (
    <ActionForm action={monthCloseAction} aria-label={label}>
      {(state) => (
        <>
          <input type="hidden" name="period" value={period} />
          <input type="hidden" name="step" value={step} />
          {needsReason && (
            <Field label="Why reopen it?" htmlFor={`mc-${step}-reason`} error={fieldError(state, "reason")}>
              <Textarea id={`mc-${step}-reason`} name="reason" required className="min-h-16" />
            </Field>
          )}
          <div>
            <SubmitButton variant={variant}>{label}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

function download(state: ActionState) {
  const d = state.data as { fileName?: string; csv?: string } | undefined;
  if (!d?.csv || !d.fileName) return;
  const url = URL.createObjectURL(new Blob([d.csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = d.fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export function ExportForm({ months }: { months: { key: string; label: string }[] }) {
  return (
    <ActionForm action={exportAction} onSuccess={download} aria-label="Export for the accountant">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Month" htmlFor="exp-period">
          <Select id="exp-period" name="period" defaultValue={months[0]?.key}>
            {months.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Records" htmlFor="exp-kind">
          <Select id="exp-kind" name="kind" defaultValue="invoices">
            <option value="invoices">Invoices (with lines)</option>
            <option value="payments">Payments and allocations</option>
            <option value="expenses">Expenses</option>
            <option value="payroll">Payroll journal</option>
          </Select>
        </Field>
      </div>
      <div>
        <SubmitButton variant="outline">Download CSV</SubmitButton>
      </div>
    </ActionForm>
  );
}
