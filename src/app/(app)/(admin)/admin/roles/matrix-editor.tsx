"use client";

import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { cn } from "@/lib/utils";
import { saveMatrixAction } from "../actions";

type Level = "full" | "limited" | "none";

const NEXT: Record<Level, Level> = { full: "limited", limited: "none", none: "full" };
const LABEL: Record<Level, string> = { full: "Full", limited: "Limited", none: "No access" };

/** Full / half / empty circle — the blueprint's notation (11.2). Decorative; the label is in text. */
function LevelIcon({ level }: { level: Level }) {
  return (
    <svg viewBox="0 0 20 20" className="size-5" aria-hidden="true">
      <circle
        cx="10"
        cy="10"
        r="8"
        fill={level === "full" ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="2"
      />
      {level === "limited" && <path d="M10 2 a8 8 0 0 1 0 16 Z" fill="currentColor" />}
    </svg>
  );
}

export function MatrixEditor({
  matrix,
  roles,
  groups,
  editable,
}: {
  matrix: Record<string, Record<string, Level>>;
  roles: { key: string; name: string }[];
  groups: { title: string; areas: { key: string; label: string }[] }[];
  editable: boolean;
}) {
  const [cells, setCells] = useState(matrix);
  const changed = roles.some((r) =>
    groups.some((g) => g.areas.some((a) => cells[r.key][a.key] !== matrix[r.key][a.key])),
  );

  const cycle = (role: string, area: string) => {
    if (!editable || role === "owner") return;
    setCells((c) => ({ ...c, [role]: { ...c[role], [area]: NEXT[c[role][area]] } }));
  };

  return (
    <ActionForm action={saveMatrixAction} aria-label="Access matrix">
      {groups.map((g) => (
        <div key={g.title} className="-mx-5 overflow-x-auto px-5" role="region" aria-label={g.title} tabIndex={0}>
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <caption className="mb-2 text-left text-sm font-semibold">{g.title}</caption>
            <thead>
              <tr>
                <th className="border-b border-border px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase">
                  Role
                </th>
                {g.areas.map((a) => (
                  <th
                    key={a.key}
                    className="border-b border-border px-3 py-2 text-center text-xs font-semibold text-muted-foreground uppercase"
                  >
                    {a.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {roles.map((r) => (
                <tr key={r.key}>
                  <th scope="row" className="border-b border-border px-3 py-2 text-left font-medium">
                    {r.name}
                  </th>
                  {g.areas.map((a) => {
                    const level = cells[r.key][a.key];
                    const dirty = level !== matrix[r.key][a.key];
                    const locked = !editable || r.key === "owner";
                    return (
                      <td key={a.key} className="border-b border-border px-1 py-1 text-center">
                        <input type="hidden" name={`${r.key}.${a.key}`} value={level} />
                        <button
                          type="button"
                          onClick={() => cycle(r.key, a.key)}
                          disabled={locked}
                          aria-label={`${r.name} — ${a.label}: ${LABEL[level]}${locked ? "" : ". Click to change."}`}
                          title={LABEL[level]}
                          className={cn(
                            "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-primary dark:text-sidebar-accent-foreground",
                            !locked && "hover:bg-muted",
                            dirty && "bg-highlight-soft ring-1 ring-border",
                            level === "none" && "text-muted-foreground dark:text-muted-foreground",
                          )}
                        >
                          <LevelIcon level={level} />
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {editable && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton disabled={!changed} pendingLabel="Saving…">
            Save matrix
          </SubmitButton>
          <span className="text-xs text-muted-foreground">
            {changed
              ? "Unsaved changes are highlighted. Saving needs your authenticator code."
              : "Click a circle to change it. The Owner row is always Full."}
          </span>
        </div>
      )}
    </ActionForm>
  );
}
