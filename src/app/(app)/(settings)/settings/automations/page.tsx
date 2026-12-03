import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { deadLetters, listRuns, listRules } from "@/server/automation/engine";
import { FORBIDDEN_CALLS } from "@/server/automation/actions";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Callout, StatusBadge } from "@/components/ui/status";
import { formatDateTime } from "@/lib/dates";
import { GlobalSwitchForm, PreviewForm, ReplayForm, ThresholdForm, ToggleRuleForm } from "./forms";

export const metadata: Metadata = { title: getRoute("settings.automations").route.label };

export default async function AutomationsPage() {
  const actor = await requirePage("app", "settings.automations");
  const [{ global, rules, failed }, runs, dead] = await Promise.all([
    listRules(actor),
    listRuns(actor),
    deadLetters(actor),
  ]);
  const { route } = getRoute("settings.automations");
  const owner = actor.isOwner;

  return (
    <>
      <PageHeader
        eyebrow="Settings · Ch.09"
        title={route.label}
        description={route.purpose}
        icon="zap"
        accent="brand"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Card>
          <CardHeader
            title="What automations may and may not do"
            description="The whitelist is in the code, not a setting (AUT-E6)"
          />
          <div className="grid grid-cols-1 gap-4 text-sm lg:grid-cols-2">
            <div>
              <p className="font-medium">Safe to automate</p>
              <p className="text-muted-foreground">
                Reminders and tasks, status updates and notifications, recurring records and templates, escalation when
                something is overdue.
              </p>
            </div>
            <div>
              <p className="font-medium">Always a person</p>
              <p className="text-muted-foreground">
                Payments and refunds, salary changes, contractual commitments, pricing and discount exceptions. Blocked
                in the engine: {FORBIDDEN_CALLS.join(", ")}.
              </p>
            </div>
          </div>
        </Card>

        {!global && (
          <Callout tone="danger" role="alert" title="Every automation is stopped">
            The global kill switch is on — no reminders, escalations or onboarding run until an Owner starts them again.
          </Callout>
        )}
        {owner && (
          <div className="flex flex-wrap items-center gap-3">
            <GlobalSwitchForm enabled={global} />
            <p className="text-sm text-muted-foreground">
              Only the Owner switches rules and changes thresholds (AUT-E5). System rules can&apos;t be deleted.
            </p>
          </div>
        )}

        <div className="flex flex-col gap-4">
          {rules.map((r) => (
            <Card key={r.key} id={r.key}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="max-w-3xl">
                  <p className="font-semibold">
                    {r.key} · {r.name}
                  </p>
                  <p className="text-sm text-muted-foreground">{r.description}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Runs on:{" "}
                    {[...r.jobs.map((j) => `job ${j}`), ...r.events.map((e) => `event ${e}`)].join(" · ") || "—"}
                    {r.lastRunAt ? ` · last run ${formatDateTime(r.lastRunAt)}` : ""}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">Actions: {r.actions.join(" · ")}</p>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <StatusBadge tone={r.enabled && global ? "success" : "neutral"}>
                    {r.enabled ? (global ? "On" : "On (globally stopped)") : "Off"}
                  </StatusBadge>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    30 days: {r.runs30.success ?? 0} runs{r.runs30.failed ? ` · ${r.runs30.failed} failed` : ""}
                    {r.runs30.skipped ? ` · ${r.runs30.skipped} skipped` : ""}
                  </span>
                  {owner && <ToggleRuleForm ruleKey={r.key} enabled={r.enabled} />}
                </div>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                {r.thresholds.length > 0 && (
                  <div className="flex flex-col gap-2">
                    {r.thresholds.map((t) => (
                      <ThresholdForm
                        key={t.key}
                        ruleKey={r.key}
                        threshold={t.key}
                        label={t.label}
                        value={t.value}
                        canEdit={owner}
                      />
                    ))}
                  </div>
                )}
                <PreviewForm ruleKey={r.key} />
              </div>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader
            title="Run log"
            description="What each rule did (AUT-E3) — event rules are also listed on the record they touched"
          />
          {runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No runs yet — the worker logs a run whenever a rule does something.
            </p>
          ) : (
            <TableWrap label="Automation runs">
              <thead>
                <tr>
                  <th className={th}>When</th>
                  <th className={th}>Rule</th>
                  <th className={th}>Status</th>
                  <th className={th}>What happened</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td className={`${td} whitespace-nowrap`}>{formatDateTime(run.createdAt)}</td>
                    <td className={td}>{run.rule.key}</td>
                    <td className={td}>
                      <StatusBadge
                        tone={run.status === "success" ? "success" : run.status === "failed" ? "danger" : "neutral"}
                      >
                        {run.status}
                      </StatusBadge>
                    </td>
                    <td className={`${td} text-xs text-muted-foreground`}>
                      {run.error ??
                        (Array.isArray(run.actionsTaken)
                          ? (run.actionsTaken as string[]).join(", ")
                          : Object.entries((run.actionsTaken ?? {}) as Record<string, unknown>)
                              .map(([k, v]) => `${k}: ${String(v)}`)
                              .join(", "))}
                      {run.entityType ? ` · ${run.entityType}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Card>

        <Disclosure
          title={`Dead letters (${dead.length}) and failed runs (${failed.length})`}
          icon="chevron"
          defaultOpen={dead.length > 0}
        >
          <p className="mb-3 text-sm text-muted-foreground">
            Events that failed after every retry with backoff are parked here (AUT-E1). Fix the cause, then retry.
          </p>
          {dead.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing parked.</p>
          ) : (
            <ul className="flex flex-col gap-3 text-sm">
              {dead.map((d) => (
                <li
                  key={d.id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border p-3"
                >
                  <span>
                    {d.type} · {d.entityType} {d.entityId}
                    <span className="block text-xs text-muted-foreground">
                      {d.attempts} attempts · parked {d.deadAt ? formatDateTime(d.deadAt) : ""} · {d.lastError}
                    </span>
                  </span>
                  {actor.access.admin === "full" && <ReplayForm eventId={d.id} />}
                </li>
              ))}
            </ul>
          )}
        </Disclosure>
      </div>
    </>
  );
}
