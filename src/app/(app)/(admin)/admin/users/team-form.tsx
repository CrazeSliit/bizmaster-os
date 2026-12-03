"use client";

import { ActionForm, SubmitButton, fieldError } from "@/components/shared/action-form";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { saveSalesTeamAction } from "../actions";

interface Team {
  id: string;
  name: string;
  leadId: string | null;
  active: boolean;
  version: number;
  memberIds: string[];
}

export function SalesTeamForm({
  team,
  people,
  teams,
}: {
  team?: Team;
  people: { id: string; name: string; salesTeamId: string | null }[];
  teams: { id: string; name: string }[];
}) {
  const id = team?.id ?? "new";
  const teamName = (teamId: string | null) => teams.find((t) => t.id === teamId)?.name;
  return (
    <ActionForm
      action={saveSalesTeamAction}
      resetOnSuccess={!team}
      aria-label={team ? `Edit ${team.name}` : "New sales team"}
      className="rounded-xl border border-border p-4"
    >
      {(state) => (
        <>
          <h3 className="text-sm font-semibold">{team ? team.name : "New sales team"}</h3>
          {team && <input type="hidden" name="id" value={team.id} />}
          {team && <input type="hidden" name="version" value={team.version} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor={`${id}-name`} error={fieldError(state, "name")}>
              <Input id={`${id}-name`} name="name" required maxLength={80} defaultValue={team?.name ?? ""} />
            </Field>
            <Field
              label="Team lead"
              htmlFor={`${id}-lead`}
              hint="Joins the team and sees its figures"
              error={fieldError(state, "leadId")}
            >
              <Select id={`${id}-lead`} name="leadId" required defaultValue={team?.leadId ?? ""}>
                <option value="">Choose…</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Members</legend>
            <div className="flex flex-wrap gap-2">
              {people.map((p) => {
                const other = p.salesTeamId && p.salesTeamId !== team?.id ? teamName(p.salesTeamId) : undefined;
                return (
                  <label
                    key={p.id}
                    htmlFor={`${id}-${p.id}`}
                    className="flex min-h-11 items-center gap-2 rounded-xl border border-border px-3 text-sm has-[:checked]:bg-accent-soft"
                  >
                    <Checkbox
                      id={`${id}-${p.id}`}
                      name="memberIds"
                      value={p.id}
                      defaultChecked={team?.memberIds.includes(p.id) ?? false}
                    />
                    {p.name}
                    {other && <span className="text-xs text-muted-foreground">(in {other})</span>}
                  </label>
                );
              })}
            </div>
            {fieldError(state, "memberIds") && <p className="mt-1 text-xs">{fieldError(state, "memberIds")}</p>}
          </fieldset>
          {team && (
            <label htmlFor={`${id}-active`} className="flex min-h-11 items-center gap-2 text-sm">
              <Checkbox id={`${id}-active`} name="active" defaultChecked={team.active} />
              Active (closing a team removes its members and its lead&apos;s access)
            </label>
          )}
          <div>
            <SubmitButton variant={team ? "outline" : undefined}>{team ? "Save team" : "Create team"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
