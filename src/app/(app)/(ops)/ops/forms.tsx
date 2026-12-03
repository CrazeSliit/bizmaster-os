"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import {
  cancelDealAction,
  createProjectAction,
  emailDraftAction,
  handoverAction,
  healthCheckAction,
  milestoneAction,
  onboardingAction,
  projectStepAction,
  ticketAction,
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

export function NewProjectForm({
  clients,
  templates,
  users,
  me,
  today,
}: {
  clients: Option[];
  templates: Option[];
  users: Option[];
  me: string;
  today: string;
}) {
  return (
    <ActionForm action={createProjectAction} aria-label="New delivery project">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Client" htmlFor="np-client" error={fieldError(state, "clientId")}>
              <Select id="np-client" name="clientId" required defaultValue="">
                <Options items={clients} empty="Choose" />
              </Select>
            </Field>
            <Field label="Delivery project name" htmlFor="np-name">
              <Input id="np-name" name="name" required maxLength={160} />
            </Field>
            <Field label="Template" htmlFor="np-template" hint="Tasks and milestones come from it (OPS-09)">
              <Select id="np-template" name="templateId" required defaultValue={templates[0]?.id}>
                <Options items={templates} />
              </Select>
            </Field>
            <Field label="Project manager" htmlFor="np-pm">
              <Select id="np-pm" name="pmId" defaultValue={me}>
                <Options items={users} />
              </Select>
            </Field>
            <Field label="Start" htmlFor="np-start">
              <Input id="np-start" name="startDate" type="date" defaultValue={today} required />
            </Field>
          </div>
          <div>
            <SubmitButton>Create delivery project</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

/** One project step form (hidden id + step) with optional fields. */
function ProjectStep({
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
    <ActionForm action={projectStepAction} aria-label={label}>
      <input type="hidden" name="id" value={id} />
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

export function StageMoveForm({
  id,
  version,
  next,
  previous,
}: {
  id: string;
  version: number;
  next?: { stage: string; label: string };
  previous?: { stage: string; label: string };
}) {
  const [back, setBack] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {next && !back && (
        <ProjectStep id={id} step="move" label={`Move to ${next.label}`} variant="primary">
          <input type="hidden" name="version" value={version} />
          <input type="hidden" name="to" value={next.stage} />
        </ProjectStep>
      )}
      {previous &&
        (back ? (
          <ProjectStep id={id} step="move" label={`Back to ${previous.label}`}>
            <input type="hidden" name="version" value={version} />
            <input type="hidden" name="to" value={previous.stage} />
            <Field label="Why does it go back?" htmlFor={`back-${id}`}>
              <Input id={`back-${id}`} name="note" required maxLength={300} />
            </Field>
          </ProjectStep>
        ) : (
          <div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setBack(true)}>
              Move back a stage…
            </Button>
          </div>
        ))}
    </div>
  );
}

export function ScopeForm({ id, today }: { id: string; today: string }) {
  return (
    <ProjectStep id={id} step="scope" label="Record the sign-off">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Signed on" htmlFor={`sc-date-${id}`}>
          <Input id={`sc-date-${id}`} name="signedOn" type="date" defaultValue={today} max={today} required />
        </Field>
        <Field label="Signed by (client)" htmlFor={`sc-who-${id}`}>
          <Input id={`sc-who-${id}`} name="signer" required maxLength={120} />
        </Field>
        <Field label="Signed scope (PDF / photo)" htmlFor={`sc-file-${id}`}>
          <Input
            id={`sc-file-${id}`}
            name="file"
            type="file"
            accept="application/pdf,image/png,image/jpeg,image/webp"
            required
          />
        </Field>
      </div>
    </ProjectStep>
  );
}

export function ExecutionChecksForm({ id, qa, feedback }: { id: string; qa: boolean; feedback: boolean }) {
  return (
    <ProjectStep id={id} step="execution" label="Save">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox name="qaPassed" defaultChecked={qa} disabled={qa} /> Internal QA passed
      </label>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox name="feedbackLogged" defaultChecked={feedback} disabled={feedback} /> Client feedback logged and
        revisions agreed
      </label>
    </ProjectStep>
  );
}

export function AcceptanceForm({ id, today }: { id: string; today: string }) {
  return (
    <ProjectStep id={id} step="acceptance" label="Record client acceptance">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Accepted on" htmlFor={`acc-date-${id}`}>
          <Input id={`acc-date-${id}`} name="acceptedOn" type="date" defaultValue={today} max={today} required />
        </Field>
        <Field label="Accepted by (client)" htmlFor={`acc-who-${id}`}>
          <Input id={`acc-who-${id}`} name="acceptedBy" required maxLength={120} />
        </Field>
      </div>
    </ProjectStep>
  );
}

export function IssuesForm({ id }: { id: string }) {
  return <ProjectStep id={id} step="issues" label="Confirm every issue is closed or scheduled" />;
}

export function RenewalDecisionForm({ id }: { id: string }) {
  return (
    <ProjectStep id={id} step="renewal" label="Record the decision">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Decision" htmlFor={`rd-${id}`}>
          <Select id={`rd-${id}`} name="decision" defaultValue="renew">
            <option value="renew">Renew</option>
            <option value="upsell">Renew and upsell</option>
            <option value="end">End the service</option>
          </Select>
        </Field>
        <Field label="Reasoning" htmlFor={`rd-note-${id}`} className="sm:col-span-2">
          <Input id={`rd-note-${id}`} name="note" required maxLength={400} />
        </Field>
      </div>
    </ProjectStep>
  );
}

export function LessonForm({ id, sops }: { id: string; sops: Option[] }) {
  return (
    <ActionForm action={projectStepAction} resetOnSuccess aria-label="Add a lesson learned">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="step" value="lesson" />
      <Field label="Lesson" htmlFor={`ls-${id}`} hint="What would we do differently next time?">
        <Textarea id={`ls-${id}`} name="text" required className="min-h-16" />
      </Field>
      <Field
        label="Update an SOP?"
        htmlFor={`ls-sop-${id}`}
        hint="Its owner gets a review task when the project closes"
      >
        <Select id={`ls-sop-${id}`} name="sopId" defaultValue="">
          <Options items={sops} empty="No SOP" />
        </Select>
      </Field>
      <div>
        <SubmitButton variant="outline" size="sm">
          Add lesson
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function MemberForm({ id, users }: { id: string; users: Option[] }) {
  return (
    <ProjectStep id={id} step="member" label="Add to the team">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Person" htmlFor={`mem-${id}`}>
          <Select id={`mem-${id}`} name="userId" required defaultValue="">
            <Options items={users} empty="Choose" />
          </Select>
        </Field>
        <Field label="Role" htmlFor={`mem-role-${id}`}>
          <Input id={`mem-role-${id}`} name="role" defaultValue="member" maxLength={40} />
        </Field>
      </div>
    </ProjectStep>
  );
}

export function HandoverForm({
  id,
  values,
}: {
  id: string;
  values: {
    documentationUrl: string;
    trainingNotesUrl: string;
    supportContacts: string;
    renewalDate: string;
    credentials: { system: string; vaultReference: string }[];
  };
}) {
  const [rows, setRows] = useState(
    values.credentials.length ? values.credentials : [{ system: "", vaultReference: "" }],
  );
  return (
    <ActionForm action={handoverAction} aria-label="Handover pack">
      {(state) => (
        <>
          <input type="hidden" name="id" value={id} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Documentation (link)" htmlFor={`ho-doc-${id}`} error={fieldError(state, "documentationUrl")}>
              <Input id={`ho-doc-${id}`} name="documentationUrl" type="url" defaultValue={values.documentationUrl} />
            </Field>
            <Field
              label="Training notes (link)"
              htmlFor={`ho-train-${id}`}
              error={fieldError(state, "trainingNotesUrl")}
            >
              <Input id={`ho-train-${id}`} name="trainingNotesUrl" type="url" defaultValue={values.trainingNotesUrl} />
            </Field>
            <Field label="Support contacts" htmlFor={`ho-sup-${id}`}>
              <Input
                id={`ho-sup-${id}`}
                name="supportContacts"
                defaultValue={values.supportContacts}
                maxLength={1000}
              />
            </Field>
            <Field label="Renewal date" htmlFor={`ho-ren-${id}`}>
              <Input id={`ho-ren-${id}`} name="renewalDate" type="date" defaultValue={values.renewalDate} />
            </Field>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">
              Credential references — where each login lives in the vault, never the password (C-6)
            </legend>
            {rows.map((r, i) => (
              <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_2fr_auto]">
                <Input
                  aria-label="System"
                  name="credSystem"
                  placeholder="cPanel, domain registrar …"
                  value={r.system}
                  onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, system: e.target.value } : x)))}
                />
                <Input
                  aria-label="Vault reference"
                  name="credReference"
                  placeholder="1Password › Clients › … › cPanel"
                  value={r.vaultReference}
                  onChange={(e) =>
                    setRows((rs) => rs.map((x, j) => (j === i ? { ...x, vaultReference: e.target.value } : x)))
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                  disabled={rows.length === 1}
                  aria-label="Remove reference"
                >
                  ✕
                </Button>
              </div>
            ))}
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRows((rs) => [...rs, { system: "", vaultReference: "" }])}
              >
                Add reference
              </Button>
            </div>
          </fieldset>
          <div>
            <SubmitButton variant="outline">Save handover pack</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function MilestoneForm({ projectId, users, me }: { projectId: string; users: Option[]; me: string }) {
  return (
    <ActionForm action={milestoneAction} resetOnSuccess aria-label="Add a milestone">
      {(state) => (
        <>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="step" value="add" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Milestone" htmlFor={`ms-name-${projectId}`} className="lg:col-span-2">
              <Input id={`ms-name-${projectId}`} name="name" required maxLength={160} />
            </Field>
            <Field label="Stage" htmlFor={`ms-stage-${projectId}`}>
              <Select id={`ms-stage-${projectId}`} name="stage" defaultValue="execution">
                <option value="planning">Planning</option>
                <option value="execution">Execution</option>
                <option value="go_live">Go-live</option>
                <option value="support">Support</option>
                <option value="renewal">Renewal</option>
              </Select>
            </Field>
            <Field label="Due" htmlFor={`ms-due-${projectId}`}>
              <Input id={`ms-due-${projectId}`} name="dueDate" type="date" required />
            </Field>
            <Field label="Owner" htmlFor={`ms-owner-${projectId}`}>
              <Select id={`ms-owner-${projectId}`} name="ownerId" defaultValue={me}>
                <Options items={users} />
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="billable" /> Billable
            </label>
            <Field label="Amount" htmlFor={`ms-amt-${projectId}`} error={fieldError(state, "amount")}>
              <Input id={`ms-amt-${projectId}`} name="amount" inputMode="decimal" />
            </Field>
            <SubmitButton variant="outline" size="sm">
              Add milestone
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function MilestoneStep({
  projectId,
  id,
  step,
  label,
  withDate,
}: {
  projectId: string;
  id: string;
  step: "complete" | "reschedule";
  label: string;
  withDate?: boolean;
}) {
  return (
    <ActionForm action={milestoneAction} aria-label={label}>
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="step" value={step} />
      {withDate && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Field label="New date" htmlFor={`rs-${id}`}>
            <Input id={`rs-${id}`} name="dueDate" type="date" required />
          </Field>
          <Field label="Status update for the client" htmlFor={`rs-why-${id}`}>
            <Input id={`rs-why-${id}`} name="reason" required maxLength={300} />
          </Field>
        </div>
      )}
      <div>
        <SubmitButton variant={step === "complete" ? "outline" : "ghost"} size="sm">
          {label}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function OnboardingToggle({
  clientId,
  id,
  done,
  label,
  notes,
  isAccess,
}: {
  clientId: string;
  id: string;
  done: boolean;
  label: string;
  notes: string;
  isAccess: boolean;
}) {
  return (
    <ActionForm action={onboardingAction} aria-label={label}>
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="done" value={String(!done)} />
      {isAccess && !done && (
        <Field
          label="Where are the credentials kept?"
          htmlFor={`ob-${id}`}
          hint="A vault reference — never the password"
        >
          <Input id={`ob-${id}`} name="notes" defaultValue={notes} maxLength={300} />
        </Field>
      )}
      <div>
        <SubmitButton variant={done ? "ghost" : "outline"} size="sm">
          {done ? "Mark not done" : "Mark done"}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

const SCORES = [
  ["valueScore", "Value they get"],
  ["satisfactionScore", "Satisfaction"],
  ["usageScore", "Usage"],
  ["paymentScore", "Payment behaviour"],
] as const;

export function HealthCheckForm({ id }: { id: string }) {
  return (
    <ActionForm action={healthCheckAction} aria-label="Health check">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="step" value="complete" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {SCORES.map(([name, label]) => (
          <Field key={name} label={`${label} (1–5)`} htmlFor={`${name}-${id}`}>
            <Select id={`${name}-${id}`} name={name} defaultValue="3">
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Field label="Notes" htmlFor={`hc-notes-${id}`}>
          <Textarea id={`hc-notes-${id}`} name="notes" className="min-h-16" />
        </Field>
        <Field
          label="Upsell idea"
          htmlFor={`hc-upsell-${id}`}
          hint="e.g. “wants a mobile app” — becomes a CRM project in one click"
        >
          <Textarea id={`hc-upsell-${id}`} name="upsellNotes" className="min-h-16" />
        </Field>
      </div>
      <div>
        <SubmitButton size="sm">Save health check</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function UpsellButton({ id }: { id: string }) {
  return (
    <ActionForm action={healthCheckAction} aria-label="Create upsell project">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="step" value="upsell" />
      <div>
        <SubmitButton variant="outline" size="sm">
          Create upsell opportunity
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function EmailDraftForm({ draft }: { draft: { id: string; toEmail: string; subject: string; body: string } }) {
  return (
    <ActionForm action={emailDraftAction} aria-label="Email draft">
      {(state) => (
        <>
          <input type="hidden" name="id" value={draft.id} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="To" htmlFor={`ed-to-${draft.id}`} error={fieldError(state, "toEmail")}>
              <Input id={`ed-to-${draft.id}`} name="toEmail" type="email" defaultValue={draft.toEmail} required />
            </Field>
            <Field label="Subject" htmlFor={`ed-subj-${draft.id}`}>
              <Input id={`ed-subj-${draft.id}`} name="subject" defaultValue={draft.subject} required maxLength={200} />
            </Field>
          </div>
          <Field label="Message" htmlFor={`ed-body-${draft.id}`}>
            <Textarea id={`ed-body-${draft.id}`} name="body" defaultValue={draft.body} className="min-h-40" required />
          </Field>
          <div className="flex flex-wrap gap-2">
            <SubmitButton size="sm" name="step" value="send">
              Send
            </SubmitButton>
            <SubmitButton variant="outline" size="sm" name="step" value="save">
              Save draft
            </SubmitButton>
            <SubmitButton variant="ghost" size="sm" name="step" value="sent_manually">
              I sent it myself
            </SubmitButton>
            <SubmitButton variant="ghost" size="sm" name="step" value="discard">
              Discard
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function TicketForm({
  clients,
  projects,
  users,
}: {
  clients: Option[];
  projects: { id: string; name: string; clientId: string }[];
  users: Option[];
}) {
  const [clientId, setClientId] = useState("");
  return (
    <ActionForm action={ticketAction} resetOnSuccess aria-label="Log a ticket">
      {(state) => (
        <>
          <input type="hidden" name="step" value="create" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Client" htmlFor="tk-client" error={fieldError(state, "clientId")}>
              <Select
                id="tk-client"
                name="clientId"
                required
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              >
                <Options items={clients} empty="Choose" />
              </Select>
            </Field>
            <Field label="Delivery project" htmlFor="tk-project">
              <Select id="tk-project" name="projectId" defaultValue="">
                <Options items={projects.filter((p) => p.clientId === clientId)} empty="—" />
              </Select>
            </Field>
            <Field
              label="Priority"
              htmlFor="tk-priority"
              hint="SLA: urgent 4 h · high 1 day · normal 3 · low 5 (working)"
            >
              <Select id="tk-priority" name="priority" defaultValue="normal">
                <option value="urgent">Urgent</option>
                <option value="high">High</option>
                <option value="normal">Normal</option>
                <option value="low">Low</option>
              </Select>
            </Field>
            <Field label="Assign to" htmlFor="tk-assignee" hint="Default: the project's PM or the account manager">
              <Select id="tk-assignee" name="assigneeId" defaultValue="">
                <Options items={users} empty="Default" />
              </Select>
            </Field>
          </div>
          <Field label="Issue" htmlFor="tk-title">
            <Input id="tk-title" name="title" required maxLength={200} />
          </Field>
          <Field label="Details" htmlFor="tk-desc">
            <Textarea id="tk-desc" name="description" required />
          </Field>
          <div>
            <SubmitButton>Log ticket</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function TicketUpdateForm({
  ticket,
  users,
}: {
  ticket: {
    id: string;
    version: number;
    status: string;
    assigneeId: string;
    nextAction: string;
    nextActionDueAt: string;
  };
  users: Option[];
}) {
  const p = `tu-${ticket.id}`;
  return (
    <ActionForm action={ticketAction} aria-label="Update ticket">
      {(state) => (
        <>
          <input type="hidden" name="id" value={ticket.id} />
          <input type="hidden" name="version" value={ticket.version} />
          <input type="hidden" name="step" value="update" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Status" htmlFor={`${p}-status`}>
              <Select id={`${p}-status`} name="status" defaultValue={ticket.status}>
                <option value="open">Open</option>
                <option value="in_progress">In progress</option>
                <option value="waiting_client">Waiting for the client</option>
                <option value="resolved">Resolved</option>
                <option value="closed">Closed</option>
              </Select>
            </Field>
            <Field label="Assignee" htmlFor={`${p}-assignee`}>
              <Select id={`${p}-assignee`} name="assigneeId" defaultValue={ticket.assigneeId}>
                <Options items={users} />
              </Select>
            </Field>
            <Field label="Next action" htmlFor={`${p}-next`} error={fieldError(state, "nextAction")}>
              <Input id={`${p}-next`} name="nextAction" defaultValue={ticket.nextAction} maxLength={200} />
            </Field>
            <Field label="By" htmlFor={`${p}-due`}>
              <Input
                id={`${p}-due`}
                name="nextActionDueAt"
                type="datetime-local"
                defaultValue={ticket.nextActionDueAt}
              />
            </Field>
          </div>
          <Field label="Note" htmlFor={`${p}-note`}>
            <Input id={`${p}-note`} name="note" maxLength={500} />
          </Field>
          <div>
            <SubmitButton variant="outline" size="sm">
              Update
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function CancelDealForm({ dealId }: { dealId: string }) {
  return (
    <ActionForm action={cancelDealAction} aria-label="Cancel the deal">
      {(state) => (
        <>
          <input type="hidden" name="dealId" value={dealId} />
          <Field label="Why is the deal cancelled?" htmlFor={`cd-${dealId}`} error={fieldError(state, "reason")}>
            <Textarea id={`cd-${dealId}`} name="reason" required className="min-h-16" />
          </Field>
          <p className="text-xs text-muted-foreground">
            The delivery project is cancelled, unsent invoice drafts are discarded, issued invoices go to the Owner to
            void, and renewal drafts are cancelled (OPS-S9).
          </p>
          <div>
            <SubmitButton variant="destructive" size="sm">
              Cancel the deal
            </SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
