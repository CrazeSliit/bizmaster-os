"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { Callout } from "@/components/ui/status";
import type { ActionState } from "@/lib/action-state";

export interface RenewalFormValues {
  id?: string;
  version?: number;
  kind: string;
  name: string;
  provider: string;
  plan?: string | null;
  ownerId?: string | null;
  credentialHolderUserId?: string | null;
  twoFactorHolderUserId?: string | null;
  vaultReference?: string | null;
  ownership: string;
  clientCompanyId?: string | null;
  cost: string;
  currency: string;
  fxRate?: string | null;
  billingCycle: string;
  cycleMonths?: number | null;
  seats?: number | null;
  startDate?: string | null;
  renewalDate: string;
  autoRenew: boolean;
  registeredToCompanyAccount: boolean;
  reminderOffsets?: string;
  businessUnitId?: string | null;
  notes?: string | null;
}

const KINDS: [string, string][] = [
  ["domain", "Domain"],
  ["hosting", "Hosting"],
  ["software_saas", "Software / SaaS"],
  ["email", "Email"],
  ["ai_service", "AI service"],
  ["contract", "Contract"],
  ["licence", "Licence"],
  ["warranty", "Warranty"],
  ["other", "Other"],
];

type Option = { id: string; name: string };

export function RenewalForm({
  action,
  values,
  users,
  units,
  clients,
  submitLabel,
}: {
  action: (s: ActionState | null, fd: FormData) => Promise<ActionState>;
  values: RenewalFormValues;
  users: Option[];
  units: Option[];
  clients: Option[];
  submitLabel: string;
}) {
  const userOptions = (
    <>
      <option value="">— choose —</option>
      {users.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name}
        </option>
      ))}
    </>
  );
  return (
    <ActionForm action={action} aria-label={submitLabel}>
      {(state) => (
        <>
          {values.id && <input type="hidden" name="id" value={values.id} />}
          {values.version !== undefined && <input type="hidden" name="version" value={values.version} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="What is it?" htmlFor="kind">
              <Select id="kind" name="kind" defaultValue={values.kind}>
                {KINDS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Name"
              htmlFor="name"
              hint="Domain, product or contract name"
              error={fieldError(state, "name")}
            >
              <Input id="name" name="name" defaultValue={values.name} required maxLength={200} />
            </Field>
            <Field label="Provider" htmlFor="provider" error={fieldError(state, "provider")}>
              <Input id="provider" name="provider" defaultValue={values.provider} required maxLength={120} />
            </Field>
            <Field label="Plan" htmlFor="plan">
              <Input id="plan" name="plan" defaultValue={values.plan ?? ""} maxLength={120} />
            </Field>
            <Field label="Owner (account / service owner)" htmlFor="ownerId" error={fieldError(state, "ownerId")}>
              <Select id="ownerId" name="ownerId" defaultValue={values.ownerId ?? ""}>
                {userOptions}
              </Select>
            </Field>
            <Field label="Business unit" htmlFor="businessUnitId">
              <Select id="businessUnitId" name="businessUnitId" defaultValue={values.businessUnitId ?? ""}>
                <option value="">— none —</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Cost per cycle" htmlFor="cost" error={fieldError(state, "cost")}>
              <Input id="cost" name="cost" inputMode="decimal" defaultValue={values.cost} required />
            </Field>
            <Field label="Currency" htmlFor="currency" error={fieldError(state, "currency")}>
              <Input id="currency" name="currency" defaultValue={values.currency} maxLength={3} className="uppercase" />
            </Field>
            <Field
              label="Exchange rate to LKR"
              htmlFor="fxRate"
              hint="Only for foreign currency"
              error={fieldError(state, "fxRate")}
            >
              <Input id="fxRate" name="fxRate" inputMode="decimal" defaultValue={values.fxRate ?? ""} />
            </Field>
            <Field label="Billing cycle" htmlFor="billingCycle">
              <Select id="billingCycle" name="billingCycle" defaultValue={values.billingCycle}>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="annual">Annual</option>
                <option value="multi_year">Multi-year</option>
              </Select>
            </Field>
            <Field label="Months (multi-year)" htmlFor="cycleMonths" error={fieldError(state, "cycleMonths")}>
              <Input
                id="cycleMonths"
                name="cycleMonths"
                type="number"
                min={12}
                defaultValue={values.cycleMonths ?? ""}
              />
            </Field>
            <Field label="Seats" htmlFor="seats">
              <Input id="seats" name="seats" type="number" min={1} defaultValue={values.seats ?? ""} />
            </Field>
            <Field label="Start date" htmlFor="startDate">
              <Input id="startDate" name="startDate" type="date" defaultValue={values.startDate ?? ""} />
            </Field>
            <Field label="Renewal date" htmlFor="renewalDate" error={fieldError(state, "renewalDate")}>
              <Input id="renewalDate" name="renewalDate" type="date" defaultValue={values.renewalDate} required />
            </Field>
            <Field
              label="Reminder days"
              htmlFor="reminderOffsets"
              hint="Empty = standard for the kind (e.g. 90, 60, 30, 7)"
            >
              <Input
                id="reminderOffsets"
                name="reminderOffsets"
                defaultValue={values.reminderOffsets ?? ""}
                placeholder="90, 60, 30, 7"
              />
            </Field>
          </div>

          <fieldset className="flex flex-col gap-4 rounded-xl border border-border p-4">
            <legend className="px-1 text-sm font-semibold">Protect critical assets (REN-03)</legend>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="registeredToCompanyAccount" defaultChecked={values.registeredToCompanyAccount} />
              Registered under a company-owned account (never a personal one)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="autoRenew" defaultChecked={values.autoRenew} />
              Auto-renew is on at the provider (reminders still fire as a backup)
            </label>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="Who holds the login" htmlFor="credentialHolderUserId">
                <Select
                  id="credentialHolderUserId"
                  name="credentialHolderUserId"
                  defaultValue={values.credentialHolderUserId ?? ""}
                >
                  {userOptions}
                </Select>
              </Field>
              <Field label="Who holds the 2FA device" htmlFor="twoFactorHolderUserId">
                <Select
                  id="twoFactorHolderUserId"
                  name="twoFactorHolderUserId"
                  defaultValue={values.twoFactorHolderUserId ?? ""}
                >
                  {userOptions}
                </Select>
              </Field>
              <Field
                label="Password-manager entry"
                htmlFor="vaultReference"
                hint="Vault + item name or URL — never the password"
                error={fieldError(state, "vaultReference")}
              >
                <Input
                  id="vaultReference"
                  name="vaultReference"
                  defaultValue={values.vaultReference ?? ""}
                  maxLength={200}
                  placeholder="Company vault › LK domain registry"
                />
              </Field>
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Who pays for it" htmlFor="ownership">
              <Select id="ownership" name="ownership" defaultValue={values.ownership}>
                <option value="company">BIZmaster (company cost)</option>
                <option value="client_billable">Client-billable (we renew for a client)</option>
              </Select>
            </Field>
            <Field label="Client (if client-billable)" htmlFor="clientCompanyId">
              <Select id="clientCompanyId" name="clientCompanyId" defaultValue={values.clientCompanyId ?? ""}>
                <option value="">— none —</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Notes" htmlFor="notes">
            <Textarea id="notes" name="notes" defaultValue={values.notes ?? ""} maxLength={2000} />
          </Field>
          {state?.fieldErrors && Object.keys(state.fieldErrors).length > 0 && (
            <Callout tone="danger" role="alert">
              Check the highlighted fields.
            </Callout>
          )}
          <div>
            <SubmitButton>{submitLabel}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
