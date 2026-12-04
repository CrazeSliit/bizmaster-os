"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { LineEditor, type LineCatalogItem } from "@/components/shared/line-editor";
import { Button } from "@/components/ui/button";
import { Checkbox, CheckboxGroup, Field, Input, Select, Textarea } from "@/components/ui/form";
import { Callout } from "@/components/ui/status";
import type { ActionState } from "@/lib/action-state";
import {
  createCompanyAction,
  createContactAction,
  createDealInvoicesAction,
  createLeadAction,
  createProposalAction,
  issueInvoiceAction,
  logActivityAction,
  planInvoiceIssueAction,
  markLostAction,
  markWonAction,
  mergeCompanyAction,
  proposalStepAction,
  reopenAction,
  saveProposalAction,
  updateCompanyAction,
  updateContactAction,
  updateOpportunityAction,
  uploadPaymentSlipAction,
} from "./actions";

type Option = { id: string; name: string };
type DuplicateHit = { kind: string; companyId: string; companyName: string; contactId?: string; contactName?: string };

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

// ─── Leads (CRM-01, CRM-10, CRM-S10) ─────────────────────────────────────────

/** `selfId`: a salesperson's own leads (E-73), so the owner starts as them and nothing is auto-assigned. */
export function LeadForm({
  users,
  sources,
  units,
  selfId,
}: {
  users: Option[];
  sources: { key: string; label: string }[];
  units: Option[];
  selfId?: string;
}) {
  const [link, setLink] = useState<{ companyId?: string; contactId?: string; label: string } | null>(null);
  return (
    <ActionForm action={createLeadAction} aria-label="New lead">
      {(state) => {
        const dups = (state?.data as { duplicates?: DuplicateHit[] } | undefined)?.duplicates;
        return (
          <>
            {link && (
              <input
                type="hidden"
                name={link.contactId ? "linkContactId" : "linkCompanyId"}
                value={link.contactId ?? link.companyId}
              />
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Company" htmlFor="lead-company" error={fieldError(state, "companyName")}>
                <Input id="lead-company" name="companyName" required maxLength={200} />
              </Field>
              <Field label="Contact person" htmlFor="lead-contact" error={fieldError(state, "contactName")}>
                <Input id="lead-contact" name="contactName" required maxLength={160} />
              </Field>
              <Field label="Position" htmlFor="lead-position" error={fieldError(state, "position")}>
                <Input id="lead-position" name="position" required maxLength={120} />
              </Field>
              <Field
                label="Phone"
                htmlFor="lead-phone"
                hint="+94 7X XXX XXXX — phone or email required"
                error={fieldError(state, "phone")}
              >
                <Input id="lead-phone" name="phone" type="tel" maxLength={40} />
              </Field>
              <Field label="Email" htmlFor="lead-email" error={fieldError(state, "email")}>
                <Input id="lead-email" name="email" type="email" maxLength={200} />
              </Field>
              <Field label="Industry" htmlFor="lead-industry" error={fieldError(state, "industry")}>
                <Input id="lead-industry" name="industry" required maxLength={120} />
              </Field>
              <Field label="Owner" htmlFor="lead-owner" hint={selfId ? undefined : "Empty = auto-assign (round-robin)"}>
                <Select id="lead-owner" name="ownerId" defaultValue={selfId ?? ""}>
                  <Options items={users} empty={selfId ? undefined : "Auto-assign"} />
                </Select>
              </Field>
            </div>
            <CheckboxGroup
              id="lead-source"
              legend="Source"
              name="sourceKey"
              options={sources.map((s) => ({ value: s.key, label: s.label }))}
              hint="Tick every source that applies. The first one ticked (top of the list) is the main source — it decides auto-assignment and the reports."
              error={fieldError(state, "sourceKey")}
            />
            <Field
              label="Referred by"
              htmlFor="lead-referred"
              hint="For a referral: the client, partner or colleague"
              error={fieldError(state, "referredBy")}
            >
              <Input id="lead-referred" name="referredBy" maxLength={200} />
            </Field>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox name="directContact" className="mt-0.5" />
              <span>
                <span className="font-medium">Direct contact — I&apos;m already speaking with them</span>
                <span className="block text-xs text-muted-foreground">
                  A walk-in, their call to us or a meeting. First contact is recorded now, so no activity has to be logged
                  before you qualify the lead.
                </span>
              </span>
            </label>
            <CheckboxGroup
              id="lead-unit"
              legend="Business unit"
              name="businessUnitId"
              options={units.map((u) => ({ value: u.id, label: u.name }))}
              hint="Optional — tick one or more. The first one ticked gets the revenue in reports; the others show on the deal and in unit filters."
              error={fieldError(state, "businessUnitId")}
            />
            <Field label="What do they need?" htmlFor="lead-req">
              <Textarea id="lead-req" name="requirement" maxLength={5000} />
            </Field>
            {dups && dups.length > 0 && !link && (
              <Callout tone="warning" role="alert" title="This looks like an existing record (CRM-11)">
                <ul className="mt-2 flex flex-col gap-2">
                  {dups.map((d, i) => (
                    <li key={i} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {d.contactName ? `${d.contactName} at ` : ""}
                        <strong>{d.companyName}</strong> ({d.kind.replace("_", " ")})
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        type="button"
                        onClick={() =>
                          setLink({
                            companyId: d.companyId,
                            contactId: d.contactId,
                            label: d.contactName ? `${d.contactName} · ${d.companyName}` : d.companyName,
                          })
                        }
                      >
                        Link to it
                      </Button>
                    </li>
                  ))}
                </ul>
              </Callout>
            )}
            {link && (
              <Callout tone="info">
                The lead will be linked to <strong>{link.label}</strong> — no duplicate is created.{" "}
                <button type="button" className="underline" onClick={() => setLink(null)}>
                  Undo
                </button>
              </Callout>
            )}
            <div>
              <SubmitButton pendingLabel="Saving…">{link ? "Add lead (linked)" : "Add lead"}</SubmitButton>
            </div>
          </>
        );
      }}
    </ActionForm>
  );
}

// ─── Activities (CRM-03) ─────────────────────────────────────────────────────

export function ActivityForm({
  companies,
  companyId,
  opportunityId,
  contacts,
}: {
  companies?: Option[];
  companyId?: string;
  opportunityId?: string;
  contacts?: Option[];
}) {
  return (
    <ActionForm action={logActivityAction} resetOnSuccess aria-label="Log an activity">
      {(state) => (
        <>
          {companyId && <input type="hidden" name="companyId" value={companyId} />}
          {opportunityId && <input type="hidden" name="opportunityId" value={opportunityId} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {!companyId && companies && (
              <Field label="Company" htmlFor="act-company">
                <Select id="act-company" name="companyId" required defaultValue="">
                  <Options items={companies} empty="Choose" />
                </Select>
              </Field>
            )}
            <Field label="Type" htmlFor="act-type">
              <Select id="act-type" name="type" defaultValue="call">
                <option value="call">Call</option>
                <option value="meeting">Meeting</option>
                <option value="visit">Visit</option>
                <option value="email">Email</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="note">Note</option>
              </Select>
            </Field>
            <Field label="When" htmlFor="act-when" error={fieldError(state, "occurredAt")}>
              <Input id="act-when" name="occurredAt" type="datetime-local" required />
            </Field>
            {contacts && contacts.length > 0 && (
              <Field label="With" htmlFor="act-contact">
                <Select id="act-contact" name="contactId" defaultValue="">
                  <Options items={contacts} empty="—" />
                </Select>
              </Field>
            )}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Subject" htmlFor="act-subject">
              <Input id="act-subject" name="subject" required maxLength={200} />
            </Field>
            <Field label="Outcome" htmlFor="act-outcome" hint='"no answer" / "no reply" do not count as contacted'>
              <Input id="act-outcome" name="outcome" maxLength={500} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="twoWay" /> We actually spoke / they replied (two-way conversation)
          </label>
          <Field label="Notes" htmlFor="act-notes">
            <Textarea id="act-notes" name="notes" className="min-h-16" />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Next action" htmlFor="act-next" error={fieldError(state, "nextAction")}>
              <Input id="act-next" name="nextAction" maxLength={200} required={!!opportunityId} />
            </Field>
            <Field label="Next follow-up" htmlFor="act-follow" error={fieldError(state, "nextFollowUpAt")}>
              <Input id="act-follow" name="nextFollowUpAt" type="datetime-local" required={!!opportunityId} />
            </Field>
          </div>
          <div>
            <SubmitButton>Log activity</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

// ─── Opportunity detail ─────────────────────────────────────────────────────

export function QualificationForm({
  id,
  version,
  values,
}: {
  id: string;
  version: number;
  values: {
    needKnown: boolean;
    needText: string;
    budgetKnown: boolean;
    budgetText: string;
    decisionMakerKnown: boolean;
    decisionMakerText: string;
    timelineKnown: boolean;
    timelineText: string;
  };
}) {
  const rows = [
    ["need", "Need"],
    ["budget", "Budget"],
    ["decisionMaker", "Decision-maker"],
    ["timeline", "Timeline"],
  ] as const;
  return (
    <ActionForm action={updateOpportunityAction} aria-label="Qualification">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="qualification" value="1" />
      {rows.map(([k, label]) => (
        <div key={k} className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[180px_1fr]">
          <label className="flex items-center gap-2 text-sm font-medium">
            <Checkbox name={`${k}Known`} defaultChecked={values[`${k}Known`]} /> {label} known
          </label>
          <Input name={`${k}Text`} defaultValue={values[`${k}Text`]} aria-label={`${label} details`} maxLength={1000} />
        </div>
      ))}
      <div>
        <SubmitButton variant="outline" size="sm">
          Save qualification
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function OpportunityFieldsForm({
  id,
  version,
  values,
  users,
  units,
  contacts,
}: {
  id: string;
  version: number;
  values: {
    title: string;
    requirement: string;
    potentialValue: string;
    currency: string;
    fxRate: string;
    expectedCloseDate: string;
    ownerId: string;
    nextAction: string;
    nextActionDueAt: string;
    type: string;
    businessUnitId: string;
    extraUnitIds: string[];
    primaryContactId: string;
  };
  users: Option[];
  units: Option[];
  contacts: Option[];
}) {
  return (
    <ActionForm action={updateOpportunityAction} aria-label="Project details">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={version} />
          <Field label="Title" htmlFor="o-title">
            <Input id="o-title" name="title" defaultValue={values.title} required maxLength={200} />
          </Field>
          <Field label="Requirement" htmlFor="o-req" hint="What the client needs, in their words (optional)">
            <Textarea id="o-req" name="requirement" defaultValue={values.requirement} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Potential value" htmlFor="o-value">
              <Input id="o-value" name="potentialValue" inputMode="decimal" defaultValue={values.potentialValue} />
            </Field>
            <Field label="Currency" htmlFor="o-cur">
              <Input id="o-cur" name="currency" defaultValue={values.currency} maxLength={3} className="uppercase" />
            </Field>
            <Field
              label="Rate to LKR"
              htmlFor="o-fx"
              hint="Today's rate for USD etc."
              error={fieldError(state, "fxRate")}
            >
              <Input id="o-fx" name="fxRate" inputMode="decimal" defaultValue={values.fxRate} />
            </Field>
            <Field label="Expected close" htmlFor="o-close">
              <Input id="o-close" name="expectedCloseDate" type="date" defaultValue={values.expectedCloseDate} />
            </Field>
            <Field label="Owner" htmlFor="o-owner">
              <Select id="o-owner" name="ownerId" defaultValue={values.ownerId}>
                <Options items={users} />
              </Select>
            </Field>
            <Field label="Type" htmlFor="o-type">
              <Select id="o-type" name="type" defaultValue={values.type}>
                <option value="new_business">New business</option>
                <option value="upsell">Upsell</option>
                <option value="renewal">Renewal</option>
              </Select>
            </Field>
            <input type="hidden" name="businessUnits" value="1" />
            <CheckboxGroup
              id="o-unit"
              legend="Business units"
              name="businessUnitId"
              className="sm:col-span-2 lg:col-span-4"
              options={units.map((u) => ({ value: u.id, label: u.name }))}
              defaultValue={[values.businessUnitId, ...values.extraUnitIds].filter(Boolean)}
              hint="The first one ticked (top of the list) gets the revenue in reports."
            />
            <Field label="Main contact" htmlFor="o-contact">
              <Select id="o-contact" name="primaryContactId" defaultValue={values.primaryContactId}>
                <Options items={contacts} empty="—" />
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Next action" htmlFor="o-next">
              <Input id="o-next" name="nextAction" defaultValue={values.nextAction} required maxLength={200} />
            </Field>
            <Field label="Due" htmlFor="o-due">
              <Input
                id="o-due"
                name="nextActionDueAt"
                type="datetime-local"
                defaultValue={values.nextActionDueAt}
                required
              />
            </Field>
          </div>
          <div>
            <SubmitButton>Save</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

type CatalogItem = LineCatalogItem;

/** CRM-S3: where on the opportunity page each missing item of a stage move is filled in. */
const MISSING_WHERE: Record<string, { section: string; field?: string; where: string }> = {
  twoWay: { section: "log-activity", field: "twoWay", where: "Log an activity and tick the two-way box" },
  need: { section: "qualification", field: "needText", where: "Qualification → Need" },
  budget: { section: "qualification", field: "budgetText", where: "Qualification → Budget" },
  decisionMaker: { section: "qualification", field: "decisionMakerText", where: "Qualification → Decision-maker" },
  timeline: { section: "qualification", field: "timelineText", where: "Qualification → Timeline" },
  requirement: { section: "edit-details", field: "requirement", where: "Edit details → Requirement" },
  potentialValue: { section: "edit-details", field: "potentialValue", where: "Edit details → Potential value" },
  expectedCloseDate: { section: "edit-details", field: "expectedCloseDate", where: "Edit details → Expected close" },
  proposal: { section: "build-proposal", where: "Build a proposal, then send it" },
};

/** Open the section, scroll to it and put the cursor in the field. */
function goTo(section: string, field?: string) {
  const el = document.getElementById(section);
  if (!el) return;
  if (el instanceof HTMLDetailsElement) el.open = true;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  const input = field ? el.querySelector<HTMLElement>(`[name="${field}"]`) : null;
  input?.focus({ preventScroll: true });
}

/** What is missing, where it is filled in, and a button that takes you there. Items without a place are listed plainly. */
export function MissingChecklist({ items }: { items: { key: string; message: string }[] }) {
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {items.map(({ key, message }) => {
        const where = MISSING_WHERE[key];
        return (
          <li key={key} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <span>
              <span className="font-medium">{message}</span>
              {where && <span className="block text-xs text-muted-foreground">{where.where}</span>}
            </span>
            {where && (
              <Button type="button" size="sm" variant="outline" onClick={() => goTo(where.section, where.field)}>
                Fill it in
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A blocked move: the checklist of everything that is missing. */
function MissingList({ state }: { state: ActionState }) {
  const items = Object.entries(state.fieldErrors ?? {}).map(([key, message]) => ({ key, message }));
  return (
    <Callout
      tone="danger"
      role="alert"
      title={`Not ready yet — ${items.length === 1 ? "this is" : `these ${items.length} are`} still missing:`}
    >
      <MissingChecklist items={items} />
    </Callout>
  );
}

/**
 * E-83: `lines` and `value` come from the proposal the client said yes to (`source`), so only differences are typed.
 * E-84: the win supplies the potential value and close date itself; the written requirement is optional.
 */
export function WonForm({
  id,
  version,
  catalog,
  value,
  currency,
  lines,
  source,
}: {
  id: string;
  version: number;
  catalog: CatalogItem[];
  value: string;
  currency: string;
  lines: { description: string; quantity: string; unitPrice: string; catalogItemId?: string }[];
  source: string | null;
}) {
  return (
    <ActionForm action={markWonAction} aria-label="Mark won" showMessage={false}>
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={version} />
          {source && (
            <p className="text-sm text-muted-foreground">
              Filled in from proposal {source}: its products and its value before tax. Change anything the client agreed
              differently.
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Final value (before tax)" htmlFor="won-value" error={fieldError(state, "finalValue")}>
              <Input id="won-value" name="finalValue" inputMode="decimal" defaultValue={value} required />
            </Field>
            <Field label="Currency" htmlFor="won-cur">
              <Input id="won-cur" name="currency" defaultValue={currency} maxLength={3} className="uppercase" />
            </Field>
            <Field label="Payment terms" htmlFor="won-terms" error={fieldError(state, "paymentTerms")}>
              <Select id="won-terms" name="paymentTerms" defaultValue="50_50">
                <option value="100_advance">100% advance</option>
                <option value="50_50">50% advance, 50% on go-live</option>
                <option value="30_40_30">30% / 40% / 30%</option>
                <option value="net_30">Net 30 days</option>
              </Select>
            </Field>
          </div>
          <LineEditor catalog={catalog} initial={lines} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Signed contract (PDF, optional)" htmlFor="won-contract" error={fieldError(state, "contract")}>
              <Input id="won-contract" name="contract" type="file" accept="application/pdf" className="py-2" />
            </Field>
            <Field label="…or a link to it (Drive)" htmlFor="won-url">
              <Input id="won-url" name="contractUrl" type="url" placeholder="https://drive.google.com/…" />
            </Field>
          </div>
          <div>
            <SubmitButton>Mark won</SubmitButton>
          </div>
          <FormOutcome state={state} />
        </>
      )}
    </ActionForm>
  );
}

/** The result of a stage form: success, the checklist of what is missing, or a plain error. */
function FormOutcome({ state }: { state: ActionState | null }) {
  if (!state || state.code === "step_up_required") return null;
  if (state.ok)
    return state.message ? (
      <Callout tone="success" role="status">
        {state.message}
      </Callout>
    ) : null;
  if (Object.keys(state.fieldErrors ?? {}).some((k) => k in MISSING_WHERE)) return <MissingList state={state} />;
  return state.error ? (
    <Callout tone="danger" role="alert">
      {state.error}
    </Callout>
  ) : null;
}

export function LostForm({ id, version, reasons }: { id: string; version: number; reasons: Option[] }) {
  return (
    <ActionForm action={markLostAction} aria-label="Mark lost">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={version} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Lost reason" htmlFor="lost-reason" error={fieldError(state, "lostReason")}>
              <Select id="lost-reason" name="lostReasonId" required defaultValue="">
                <Options items={reasons} empty="Choose" />
              </Select>
            </Field>
            <Field label="Re-engage on (optional)" htmlFor="lost-reengage" hint="Creates a future task">
              <Input id="lost-reengage" name="reengageOn" type="date" />
            </Field>
          </div>
          <Field label="Notes" htmlFor="lost-notes">
            <Textarea id="lost-notes" name="lostNotes" required minLength={3} />
          </Field>
          <div>
            <SubmitButton variant="destructive">Mark lost</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function ReopenForm({ id }: { id: string }) {
  return (
    <ActionForm action={reopenAction} aria-label="Reopen">
      <input type="hidden" name="id" value={id} />
      <div>
        <SubmitButton variant="outline">Reopen as a new project</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** E-89: plan the day a deal's draft invoice is issued (the due date follows; amounts stay with Finance). */
export function InvoiceIssueDateForm({
  invoiceId,
  version,
  issueOn,
  opportunityId,
  min,
}: {
  invoiceId: string;
  version: number;
  issueOn: string;
  opportunityId: string;
  min: string;
}) {
  return (
    <ActionForm action={planInvoiceIssueAction} aria-label="Set the issue date">
      {(state) => (
        <div className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <input type="hidden" name="version" value={version} />
          <input type="hidden" name="opportunityId" value={opportunityId} />
          <Field label="Issue date" htmlFor={`issue-${invoiceId}`} error={fieldError(state, "issueOn")}>
            <Input
              id={`issue-${invoiceId}`}
              name="issueOn"
              type="date"
              defaultValue={issueOn}
              min={min}
              required
              className="w-44"
            />
          </Field>
          <SubmitButton size="sm" variant="outline">
            Set issue date
          </SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}

/** E-85: make a won deal's invoices now, when nothing has made them yet. */
export function CreateDealInvoicesForm({ dealId, opportunityId }: { dealId: string; opportunityId: string }) {
  return (
    <ActionForm action={createDealInvoicesAction} aria-label="Create the invoices">
      <input type="hidden" name="dealId" value={dealId} />
      <input type="hidden" name="opportunityId" value={opportunityId} />
      <div>
        <SubmitButton size="sm">Create the invoices now</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** E-85: file the client's payment slip — a photo or PDF of the transfer — against an issued invoice. */
export function PaymentSlipForm({
  invoiceId,
  opportunityId,
  label,
}: {
  invoiceId: string;
  opportunityId: string;
  label: string;
}) {
  return (
    <ActionForm action={uploadPaymentSlipAction} resetOnSuccess aria-label={`Payment slip for ${label}`}>
      {(state) => (
        <>
          <input type="hidden" name="invoiceId" value={invoiceId} />
          <input type="hidden" name="opportunityId" value={opportunityId} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label="Payment slip (photo or PDF)" htmlFor={`slip-${invoiceId}`} error={fieldError(state, "slip")}>
              <Input
                id={`slip-${invoiceId}`}
                name="slip"
                type="file"
                accept="application/pdf,image/png,image/jpeg,image/webp"
                className="py-2"
              />
            </Field>
            <Field label="Note (optional)" htmlFor={`slip-note-${invoiceId}`}>
              <Input
                id={`slip-note-${invoiceId}`}
                name="note"
                maxLength={300}
                placeholder="e.g. paid LKR 59,000 by bank transfer on 27 Nov"
              />
            </Field>
            <SubmitButton size="sm" variant="outline">
              Upload slip
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** E-80: the salesperson issues a won deal's invoice as it was drafted from the payment terms. */
export function IssueInvoiceForm({
  id,
  version,
  label,
  opportunityId,
}: {
  id: string;
  version: number;
  label: string;
  opportunityId: string;
}) {
  return (
    <ActionForm action={issueInvoiceAction} aria-label={`Issue ${label}`}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="opportunityId" value={opportunityId} />
      <div>
        <SubmitButton size="sm">Issue and email to the client</SubmitButton>
      </div>
    </ActionForm>
  );
}

// ─── Companies & contacts ────────────────────────────────────────────────────

export function CompanyForm({
  users,
  values,
  submitLabel,
}: {
  users: Option[];
  values?: {
    id: string;
    version: number;
    name: string;
    industry: string;
    website: string;
    phone: string;
    email: string;
    address: string;
    accountManagerId: string;
    notes: string;
  };
  submitLabel: string;
}) {
  return (
    <ActionForm action={values ? updateCompanyAction : createCompanyAction} aria-label={submitLabel}>
      {(state) => (
        <>
          {values && (
            <>
              <input type="hidden" name="id" value={values.id} />
              <input type="hidden" name="version" value={values.version} />
            </>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Name" htmlFor="co-name" error={fieldError(state, "name")}>
              <Input id="co-name" name="name" defaultValue={values?.name} required maxLength={200} />
            </Field>
            <Field label="Industry" htmlFor="co-ind">
              <Input id="co-ind" name="industry" defaultValue={values?.industry} />
            </Field>
            <Field label="Website" htmlFor="co-web">
              <Input id="co-web" name="website" defaultValue={values?.website} />
            </Field>
            <Field label="Phone" htmlFor="co-phone">
              <Input id="co-phone" name="phone" type="tel" defaultValue={values?.phone} />
            </Field>
            <Field label="Email" htmlFor="co-email" error={fieldError(state, "email")}>
              <Input id="co-email" name="email" type="email" defaultValue={values?.email} />
            </Field>
            <Field label="Account manager" htmlFor="co-am">
              <Select id="co-am" name="accountManagerId" defaultValue={values?.accountManagerId ?? ""}>
                <Options items={users} empty="—" />
              </Select>
            </Field>
          </div>
          <Field label="Address" htmlFor="co-addr">
            <Input id="co-addr" name="address" defaultValue={values?.address} />
          </Field>
          <Field
            label="Notes"
            htmlFor="co-notes"
            hint="Free text only — structured data belongs in its own field (P-1)"
          >
            <Textarea id="co-notes" name="notes" defaultValue={values?.notes} />
          </Field>
          {!values && state?.fieldErrors?.name === "Possible duplicate" && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="allowDuplicate" /> It is a different company — create it anyway
            </label>
          )}
          <div>
            <SubmitButton>{submitLabel}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function ContactForm({ companyId, companies }: { companyId?: string; companies?: Option[] }) {
  return (
    <ActionForm action={createContactAction} resetOnSuccess aria-label="Add contact">
      {(state) => (
        <>
          {companyId && <input type="hidden" name="companyId" value={companyId} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {!companyId && companies && (
              <Field label="Company" htmlFor="ct-company">
                <Select id="ct-company" name="companyId" required defaultValue="">
                  <Options items={companies} empty="Choose" />
                </Select>
              </Field>
            )}
            <Field label="Name" htmlFor="ct-name">
              <Input id="ct-name" name="name" required maxLength={160} />
            </Field>
            <Field label="Position" htmlFor="ct-pos">
              <Input id="ct-pos" name="position" maxLength={120} />
            </Field>
            <Field label="Phone" htmlFor="ct-phone" error={fieldError(state, "phone")}>
              <Input id="ct-phone" name="phone" type="tel" />
            </Field>
            <Field label="Email" htmlFor="ct-email" error={fieldError(state, "email")}>
              <Input id="ct-email" name="email" type="email" />
            </Field>
            <Field label="WhatsApp" htmlFor="ct-wa">
              <Input id="ct-wa" name="whatsapp" type="tel" />
            </Field>
            <Field label="Marketing consent (PDPA)" htmlFor="ct-consent">
              <Select id="ct-consent" name="consentStatus" defaultValue="unknown">
                <option value="unknown">Not asked</option>
                <option value="granted">Granted</option>
                <option value="withdrawn">Withdrawn</option>
              </Select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="isDecisionMaker" /> Decision-maker
          </label>
          <div>
            <SubmitButton variant="outline">Add contact</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** Edit one contact in place — consent changes are timestamped and recorded (CRM-12, PDPA). */
export function ContactEditForm({
  contact,
}: {
  contact: {
    id: string;
    version: number;
    companyId: string;
    name: string;
    position: string;
    phone: string;
    email: string;
    whatsapp: string;
    isDecisionMaker: boolean;
    consentStatus: string;
  };
}) {
  const p = `ce-${contact.id}`;
  return (
    <ActionForm action={updateContactAction} aria-label={`Edit ${contact.name}`}>
      {(state) => (
        <>
          <input type="hidden" name="id" value={contact.id} />
          <input type="hidden" name="version" value={contact.version} />
          <input type="hidden" name="companyId" value={contact.companyId} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Name" htmlFor={`${p}-name`}>
              <Input id={`${p}-name`} name="name" defaultValue={contact.name} required maxLength={160} />
            </Field>
            <Field label="Position" htmlFor={`${p}-pos`}>
              <Input id={`${p}-pos`} name="position" defaultValue={contact.position} maxLength={120} />
            </Field>
            <Field label="Phone" htmlFor={`${p}-phone`} error={fieldError(state, "phone")}>
              <Input id={`${p}-phone`} name="phone" type="tel" defaultValue={contact.phone} />
            </Field>
            <Field label="Email" htmlFor={`${p}-email`} error={fieldError(state, "email")}>
              <Input id={`${p}-email`} name="email" type="email" defaultValue={contact.email} />
            </Field>
            <Field label="WhatsApp" htmlFor={`${p}-wa`}>
              <Input id={`${p}-wa`} name="whatsapp" type="tel" defaultValue={contact.whatsapp} />
            </Field>
            <Field label="Marketing consent (PDPA)" htmlFor={`${p}-consent`}>
              <Select id={`${p}-consent`} name="consentStatus" defaultValue={contact.consentStatus}>
                <option value="unknown">Not asked</option>
                <option value="granted">Granted</option>
                <option value="withdrawn">Withdrawn</option>
              </Select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="isDecisionMaker" defaultChecked={contact.isDecisionMaker} /> Decision-maker
          </label>
          <div>
            <SubmitButton variant="outline" size="sm">
              Save contact
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function MergeForm({ id, others }: { id: string; others: Option[] }) {
  return (
    <ActionForm action={mergeCompanyAction} aria-label="Merge a duplicate">
      <input type="hidden" name="id" value={id} />
      <Field
        label="Merge this duplicate into the company above"
        htmlFor="merge-other"
        hint="Contacts, projects, activities, invoices and renewals move here; history is kept"
      >
        <Select id="merge-other" name="mergedId" required defaultValue="">
          <Options items={others} empty="Choose the duplicate" />
        </Select>
      </Field>
      <div>
        <SubmitButton variant="outline" size="sm">
          Merge
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

// ─── Proposals ───────────────────────────────────────────────────────────────

export function ProposalBuilder({
  mode,
  opportunityId,
  proposal,
  catalog,
  taxRates,
  contacts,
  defaultValidUntil,
}: {
  mode: "create" | "edit";
  opportunityId?: string;
  proposal?: {
    id: string;
    version: number;
    discountPct: string;
    validUntil: string;
    currency: string;
    fxRate: string;
    terms: string;
    notes: string;
    decisionMakerContactId: string;
    lines: { description: string; quantity: string; unitPrice: string; catalogItemId?: string; taxRateId?: string }[];
  };
  catalog: CatalogItem[];
  taxRates: Option[];
  contacts: Option[];
  defaultValidUntil: string;
}) {
  const action: (s: ActionState | null, f: FormData) => Promise<ActionState> =
    mode === "create" ? createProposalAction : saveProposalAction;
  return (
    <ActionForm action={action} aria-label="Proposal">
      {opportunityId && <input type="hidden" name="opportunityId" value={opportunityId} />}
      {proposal && (
        <>
          <input type="hidden" name="id" value={proposal.id} />
          <input type="hidden" name="version" value={proposal.version} />
        </>
      )}
      <LineEditor catalog={catalog} taxRates={taxRates} withTax initial={proposal?.lines ?? []} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Field label="Discount %" htmlFor="pr-disc" hint="Above the threshold needs Owner approval">
          <Input id="pr-disc" name="discountPct" inputMode="decimal" defaultValue={proposal?.discountPct ?? "0"} />
        </Field>
        <Field label="Valid until" htmlFor="pr-valid">
          <Input
            id="pr-valid"
            name="validUntil"
            type="date"
            defaultValue={proposal?.validUntil ?? defaultValidUntil}
            required
          />
        </Field>
        <Field label="Currency" htmlFor="pr-cur">
          <Input
            id="pr-cur"
            name="currency"
            defaultValue={proposal?.currency ?? "LKR"}
            maxLength={3}
            className="uppercase"
          />
        </Field>
        <Field label="Rate to LKR" htmlFor="pr-fx">
          <Input id="pr-fx" name="fxRate" inputMode="decimal" defaultValue={proposal?.fxRate ?? ""} />
        </Field>
        <Field label="Decision-maker" htmlFor="pr-dm">
          <Select id="pr-dm" name="decisionMakerContactId" defaultValue={proposal?.decisionMakerContactId ?? ""}>
            <Options items={contacts} empty="—" />
          </Select>
        </Field>
      </div>
      <Field label="Terms" htmlFor="pr-terms">
        <Textarea
          id="pr-terms"
          name="terms"
          defaultValue={proposal?.terms ?? "50% advance on signing, 50% on go-live. Prices exclude taxes unless shown."}
        />
      </Field>
      <Field label="Notes" htmlFor="pr-notes">
        <Textarea id="pr-notes" name="notes" defaultValue={proposal?.notes} />
      </Field>
      <div>
        <SubmitButton>{mode === "create" ? "Create proposal" : "Save draft"}</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ProposalStep({
  id,
  version,
  step,
  label,
  variant = "outline",
}: {
  id: string;
  version: number;
  step: string;
  label: string;
  variant?: "primary" | "outline" | "ghost" | "destructive";
}) {
  return (
    <ActionForm action={proposalStepAction} aria-label={label}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="step" value={step} />
      <div>
        <SubmitButton variant={variant} size="sm">
          {label}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
