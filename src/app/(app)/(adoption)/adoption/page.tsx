import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { MATURITY, adoptionOverview, usageByUser } from "@/server/services/adoption";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout, StatusBadge } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import { formatDate, formatDateTime } from "@/lib/dates";
import { AdoptionStep, FeedbackForm, ToolForm } from "./forms";

export const metadata: Metadata = { title: getRoute("adoption.home").route.label };

const GROUPS: { key: string; label: string }[] = [
  { key: "decide_now", label: "Decide now" },
  { key: "start_this_week", label: "Start this week" },
  { key: "review_day_90", label: "Review at day 90" },
  { key: "week1", label: "First 30 days — week 1" },
  { key: "week2", label: "Week 2" },
  { key: "week3", label: "Week 3" },
  { key: "week4", label: "Week 4" },
];

export default async function AdoptionPage() {
  const actor = await requirePage("app", "adoption.home");
  const full = actor.access.adoption === "full";
  const [o, usage] = await Promise.all([adoptionOverview(actor), full ? usageByUser(actor) : Promise.resolve([])]);
  const { route } = getRoute("adoption.home");
  const m = o.maturity;

  return (
    <>
      <PageHeader eyebrow="Adoption · Ch.12–14" title={route.label} description={route.purpose} icon="rocket" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Card>
          <CardHeader
            title={`Maturity: level ${m.level} — ${m.name}`}
            description="Worked out from the data, not ticked by hand. Target: level 4 within about six months (ADP-01)."
          />
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5" aria-label="Maturity path">
            {MATURITY.map((name, i) => (
              <li
                key={name}
                aria-current={i + 1 === m.level ? "step" : undefined}
                className={cn(
                  "rounded-xl border p-3 text-sm",
                  i + 1 === m.level
                    ? "border-primary bg-accent-soft font-medium"
                    : i + 1 < m.level
                      ? "border-border"
                      : "border-border text-muted-foreground",
                )}
              >
                <span className="block text-xs text-muted-foreground">Level {i + 1}</span>
                {name}
              </li>
            ))}
          </ol>
          <ul className="mt-4 grid grid-cols-1 gap-1 text-xs text-muted-foreground sm:grid-cols-2">
            <li>{m.facts.tools ? "✓" : "○"} Tool-based: the team works in the system</li>
            <li>
              {m.facts.process ? "✓" : "○"} Process-based: renewals register, a published SOP, ≥ 90% of deals with a
              next action
            </li>
            <li>{m.facts.automated ? "✓" : "○"} Automated: ≥ 6 system rules on and running for 30 days</li>
            <li>
              {m.facts.insight ? "✓" : "○"} Insight-driven: a clean quarter of system health and its monthly packs
            </li>
          </ul>
          {m.skipping && (
            <Callout tone="warning" className="mt-4" title="Skipping levels">
              Review packs are running before the processes are in place — numbers built on missing data mislead. Finish
              level 3 first.
            </Callout>
          )}
        </Card>

        <Card>
          <CardHeader title="90-day success measures" description="ADP-08" />
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {o.measures.map((x) => (
              <li key={x.label} className="rounded-xl border border-border p-3 text-sm">
                <span className="block text-xs text-muted-foreground">{x.label}</span>
                <span className="block text-lg font-semibold tabular-nums">{x.value}</span>
                <StatusBadge tone={x.ok === null ? "neutral" : x.ok ? "success" : "warning"}>Goal {x.goal}</StatusBadge>
              </li>
            ))}
          </ul>
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {GROUPS.map((g) => {
            const items = o.items.filter((i) => i.group === g.key);
            if (!items.length) return null;
            return (
              <Card key={g.key}>
                <CardHeader
                  title={g.label}
                  description={`${items.filter((i) => i.done).length} of ${items.length} done`}
                />
                <ul className="flex flex-col gap-3 text-sm">
                  {items.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <StatusBadge tone={i.done ? "success" : i.detected ? "info" : "neutral"}>
                          {i.done ? "Done" : i.detected ? "Looks done" : "To do"}
                        </StatusBadge>
                        {i.label}
                        {i.owner && <span className="text-xs text-muted-foreground">· {i.owner}</span>}
                        {i.doneAt && <span className="text-xs text-muted-foreground">· {formatDate(i.doneAt)}</span>}
                      </span>
                      {full && (
                        <AdoptionStep
                          step="checklist"
                          label={i.done ? "Undo" : "Mark done"}
                          variant="ghost"
                          hidden={{ id: i.id, done: String(!i.done) }}
                          showMessage={false}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>

        <Card>
          <CardHeader
            title="Tool inventory"
            description="Every external tool has an owner, a reason, the data it holds and its system-of-record category; new tools need the Owner's approval (ADP-06)"
          />
          {o.tools.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No tools listed yet — start with WhatsApp, Gmail, Drive and the accounting software.
            </p>
          ) : (
            <TableWrap label="Tools">
              <thead>
                <tr>
                  <th className={th}>Tool</th>
                  <th className={th}>Holds</th>
                  <th className={th}>Owner</th>
                  <th className={th}>Status</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {o.tools.map((t) => (
                  <tr key={t.id}>
                    <td className={td}>
                      {t.name}
                      <span className="block text-xs text-muted-foreground">{t.reason}</span>
                    </td>
                    <td className={td}>
                      {t.dataStored}
                      <span className="block text-xs text-muted-foreground">{t.sorCategory}</span>
                    </td>
                    <td className={td}>{t.owner.name}</td>
                    <td className={td}>
                      <StatusBadge
                        tone={t.status === "in_use" ? "success" : t.status === "requested" ? "info" : "neutral"}
                      >
                        {t.status.replace("_", " ")}
                      </StatusBadge>
                    </td>
                    <td className={td}>
                      {full && t.status === "in_use" && (
                        <AdoptionStep step="retire_tool" label="Retire" variant="ghost" hidden={{ id: t.id }} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          <Disclosure title="Add or request a tool" icon="plus" className="mt-4">
            <ToolForm users={o.owners} me={actor.userId} canRecord={full} />
          </Disclosure>
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Feedback" description="Tell the system owner what slows you down (ADP-07)" />
            <FeedbackForm />
            {o.feedback.length > 0 && (
              <ul className="mt-5 flex flex-col gap-2 text-sm">
                {o.feedback.map((f) => (
                  <li key={f.id} className="border-l-2 border-border pl-3">
                    {f.message}
                    <span className="block text-xs text-muted-foreground">
                      {formatDateTime(f.createdAt)}
                      {f.rating ? ` · ${f.rating}/5` : ""}
                      {f.userId ? "" : " · anonymous"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {full && (
            <Card>
              <CardHeader
                title="Usage, last 30 days"
                description="Spot who still works in chats and spreadsheets (low adoption risk)"
              />
              <TableWrap label="Usage per person">
                <thead>
                  <tr>
                    <th className={th}>Person</th>
                    <th className={th}>Sign-ins</th>
                    <th className={th}>Records created</th>
                    <th className={th}>Tasks closed</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.map((u) => (
                    <tr key={u.id}>
                      <td className={td}>
                        {u.name}
                        <span className="block text-xs text-muted-foreground">
                          {u.lastLoginAt ? `last ${formatDate(u.lastLoginAt)}` : "never signed in"}
                        </span>
                      </td>
                      <td className={`${td} tabular-nums`}>{u.logins}</td>
                      <td className={`${td} tabular-nums`}>{u.created}</td>
                      <td className={`${td} tabular-nums`}>{u.tasksClosed}</td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
