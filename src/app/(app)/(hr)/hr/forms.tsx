"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import type { ActionState } from "@/lib/action-state";
import {
  attendanceAction,
  createEmployeeAction,
  employeeAction,
  leaveAction,
  payrollAction,
  recruitmentAction,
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

export function EmployeeForm({
  managers,
  users,
  values,
}: {
  managers: Option[];
  users: Option[];
  values?: {
    id: string;
    version: number;
    fullName: string;
    jobTitle: string;
    department: string;
    managerId: string;
    employmentType: string;
    probationEndDate: string;
    phone: string;
    address: string;
    emergencyContact: string;
    userId: string;
    status: string;
  };
}) {
  const edit = !!values;
  const p = edit ? `ee-${values.id}` : "ne";
  return (
    <ActionForm
      action={edit ? employeeAction : createEmployeeAction}
      aria-label={edit ? "Edit employee" : "New employee"}
    >
      {(state) => (
        <>
          {edit && (
            <>
              <input type="hidden" name="id" value={values.id} />
              <input type="hidden" name="version" value={values.version} />
              <input type="hidden" name="step" value="update" />
              <input type="hidden" name="joinDate" value="2000-01-01" />
            </>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Full name" htmlFor={`${p}-name`} error={fieldError(state, "fullName")}>
              <Input id={`${p}-name`} name="fullName" defaultValue={values?.fullName} required maxLength={160} />
            </Field>
            <Field label="Job title" htmlFor={`${p}-title`} error={fieldError(state, "jobTitle")}>
              <Input id={`${p}-title`} name="jobTitle" defaultValue={values?.jobTitle} required maxLength={120} />
            </Field>
            <Field label="Department" htmlFor={`${p}-dept`} error={fieldError(state, "department")}>
              <Input id={`${p}-dept`} name="department" defaultValue={values?.department} required maxLength={80} />
            </Field>
            <Field label="Manager" htmlFor={`${p}-mgr`}>
              <Select id={`${p}-mgr`} name="managerId" defaultValue={values?.managerId ?? ""}>
                <Options items={managers.filter((m) => m.id !== values?.id)} empty="—" />
              </Select>
            </Field>
            <Field label="Employment" htmlFor={`${p}-type`}>
              <Select id={`${p}-type`} name="employmentType" defaultValue={values?.employmentType ?? "permanent"}>
                <option value="permanent">Permanent</option>
                <option value="contract">Contract</option>
                <option value="intern">Intern</option>
                <option value="part_time">Part time</option>
              </Select>
            </Field>
            {!edit && (
              <Field label="Joins on" htmlFor={`${p}-join`} error={fieldError(state, "joinDate")}>
                <Input id={`${p}-join`} name="joinDate" type="date" required />
              </Field>
            )}
            <Field label="Probation ends" htmlFor={`${p}-prob`}>
              <Input id={`${p}-prob`} name="probationEndDate" type="date" defaultValue={values?.probationEndDate} />
            </Field>
            <Field
              label="App account"
              htmlFor={`${p}-user`}
              hint="Links leave, payslips and equipment to their sign-in"
            >
              <Select id={`${p}-user`} name="userId" defaultValue={values?.userId ?? ""}>
                <Options items={users} empty="Not linked" />
              </Select>
            </Field>
            {edit && (
              <Field label="Status" htmlFor={`${p}-status`}>
                <Select id={`${p}-status`} name="status" defaultValue={values.status}>
                  <option value="onboarding">Onboarding</option>
                  <option value="active">Active</option>
                  <option value="notice">Serving notice</option>
                </Select>
              </Field>
            )}
            <Field label="Phone" htmlFor={`${p}-phone`}>
              <Input id={`${p}-phone`} name="phone" type="tel" defaultValue={values?.phone} maxLength={40} />
            </Field>
            <Field label="Emergency contact" htmlFor={`${p}-emerg`}>
              <Input
                id={`${p}-emerg`}
                name="emergencyContact"
                defaultValue={values?.emergencyContact}
                maxLength={200}
              />
            </Field>
          </div>
          <Field label="Address" htmlFor={`${p}-addr`}>
            <Input id={`${p}-addr`} name="address" defaultValue={values?.address} maxLength={300} />
          </Field>
          <fieldset className="grid grid-cols-1 gap-4 rounded-xl border border-border p-4 sm:grid-cols-3">
            <legend className="px-1 text-sm font-medium">
              Encrypted — shown masked, revealed only on purpose (audited)
            </legend>
            <Field
              label={edit ? "NIC (leave blank to keep)" : "NIC"}
              htmlFor={`${p}-nic`}
              error={fieldError(state, "nic")}
            >
              <Input id={`${p}-nic`} name="nic" autoComplete="off" maxLength={12} />
            </Field>
            <Field label={edit ? "Date of birth (blank = keep)" : "Date of birth"} htmlFor={`${p}-dob`}>
              <Input id={`${p}-dob`} name="dob" type="date" autoComplete="off" />
            </Field>
            <Field
              label={edit ? "Bank account (blank = keep)" : "Bank account"}
              htmlFor={`${p}-bank`}
              hint="Bank, branch and account number"
            >
              <Input id={`${p}-bank`} name="bank" autoComplete="off" maxLength={200} />
            </Field>
          </fieldset>
          <div>
            <SubmitButton>{edit ? "Save" : "Add employee"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** One employee step with optional fields. */
export function EmployeeStep({
  id,
  step,
  label,
  variant = "outline",
  version,
  children,
  resetOnSuccess,
}: {
  id: string;
  step: string;
  label: string;
  variant?: Variant;
  version?: number;
  children?: React.ReactNode;
  resetOnSuccess?: boolean;
}) {
  return (
    <ActionForm action={employeeAction} aria-label={label} resetOnSuccess={resetOnSuccess}>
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

export function RevealButton({ id, field, label }: { id: string; field: "nic" | "dob" | "bank"; label: string }) {
  return (
    <EmployeeStep id={id} step="reveal" label={`Reveal ${label}`} variant="ghost">
      <input type="hidden" name="field" value={field} />
    </EmployeeStep>
  );
}

export function DocumentForm({ id }: { id: string }) {
  return (
    <EmployeeStep id={id} step="document" label="File the document" resetOnSuccess>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Title" htmlFor={`doc-t-${id}`}>
          <Input id={`doc-t-${id}`} name="title" required maxLength={160} />
        </Field>
        <Field label="Kind" htmlFor={`doc-k-${id}`}>
          <Select id={`doc-k-${id}`} name="kind" defaultValue="contract">
            <option value="contract">Contract</option>
            <option value="id">ID document</option>
            <option value="certificate">Certificate</option>
            <option value="other">Other</option>
          </Select>
        </Field>
        <Field label="File (PDF / photo)" htmlFor={`doc-f-${id}`}>
          <Input id={`doc-f-${id}`} name="file" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" />
        </Field>
      </div>
    </EmployeeStep>
  );
}

export function SalaryForm({ id, today }: { id: string; today: string }) {
  return (
    <EmployeeStep id={id} step="salary" label="Send to the Owner for approval" resetOnSuccess>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <Field label="Monthly basic (LKR)" htmlFor={`sal-b-${id}`}>
          <Input id={`sal-b-${id}`} name="basic" inputMode="decimal" required />
        </Field>
        <Field label="Allowances (LKR)" htmlFor={`sal-a-${id}`}>
          <Input id={`sal-a-${id}`} name="allowance" inputMode="decimal" defaultValue="0" />
        </Field>
        <Field label="Effective from" htmlFor={`sal-e-${id}`}>
          <Input id={`sal-e-${id}`} name="effectiveFrom" type="date" defaultValue={today} required />
        </Field>
        <Field label="Reason" htmlFor={`sal-r-${id}`}>
          <Input id={`sal-r-${id}`} name="reason" required maxLength={300} />
        </Field>
      </div>
    </EmployeeStep>
  );
}

export function ExitForm({ id, version }: { id: string; version: number }) {
  return (
    <EmployeeStep
      id={id}
      step="exit"
      label="Set the exit date and start offboarding"
      variant="destructive"
      version={version}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Last working day" htmlFor={`exit-d-${id}`}>
          <Input id={`exit-d-${id}`} name="exitDate" type="date" required />
        </Field>
        <Field label="Reason" htmlFor={`exit-r-${id}`}>
          <Input id={`exit-r-${id}`} name="reason" required maxLength={300} />
        </Field>
      </div>
    </EmployeeStep>
  );
}

export function ReviewForm({ id }: { id: string }) {
  return (
    <EmployeeStep id={id} step="review" label="Save review" resetOnSuccess>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Cycle" htmlFor={`rv-c-${id}`} hint="e.g. 2026-H2">
          <Input id={`rv-c-${id}`} name="cycle" required maxLength={7} />
        </Field>
        <Field label="Rating (1–5)" htmlFor={`rv-r-${id}`}>
          <Select id={`rv-r-${id}`} name="rating" defaultValue="3">
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Goals" htmlFor={`rv-g-${id}`}>
        <Textarea id={`rv-g-${id}`} name="goals" className="min-h-16" />
      </Field>
      <Field label="Notes" htmlFor={`rv-n-${id}`}>
        <Textarea id={`rv-n-${id}`} name="notes" className="min-h-16" />
      </Field>
    </EmployeeStep>
  );
}

export function TrainingForm({ id, today }: { id: string; today: string }) {
  return (
    <EmployeeStep id={id} step="training" label="Record training" resetOnSuccess>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Course" htmlFor={`tr-c-${id}`}>
          <Input id={`tr-c-${id}`} name="course" required maxLength={160} />
        </Field>
        <Field label="Provider" htmlFor={`tr-p-${id}`}>
          <Input id={`tr-p-${id}`} name="provider" maxLength={120} />
        </Field>
        <Field label="Date" htmlFor={`tr-d-${id}`}>
          <Input id={`tr-d-${id}`} name="date" type="date" defaultValue={today} required />
        </Field>
        <Field label="Cost (LKR)" htmlFor={`tr-cost-${id}`}>
          <Input id={`tr-cost-${id}`} name="cost" inputMode="decimal" />
        </Field>
        <Field label="Certificate (link)" htmlFor={`tr-cert-${id}`}>
          <Input id={`tr-cert-${id}`} name="certificateUrl" type="url" />
        </Field>
      </div>
    </EmployeeStep>
  );
}

export function ReassignForm({ id, users }: { id: string; users: Option[] }) {
  return (
    <EmployeeStep id={id} step="reassign" label="Reassign everything">
      <Field label="Hand everything over to" htmlFor={`ra-${id}`}>
        <Select id={`ra-${id}`} name="toUserId" required defaultValue="">
          <Options items={users} empty="Choose" />
        </Select>
      </Field>
    </EmployeeStep>
  );
}

export function LeaveRequestForm({ types, employees }: { types: Option[]; employees?: Option[] }) {
  const [half, setHalf] = useState("none");
  return (
    <ActionForm action={leaveAction} resetOnSuccess aria-label="Request leave">
      {(state) => (
        <>
          <input type="hidden" name="step" value="request" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {employees && (
              <Field label="For" htmlFor="lv-emp">
                <Select id="lv-emp" name="employeeId" defaultValue="">
                  <Options items={employees} empty="Myself" />
                </Select>
              </Field>
            )}
            <Field label="Type" htmlFor="lv-type" error={fieldError(state, "leaveTypeId")}>
              <Select id="lv-type" name="leaveTypeId" required defaultValue={types[0]?.id}>
                <Options items={types} />
              </Select>
            </Field>
            <Field label="From" htmlFor="lv-from" error={fieldError(state, "startDate")}>
              <Input id="lv-from" name="startDate" type="date" required />
            </Field>
            {half === "none" && (
              <Field label="To" htmlFor="lv-to" error={fieldError(state, "endDate")}>
                <Input id="lv-to" name="endDate" type="date" />
              </Field>
            )}
            <Field label="Half day" htmlFor="lv-half">
              <Select id="lv-half" name="halfDay" value={half} onChange={(e) => setHalf(e.target.value)}>
                <option value="none">Full days</option>
                <option value="am">Morning only</option>
                <option value="pm">Afternoon only</option>
              </Select>
            </Field>
          </div>
          <Field label="Reason" htmlFor="lv-reason">
            <Input id="lv-reason" name="reason" maxLength={500} />
          </Field>
          {state?.fieldErrors?.acceptNoPay && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="acceptNoPay" /> Take it as no-pay leave (deducted from salary)
            </label>
          )}
          <div>
            <SubmitButton>Request leave</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function LeaveDecisionForm({ id, version }: { id: string; version: number }) {
  return (
    <ActionForm action={leaveAction} aria-label="Decide leave">
      <input type="hidden" name="step" value="decide" />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Note (needed to reject)" htmlFor={`ld-${id}`} className="min-w-48 flex-1">
          <Input id={`ld-${id}`} name="note" maxLength={300} />
        </Field>
        <SubmitButton size="sm" name="decision" value="approve">
          Approve
        </SubmitButton>
        <SubmitButton variant="outline" size="sm" name="decision" value="reject">
          Reject
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function CancelLeaveButton({ id }: { id: string }) {
  return (
    <ActionForm action={leaveAction} aria-label="Cancel leave" showMessage={false}>
      <input type="hidden" name="step" value="cancel" />
      <input type="hidden" name="id" value={id} />
      <div>
        <SubmitButton variant="ghost" size="sm">
          Cancel
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function AttendanceForms({ employees, today }: { employees: Option[]; today: string }) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <ActionForm action={attendanceAction} resetOnSuccess aria-label="Import attendance">
        {(state) => (
          <>
            <input type="hidden" name="step" value="import" />
            <Field
              label="Device export (CSV)"
              htmlFor="at-file"
              hint="Columns: emp_no, date (YYYY-MM-DD), check_in, check_out (HH:mm)"
              error={fieldError(state, "file")}
            >
              <Input id="at-file" name="file" type="file" accept=".csv,text/csv" required />
            </Field>
            <div>
              <SubmitButton variant="outline" size="sm">
                Import
              </SubmitButton>
            </div>
          </>
        )}
      </ActionForm>
      <ActionForm action={attendanceAction} resetOnSuccess aria-label="Record attendance">
        <input type="hidden" name="step" value="record" />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Person" htmlFor="at-emp">
            <Select id="at-emp" name="employeeId" required defaultValue="">
              <Options items={employees} empty="Choose" />
            </Select>
          </Field>
          <Field label="Date" htmlFor="at-date">
            <Input id="at-date" name="date" type="date" defaultValue={today} required />
          </Field>
          <Field label="In" htmlFor="at-in">
            <Input id="at-in" name="checkIn" type="time" />
          </Field>
          <Field label="Out" htmlFor="at-out">
            <Input id="at-out" name="checkOut" type="time" />
          </Field>
        </div>
        <div>
          <SubmitButton variant="outline" size="sm">
            Save
          </SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}

export function PayrollStep({
  step,
  label,
  id,
  period,
  version,
  variant = "outline",
  children,
}: {
  step: string;
  label: string;
  id?: string;
  period?: string;
  version?: number;
  variant?: Variant;
  children?: React.ReactNode;
}) {
  return (
    <ActionForm action={payrollAction} aria-label={label} onSuccess={step === "export" ? download : undefined}>
      <input type="hidden" name="step" value={step} />
      {id && <input type="hidden" name="id" value={id} />}
      {period && <input type="hidden" name="period" value={period} />}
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

export function RecruitmentStep({
  step,
  label,
  id,
  variant = "outline",
  children,
  resetOnSuccess,
}: {
  step: string;
  label: string;
  id?: string;
  variant?: Variant;
  children?: React.ReactNode;
  resetOnSuccess?: boolean;
}) {
  return (
    <ActionForm action={recruitmentAction} aria-label={label} resetOnSuccess={resetOnSuccess}>
      <input type="hidden" name="step" value={step} />
      {id && <input type="hidden" name="id" value={id} />}
      {children}
      <div>
        <SubmitButton variant={variant} size="sm">
          {label}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
