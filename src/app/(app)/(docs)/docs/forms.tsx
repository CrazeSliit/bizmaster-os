"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { docsAction, sopAction } from "./actions";

type Option = { id: string; name: string };
type Variant = "primary" | "outline" | "ghost" | "destructive";

export function DocsStep({
  step,
  label,
  variant = "outline",
  children,
}: {
  step: string;
  label: string;
  variant?: Variant;
  children?: React.ReactNode;
}) {
  return (
    <ActionForm action={docsAction} aria-label={label}>
      <input type="hidden" name="step" value={step} />
      {children}
      <div>
        <SubmitButton variant={variant} size="sm">
          {label}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

/** DOC-S2: a non-compliant name comes back with a suggestion that can be applied in one click. */
export function DocumentForm({
  folders,
  docTypes,
}: {
  folders: { n: number; name: string }[];
  docTypes: readonly string[];
}) {
  const [title, setTitle] = useState("");
  return (
    <ActionForm action={docsAction} resetOnSuccess aria-label="Add a document">
      {(state) => {
        const suggestion = fieldError(state, "title");
        return (
          <>
            <input type="hidden" name="step" value="add" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field
                label="File name"
                htmlFor="doc-title"
                hint="YYYY-MM-DD_Client_DocType_v1.0 (or _Signed)"
                className="lg:col-span-2"
              >
                <Input
                  id="doc-title"
                  name="title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  maxLength={200}
                  placeholder="2026-12-10_VendorX_Contract_Signed.pdf"
                />
              </Field>
              <Field label="Folder" htmlFor="doc-cat">
                <Select id="doc-cat" name="category" defaultValue={String(folders[0]?.n ?? 1)}>
                  {folders.map((f) => (
                    <option key={f.n} value={f.n}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Type" htmlFor="doc-type">
                <Select id="doc-type" name="docType" defaultValue="Contract">
                  {docTypes.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Drive link" htmlFor="doc-url" className="lg:col-span-2">
                <Input id="doc-url" name="url" type="url" />
              </Field>
              <Field label="…or upload (PDF / image)" htmlFor="doc-file" className="lg:col-span-2">
                <Input id="doc-file" name="file" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" />
              </Field>
            </div>
            {suggestion && suggestion.includes("_") && (
              <p className="text-sm">
                Suggested name: <span className="font-mono">{suggestion}</span>{" "}
                <button type="button" className="underline" onClick={() => setTitle(suggestion)}>
                  Use it
                </button>
              </p>
            )}
            <div>
              <SubmitButton>Save document</SubmitButton>
            </div>
          </>
        );
      }}
    </ActionForm>
  );
}

export function FolderOwnerForm({
  folderKey,
  ownerId,
  users,
}: {
  folderKey: string;
  ownerId: string;
  users: Option[];
}) {
  const id = `fo-${folderKey.slice(0, 2)}`;
  return (
    <DocsStep step="owner" label="Save" variant="ghost">
      <input type="hidden" name="folderKey" value={folderKey} />
      <Field label="Owner" htmlFor={id}>
        <Select id={id} name="ownerId" defaultValue={ownerId}>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
      </Field>
    </DocsStep>
  );
}

export function SopStep({
  step,
  id,
  label,
  variant = "outline",
  version,
  children,
  resetOnSuccess,
}: {
  step: string;
  id?: string;
  label: string;
  variant?: Variant;
  version?: number;
  children?: React.ReactNode;
  resetOnSuccess?: boolean;
}) {
  return (
    <ActionForm action={sopAction} aria-label={label} resetOnSuccess={resetOnSuccess}>
      <input type="hidden" name="step" value={step} />
      {id && <input type="hidden" name="id" value={id} />}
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

export function SopForm({ users, me }: { users: Option[]; me: string }) {
  return (
    <SopStep step="create" label="Save as draft" resetOnSuccess>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Title" htmlFor="sop-title">
          <Input id="sop-title" name="title" required maxLength={160} />
        </Field>
        <Field label="Owner" htmlFor="sop-owner">
          <Select id="sop-owner" name="ownerId" defaultValue={me}>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Process" htmlFor="sop-proc" hint="e.g. crm.lead, finance.month_close">
          <Input id="sop-proc" name="linkedProcessKey" maxLength={60} />
        </Field>
      </div>
      <Field label="Steps" htmlFor="sop-content">
        <Textarea id="sop-content" name="content" className="min-h-32" />
      </Field>
      <Field label="…or link the SOP document" htmlFor="sop-url">
        <Input id="sop-url" name="url" type="url" />
      </Field>
    </SopStep>
  );
}
