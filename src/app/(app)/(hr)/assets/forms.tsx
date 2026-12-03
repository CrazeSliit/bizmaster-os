"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { assetAction, registerAssetAction, vendorAction } from "./actions";

type Option = { id: string; name: string };
type Variant = "primary" | "outline" | "ghost" | "destructive";

const TYPES = ["laptop", "desktop", "phone", "tablet", "monitor", "printer", "network", "furniture", "other"];
const CONDITIONS = ["new", "good", "fair", "poor", "damaged"];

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

function ConditionSelect({ id, defaultValue = "good" }: { id: string; defaultValue?: string }) {
  return (
    <Field label="Condition" htmlFor={id}>
      <Select id={id} name="condition" defaultValue={defaultValue}>
        {CONDITIONS.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </Select>
    </Field>
  );
}

export function AssetForm({ vendors }: { vendors: Option[] }) {
  return (
    <ActionForm action={registerAssetAction} aria-label="Register an asset">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Type" htmlFor="as-type" error={fieldError(state, "type")}>
              <Select id="as-type" name="type" defaultValue="laptop">
                {TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
            </Field>
            <Field label="Make and model" htmlFor="as-model">
              <Input id="as-model" name="model" required maxLength={160} />
            </Field>
            <Field label="Serial number" htmlFor="as-serial">
              <Input id="as-serial" name="serial" maxLength={120} />
            </Field>
            <ConditionSelect id="as-cond" />
            <Field label="Purchased" htmlFor="as-date">
              <Input id="as-date" name="purchaseDate" type="date" />
            </Field>
            <Field label="Cost (LKR)" htmlFor="as-cost">
              <Input id="as-cost" name="purchaseCost" inputMode="decimal" />
            </Field>
            <Field label="Vendor" htmlFor="as-vendor">
              <Select id="as-vendor" name="vendorId" defaultValue="">
                <Options items={vendors} empty="—" />
              </Select>
            </Field>
            <Field label="Warranty expires" htmlFor="as-warranty" hint="Reminders at 60 / 30 / 7 days">
              <Input id="as-warranty" name="warrantyExpiry" type="date" />
            </Field>
          </div>
          <div>
            <SubmitButton>Register asset</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function AssetStep({
  id,
  step,
  label,
  variant = "outline",
  version,
  children,
}: {
  id: string;
  step: string;
  label: string;
  variant?: Variant;
  version?: number;
  children?: React.ReactNode;
}) {
  return (
    <ActionForm action={assetAction} aria-label={label}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="step" value={step} />
      {version !== undefined && <input type="hidden" name="version" value={version} />}
      {children}
      <div>
        <SubmitButton variant={variant} size="sm">
          {label}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function AssignForm({ id, employees }: { id: string; employees: Option[] }) {
  return (
    <AssetStep id={id} step="assign" label="Assign">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="To" htmlFor={`asg-${id}`}>
          <Select id={`asg-${id}`} name="employeeId" required defaultValue="">
            <Options items={employees} empty="Choose" />
          </Select>
        </Field>
        <ConditionSelect id={`asg-c-${id}`} />
      </div>
      <Field label="Notes" htmlFor={`asg-n-${id}`}>
        <Input id={`asg-n-${id}`} name="notes" maxLength={300} />
      </Field>
    </AssetStep>
  );
}

export function ReturnForm({ id }: { id: string }) {
  return (
    <AssetStep id={id} step="return" label="Record the return">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <ConditionSelect id={`ret-c-${id}`} />
        <Field label="Notes on its condition" htmlFor={`ret-n-${id}`}>
          <Input id={`ret-n-${id}`} name="notes" maxLength={300} />
        </Field>
      </div>
    </AssetStep>
  );
}

export function LossForm({ id }: { id: string }) {
  return (
    <AssetStep id={id} step="loss" label="Report for approval" variant="destructive">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="What happened" htmlFor={`loss-k-${id}`}>
          <Select id={`loss-k-${id}`} name="kind" defaultValue="lost">
            <option value="lost">Lost or stolen</option>
            <option value="damaged">Damaged beyond repair</option>
          </Select>
        </Field>
        <Field label="Details" htmlFor={`loss-d-${id}`} className="sm:col-span-2">
          <Textarea id={`loss-d-${id}`} name="details" required className="min-h-16" />
        </Field>
      </div>
    </AssetStep>
  );
}

export function VendorForm({
  users,
  values,
}: {
  users: Option[];
  values?: {
    id: string;
    version: number;
    name: string;
    serviceProvided: string;
    paymentTerms: string;
    contractUrl: string;
    contractExpiry: string;
    ownerId: string;
    notes: string;
    contactName: string;
    contactEmail: string;
    contactPhone: string;
  };
}) {
  const p = values ? `vd-${values.id}` : "nv";
  return (
    <ActionForm action={vendorAction} resetOnSuccess={!values} aria-label={values ? "Edit vendor" : "Add a vendor"}>
      {(state) => (
        <>
          <input type="hidden" name="step" value={values ? "update" : "create"} />
          {values && (
            <>
              <input type="hidden" name="id" value={values.id} />
              <input type="hidden" name="version" value={values.version} />
            </>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Vendor" htmlFor={`${p}-name`} error={fieldError(state, "name")}>
              <Input id={`${p}-name`} name="name" defaultValue={values?.name} required maxLength={160} />
            </Field>
            <Field label="Provides" htmlFor={`${p}-svc`}>
              <Input
                id={`${p}-svc`}
                name="serviceProvided"
                defaultValue={values?.serviceProvided}
                required
                maxLength={200}
              />
            </Field>
            <Field label="Payment terms" htmlFor={`${p}-terms`}>
              <Input id={`${p}-terms`} name="paymentTerms" defaultValue={values?.paymentTerms} maxLength={120} />
            </Field>
            <Field label="Contract (Drive link)" htmlFor={`${p}-contract`}>
              <Input id={`${p}-contract`} name="contractUrl" type="url" defaultValue={values?.contractUrl} />
            </Field>
            <Field label="Contract expires" htmlFor={`${p}-exp`}>
              <Input id={`${p}-exp`} name="contractExpiry" type="date" defaultValue={values?.contractExpiry} />
            </Field>
            <Field label="Relationship owner" htmlFor={`${p}-owner`}>
              <Select id={`${p}-owner`} name="ownerId" defaultValue={values?.ownerId ?? ""}>
                <Options items={users} empty="—" />
              </Select>
            </Field>
            <Field label="Contact name" htmlFor={`${p}-cn`}>
              <Input id={`${p}-cn`} name="contactName" defaultValue={values?.contactName} maxLength={120} />
            </Field>
            <Field label="Contact email" htmlFor={`${p}-ce`}>
              <Input id={`${p}-ce`} name="contactEmail" type="email" defaultValue={values?.contactEmail} />
            </Field>
            <Field label="Contact phone" htmlFor={`${p}-cp`}>
              <Input id={`${p}-cp`} name="contactPhone" type="tel" defaultValue={values?.contactPhone} />
            </Field>
          </div>
          <Field label="Notes" htmlFor={`${p}-notes`}>
            <Textarea id={`${p}-notes`} name="notes" defaultValue={values?.notes} className="min-h-16" />
          </Field>
          <div>
            <SubmitButton variant={values ? "outline" : "primary"}>{values ? "Save" : "Add vendor"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function VendorStep({
  id,
  step,
  label,
  variant = "outline",
  children,
}: {
  id: string;
  step: string;
  label: string;
  variant?: Variant;
  children?: React.ReactNode;
}) {
  return (
    <ActionForm action={vendorAction} aria-label={label}>
      <input type="hidden" name="step" value={step} />
      <input type="hidden" name="id" value={id} />
      {children}
      <div>
        <SubmitButton variant={variant} size="sm">
          {label}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
