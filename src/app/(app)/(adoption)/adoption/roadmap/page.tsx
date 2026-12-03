import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { rollout } from "@/server/services/adoption";
import { PageHeader } from "@/components/shared/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Callout, StatusBadge } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/dates";
import { AdoptionStep } from "../forms";

export const metadata: Metadata = { title: getRoute("adoption.roadmap").route.label };

const WEEKS = 16;

/** ADP-04: the 16-week plan as a Gantt, each phase with its deliverables. */
export default async function RoadmapPage() {
  const actor = await requirePage("app", "adoption.roadmap");
  const r = await rollout(actor);
  const { route } = getRoute("adoption.roadmap");
  const full = actor.access.adoption === "full";
  const d = (k: string | null) => (k ? formatDate(new Date(`${k}T12:00:00+05:30`)) : "");

  return (
    <>
      <PageHeader eyebrow="Adoption · Ch.15" title={route.label} description={route.purpose} icon="map" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {!r.start && <Callout tone="info">Set the date week 1 started to see the plan on the calendar.</Callout>}
        {full && (
          <AdoptionStep step="rollout_start" label="Save the start date">
            <Field label="Week 1 started on" htmlFor="ro-start">
              <Input
                id="ro-start"
                name="startDate"
                type="date"
                defaultValue={r.start ?? ""}
                required
                className="max-w-48"
              />
            </Field>
          </AdoptionStep>
        )}
        <Card>
          <CardHeader title="Plan" description={r.week ? `This is week ${r.week} of ${WEEKS}.` : "Weeks 1–16"} />
          <div className="overflow-x-auto">
            <div className="min-w-[640px]">
              <div className="grid grid-cols-[12rem_1fr] gap-2 text-[10px] text-muted-foreground">
                <span />
                <div
                  className="grid grid-cols-16 gap-px"
                  style={{ gridTemplateColumns: `repeat(${WEEKS}, minmax(0, 1fr))` }}
                >
                  {Array.from({ length: WEEKS }, (_, i) => (
                    <span
                      key={i}
                      className={cn("text-center tabular-nums", r.week === i + 1 && "font-semibold text-foreground")}
                    >
                      {i + 1}
                    </span>
                  ))}
                </div>
              </div>
              {r.phases.map((p) => (
                <div key={p.id} className="mt-2 grid grid-cols-[12rem_1fr] items-center gap-2 text-sm">
                  <span className="truncate" title={p.focus}>
                    {p.name}
                  </span>
                  <div
                    className="relative grid h-6 gap-px rounded-md bg-muted"
                    style={{ gridTemplateColumns: `repeat(${WEEKS}, minmax(0, 1fr))` }}
                    aria-label={`${p.name}: weeks ${p.weekStart}–${p.weekEnd}, ${p.done} of ${p.deliverables.length} deliverables done`}
                    role="img"
                  >
                    <span
                      className={cn(
                        "rounded-md",
                        p.done === p.deliverables.length ? "bg-status-success" : "bg-chart-pipeline",
                      )}
                      style={{ gridColumn: `${p.weekStart} / ${p.weekEnd + 1}` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {r.phases.map((p) => (
            <Card key={p.id}>
              <CardHeader
                title={p.name}
                description={`${p.focus} · weeks ${p.weekStart}–${p.weekEnd}${p.startsOn ? ` (${d(p.startsOn)} – ${d(p.endsOn)})` : ""}`}
              />
              <ul className="flex flex-col gap-2 text-sm">
                {p.deliverables.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <StatusBadge tone={x.done ? "success" : "neutral"}>{x.done ? "Done" : "To do"}</StatusBadge>
                      {x.label}
                    </span>
                    {full && (
                      <AdoptionStep
                        step="deliverable"
                        label={x.done ? "Undo" : "Mark done"}
                        variant="ghost"
                        hidden={{ id: x.id, done: String(!x.done) }}
                        showMessage={false}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      </div>
    </>
  );
}
