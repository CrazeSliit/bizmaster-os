"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { changeRolesAction, inviteUserAction, temporaryPasswordAction, userStatusAction } from "../actions";

interface RoleOption {
  key: string;
  name: string;
  isAdmin: boolean;
}

function RolePicker({
  roles,
  isOwner,
  selected,
  idPrefix,
}: {
  roles: RoleOption[];
  isOwner: boolean;
  selected: string[];
  idPrefix: string;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">Roles</legend>
      <div className="flex flex-wrap gap-2">
        {roles.map((r) => {
          const locked = r.isAdmin && !isOwner;
          return (
            <label
              key={r.key}
              htmlFor={`${idPrefix}-${r.key}`}
              className="flex min-h-11 items-center gap-2 rounded-xl border border-border px-3 text-sm has-[:checked]:bg-accent-soft has-[:disabled]:opacity-60"
            >
              <Checkbox
                id={`${idPrefix}-${r.key}`}
                name="roleKeys"
                value={r.key}
                defaultChecked={selected.includes(r.key)}
                disabled={locked}
              />
              {r.name}
            </label>
          );
        })}
      </div>
      {!isOwner && <p className="mt-1 text-xs text-muted-foreground">Only an Owner can grant Owner or Admin roles.</p>}
    </fieldset>
  );
}

export function InviteForm({ roles, isOwner }: { roles: RoleOption[]; isOwner: boolean }) {
  return (
    <ActionForm action={inviteUserAction} resetOnSuccess aria-label="Invite a person">
      {(state) => (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="inv-name">
              <Input id="inv-name" name="name" required maxLength={120} autoComplete="off" />
            </Field>
            <Field label="Work email" htmlFor="inv-email">
              <Input id="inv-email" name="email" type="email" required autoComplete="off" />
            </Field>
          </div>
          <RolePicker roles={roles} isOwner={isOwner} selected={[]} idPrefix="inv" />
          <Field
            label="Temporary password (optional)"
            htmlFor="inv-pw"
            hint="Leave empty for Google sign-in only. At least 12 characters; they must change it."
            error={fieldError(state, "temporaryPassword")}
          >
            <Input id="inv-pw" name="temporaryPassword" type="password" autoComplete="new-password" />
          </Field>
          <div>
            <SubmitButton pendingLabel="Inviting…">Invite</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function UserActions({
  user,
  roles,
  isOwner,
}: {
  user: { id: string; version: number; status: string; roleKeys: string[]; locked: boolean; name: string };
  roles: RoleOption[];
  isOwner: boolean;
}) {
  const [panel, setPanel] = useState<"roles" | "password" | null>(null);
  const op = (value: string, label: string, variant: "outline" | "ghost" | "destructive" = "outline") => (
    <ActionForm action={userStatusAction} aria-label={`${label}: ${user.name}`}>
      <input type="hidden" name="userId" value={user.id} />
      <input type="hidden" name="version" value={user.version} />
      <input type="hidden" name="op" value={value} />
      <SubmitButton variant={variant} size="sm" pendingLabel="Working…">
        {label}
      </SubmitButton>
    </ActionForm>
  );

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-start gap-2">
        {isOwner && (
          <Button
            variant="outline"
            size="sm"
            aria-expanded={panel === "roles"}
            onClick={() => setPanel(panel === "roles" ? null : "roles")}
          >
            Change roles
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          aria-expanded={panel === "password"}
          onClick={() => setPanel(panel === "password" ? null : "password")}
        >
          Temporary password
        </Button>
        {user.locked && op("unlock", "Unlock")}
        {op("reset2fa", "Reset 2FA")}
        {op("revoke", "Sign out everywhere")}
        {user.status === "active" ? op("deactivate", "Deactivate", "destructive") : op("reactivate", "Reactivate")}
      </div>
      {panel === "roles" && (
        <ActionForm action={changeRolesAction} aria-label={`Change roles: ${user.name}`}>
          <input type="hidden" name="userId" value={user.id} />
          <input type="hidden" name="version" value={user.version} />
          <RolePicker roles={roles} isOwner={isOwner} selected={user.roleKeys} idPrefix={`roles-${user.id}`} />
          <div>
            <SubmitButton pendingLabel="Saving…">Save roles</SubmitButton>
          </div>
        </ActionForm>
      )}
      {panel === "password" && (
        <ActionForm action={temporaryPasswordAction} resetOnSuccess aria-label={`Temporary password: ${user.name}`}>
          {(state) => (
            <>
              <input type="hidden" name="userId" value={user.id} />
              <Field
                label="Temporary password"
                htmlFor={`pw-${user.id}`}
                hint="They must change it at next sign-in. Their sessions end now."
                error={fieldError(state, "password")}
              >
                <Input
                  id={`pw-${user.id}`}
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                />
              </Field>
              <div>
                <SubmitButton pendingLabel="Saving…">Set temporary password</SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      )}
    </div>
  );
}
