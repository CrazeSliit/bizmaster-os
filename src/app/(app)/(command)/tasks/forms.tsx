"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import {
  activateDraftAction,
  createReminderAction,
  createTaskAction,
  importAction,
  setStatusAction,
  toggleChecklistAction,
} from "./actions";

type Option = { id: string; name: string };

function UserOptions({ users }: { users: Option[] }) {
  return (
    <>
      {users.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name}
        </option>
      ))}
    </>
  );
}

export function NewTaskForm({ users, me, isOwner }: { users: Option[]; me: string; isOwner: boolean }) {
  return (
    <ActionForm action={createTaskAction} resetOnSuccess aria-label="New task">
      {(state) => (
        <>
          <Field
            label="Next action"
            htmlFor="task-title"
            hint="Write it as an action: “Call Nimal about the quote”"
            error={fieldError(state, "title")}
          >
            <Input id="task-title" name="title" required maxLength={200} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Owner" htmlFor="task-owner" error={fieldError(state, "ownerId")}>
              <Select id="task-owner" name="ownerId" defaultValue={me}>
                <UserOptions users={users} />
              </Select>
            </Field>
            <Field label="Due" htmlFor="task-due" error={fieldError(state, "dueAt")}>
              <Input id="task-due" name="dueAt" type="datetime-local" required />
            </Field>
            <Field label="Priority" htmlFor="task-priority">
              <Select id="task-priority" name="priority" defaultValue="normal">
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </Select>
            </Field>
            <Field label="Type" htmlFor="task-type">
              <Select id="task-type" name="type" defaultValue="daily">
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="strategic">Strategic</option>
                <option value="follow_up">Follow-up</option>
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Repeats" htmlFor="task-repeat">
              <Select id="task-repeat" name="recurrenceRule" defaultValue="">
                <option value="">Does not repeat</option>
                <option value="FREQ=DAILY">Every working day</option>
                <option value="FREQ=WEEKLY">Every week</option>
                <option value="FREQ=WEEKLY;INTERVAL=2">Every 2 weeks</option>
                <option value="FREQ=MONTHLY">Every month</option>
                <option value="FREQ=MONTHLY;INTERVAL=3">Every quarter</option>
              </Select>
            </Field>
            <Field label="Checklist (one item per line)" htmlFor="task-checklist">
              <Textarea id="task-checklist" name="checklist" className="min-h-16" />
            </Field>
          </div>
          <Field label="Notes" htmlFor="task-notes">
            <Textarea id="task-notes" name="notes" className="min-h-16" maxLength={5000} />
          </Field>
          {isOwner && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="isPrivate" /> Private — only Owners can see it (strategic items)
            </label>
          )}
          <div>
            <SubmitButton>Add task</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function StatusButtons({ id, version, status }: { id: string; version: number; status: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {status === "open" && (
        <ActionForm action={setStatusAction} showMessage={false} aria-label="Start">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="version" value={version} />
          <input type="hidden" name="status" value="in_progress" />
          <SubmitButton variant="outline" size="sm">
            Start
          </SubmitButton>
        </ActionForm>
      )}
      <ActionForm action={setStatusAction} aria-label="Mark done">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="status" value="done" />
        <SubmitButton size="sm">Done</SubmitButton>
      </ActionForm>
      <ActionForm action={setStatusAction} showMessage={false} aria-label="Cancel task">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="status" value="cancelled" />
        <SubmitButton variant="ghost" size="sm">
          Cancel
        </SubmitButton>
      </ActionForm>
    </div>
  );
}

export function ChecklistToggle({
  id,
  version,
  items,
  disabled,
}: {
  id: string;
  version: number;
  items: { text: string; done: boolean }[];
  disabled: boolean;
}) {
  return (
    <ul className="flex flex-col gap-1" aria-label="Checklist">
      {items.map((item, index) => (
        <li key={index}>
          <ActionForm action={toggleChecklistAction} showMessage={false} aria-label={`Toggle ${item.text}`}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="version" value={version} />
            <input type="hidden" name="index" value={index} />
            <button
              type="submit"
              disabled={disabled}
              className="flex min-h-9 items-center gap-2 text-left text-sm disabled:opacity-60"
              aria-pressed={item.done}
            >
              <span aria-hidden="true" className="flex size-5 items-center justify-center rounded border border-border">
                {item.done ? "✓" : ""}
              </span>
              <span className={item.done ? "text-muted-foreground line-through" : ""}>{item.text}</span>
            </button>
          </ActionForm>
        </li>
      ))}
    </ul>
  );
}

export function ActivateDraftForm({
  id,
  version,
  users,
  ownerId,
}: {
  id: string;
  version: number;
  users: Option[];
  ownerId: string | null;
}) {
  return (
    <ActionForm action={activateDraftAction} aria-label="Activate draft">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Owner" htmlFor={`draft-owner-${id}`}>
          <Select id={`draft-owner-${id}`} name="ownerId" defaultValue={ownerId ?? ""} required>
            <UserOptions users={users} />
          </Select>
        </Field>
        <Field label="Due" htmlFor={`draft-due-${id}`}>
          <Input id={`draft-due-${id}`} name="dueAt" type="datetime-local" required />
        </Field>
        <div className="flex items-end">
          <SubmitButton size="sm">Activate</SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}

export function ReminderForm() {
  return (
    <ActionForm action={createReminderAction} resetOnSuccess aria-label="New reminder">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Remind me to" htmlFor="rem-title">
          <Input id="rem-title" name="title" required maxLength={200} />
        </Field>
        <Field label="When" htmlFor="rem-at">
          <Input id="rem-at" name="remindAt" type="datetime-local" required />
        </Field>
      </div>
      <div>
        <SubmitButton variant="outline" size="sm">
          Set reminder
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

export function ImportForm() {
  return (
    <ActionForm action={importAction} resetOnSuccess aria-label="Import from Takeout">
      <Field label="Takeout .json files" htmlFor="import-files">
        <Input
          id="import-files"
          name="files"
          type="file"
          accept="application/json,.json"
          multiple
          required
          className="py-2"
        />
      </Field>
      <div>
        <SubmitButton variant="outline" size="sm" pendingLabel="Importing…">
          Import as drafts
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
