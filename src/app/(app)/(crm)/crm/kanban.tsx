"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type DragEvent } from "react";
import type { MissingItem } from "@/lib/crm";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select } from "@/components/ui/form";
import { Callout, StatusBadge, type Tone } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import { moveStageAction, updateOpportunityAction } from "./actions";

export interface KanbanCard {
  id: string;
  number: string;
  title: string;
  company: string;
  owner: string;
  stage: string;
  version: number;
  value: string | null;
  nextAction: string | null;
  nextDue: string | null;
  timer: { label: string; tone: Tone } | null;
  isClient: boolean;
}

interface Blocked {
  card: KanbanCard;
  target: string;
  missing: MissingItem[];
}

const QUAL_KEYS = ["need", "budget", "decisionMaker", "timeline"];
const REQ_KEYS = ["potentialValue", "expectedCloseDate"];

export function Kanban({
  columns,
  cards,
  canEdit,
}: {
  columns: { stage: string; label: string }[];
  cards: KanbanCard[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [message, setMessage] = useState<{ tone: Tone; text: string } | null>(null);

  const move = (card: KanbanCard, stage: string) => {
    if (card.stage === stage) return;
    const fd = new FormData();
    fd.set("id", card.id);
    fd.set("stage", stage);
    fd.set("version", String(card.version));
    startTransition(async () => {
      const res = await moveStageAction(null, fd);
      const data = res.data as { blocked?: boolean; missing?: MissingItem[] } | undefined;
      if (res.ok && data?.blocked) {
        setBlocked({ card, target: stage, missing: data.missing ?? [] });
        return;
      }
      setMessage(
        res.ok
          ? { tone: "success", text: `${card.company}: ${res.message}` }
          : { tone: "danger", text: res.error ?? "Could not move it." },
      );
      router.refresh();
    });
  };

  const onDrop = (e: DragEvent, stage: string) => {
    e.preventDefault();
    setOver(null);
    const card = cards.find((c) => c.id === (dragId ?? e.dataTransfer.getData("text/plain")));
    setDragId(null);
    if (card && canEdit) move(card, stage);
  };

  return (
    <div className="flex flex-col gap-3">
      {message && (
        <Callout tone={message.tone} role={message.tone === "danger" ? "alert" : "status"}>
          {message.text}
        </Callout>
      )}
      <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6 lg:-mx-10 lg:px-10" aria-busy={pending}>
        <ol
          className="grid gap-3"
          style={{
            gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
            minWidth: `${columns.length * 11}rem`,
          }}
          aria-label="Pipeline stages"
        >
          {columns.map((col) => {
            const list = cards.filter((c) => c.stage === col.stage);
            return (
              <li
                key={col.stage}
                onDragOver={(e) => {
                  if (!canEdit) return;
                  e.preventDefault();
                  setOver(col.stage);
                }}
                onDragLeave={() => setOver((o) => (o === col.stage ? null : o))}
                onDrop={(e) => onDrop(e, col.stage)}
                className={cn(
                  "flex min-h-64 flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2",
                  over === col.stage && "ring-2 ring-ring",
                )}
                aria-label={`${col.label}: ${list.length}`}
              >
                <h2 className="flex items-center justify-between px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {col.label}
                  <span className="rounded-full bg-card px-2 tabular-nums">{list.length}</span>
                </h2>
                <ul className="flex flex-col gap-2">
                  {list.map((c) => (
                    <li
                      key={c.id}
                      draggable={canEdit}
                      onDragStart={(e) => {
                        setDragId(c.id);
                        e.dataTransfer.setData("text/plain", c.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      className={cn(
                        "flex flex-col gap-1.5 rounded-xl border border-l-4 border-border border-l-module-crm bg-card p-3 text-sm",
                        canEdit && "cursor-grab",
                        dragId === c.id && "opacity-60",
                      )}
                    >
                      <Link href={`/crm/opportunities/${c.id}`} className="font-medium hover:underline">
                        {c.company}
                      </Link>
                      <span className="line-clamp-2 text-xs text-muted-foreground">{c.title}</span>
                      {c.value && <span className="text-xs font-medium tabular-nums">{c.value}</span>}
                      <span className="text-xs text-muted-foreground">
                        {c.owner}
                        {c.isClient ? " · client" : ""}
                      </span>
                      {c.timer && <StatusBadge tone={c.timer.tone}>{c.timer.label}</StatusBadge>}
                      {c.nextAction && (
                        <span className="text-xs">
                          → {c.nextAction}
                          {c.nextDue ? <span className="text-muted-foreground"> · {c.nextDue}</span> : null}
                        </span>
                      )}
                      {canEdit && (
                        <label className="mt-1 flex items-center gap-1 text-xs">
                          <span className="sr-only">Move {c.company} to</span>
                          <Select
                            className="h-9 text-xs"
                            value=""
                            onChange={(e) => e.target.value && move(c, e.target.value)}
                            disabled={pending}
                            aria-label={`Move ${c.company} to stage`}
                          >
                            <option value="">Move to…</option>
                            {columns
                              .filter((x) => x.stage !== c.stage)
                              .map((x) => (
                                <option key={x.stage} value={x.stage}>
                                  {x.label}
                                </option>
                              ))}
                          </Select>
                        </label>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ol>
      </div>
      {blocked && (
        <MissingDialog
          blocked={blocked}
          onClose={() => setBlocked(null)}
          onRetry={(card) => move(card, blocked.target)}
        />
      )}
    </div>
  );
}

/** CRM-S3: the move was blocked — show what is missing and let the user fill it in place. */
function MissingDialog({
  blocked,
  onClose,
  onRetry,
}: {
  blocked: Blocked;
  onClose: () => void;
  onRetry: (card: KanbanCard) => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const keys = blocked.missing.map((m) => m.key);
  const needsQual = keys.some((k) => QUAL_KEYS.includes(k));
  const needsReq = keys.some((k) => REQ_KEYS.includes(k));
  const fillable = needsQual || needsReq;

  const submit = (form: HTMLFormElement) => {
    const fd = new FormData(form);
    fd.set("id", blocked.card.id);
    fd.set("version", String(blocked.card.version));
    if (needsQual) fd.set("qualification", "1");
    startTransition(async () => {
      const res = await updateOpportunityAction(null, fd);
      if (!res.ok) {
        setError(res.error ?? "Could not save.");
        return;
      }
      onClose();
      router.refresh();
      onRetry({ ...blocked.card, version: blocked.card.version + 1 });
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto px-4 pt-[8vh] pb-8"
      role="dialog"
      aria-modal="true"
      aria-labelledby="missing-title"
    >
      <button type="button" className="fixed inset-0 bg-foreground/40" aria-label="Close" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-xl border border-border bg-popover p-5 text-popover-foreground">
        <h2 id="missing-title" className="text-lg font-semibold">
          {blocked.card.company}: not ready to move yet
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">The stage exit criteria aren&apos;t met (CRM-EXIT):</p>
        <ul className="mt-3 flex list-disc flex-col gap-1 pl-5 text-sm">
          {blocked.missing.map((m) => (
            <li key={m.key}>{m.message}</li>
          ))}
        </ul>
        {fillable ? (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              submit(e.currentTarget);
            }}
          >
            {needsQual &&
              (
                [
                  ["need", "Need"],
                  ["budget", "Budget"],
                  ["decisionMaker", "Decision-maker"],
                  ["timeline", "Timeline"],
                ] as const
              )
                // Only the answers that are missing; the ones already saved are left as they are.
                .filter(([k]) => keys.includes(k))
                .map(([k, label]) => (
                  <div key={k} className="flex flex-col gap-1">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <Checkbox name={`${k}Known`} defaultChecked /> {label} known
                    </label>
                    <Input
                      name={`${k}Text`}
                      aria-label={`${label} details`}
                      placeholder={`${label} details`}
                      required
                    />
                  </div>
                ))}
            {needsReq && (
              // Only what is missing: an empty box for a field that is already filled would wipe it.
              <div className="grid grid-cols-2 gap-3">
                {keys.includes("potentialValue") && (
                  <Field label="Potential value (LKR)" htmlFor="m-val">
                    <Input id="m-val" name="potentialValue" inputMode="decimal" required />
                  </Field>
                )}
                {keys.includes("expectedCloseDate") && (
                  <Field label="Expected close" htmlFor="m-close">
                    <Input id="m-close" name="expectedCloseDate" type="date" required />
                  </Field>
                )}
              </div>
            )}
            {error && (
              <Callout tone="danger" role="alert">
                {error}
              </Callout>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save and move"}
              </Button>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href={`/crm/opportunities/${blocked.card.id}`}
              className="inline-flex h-11 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
            >
              Open the project
            </Link>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
