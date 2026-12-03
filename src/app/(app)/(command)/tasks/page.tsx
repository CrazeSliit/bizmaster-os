import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { loadCalendar } from "@/server/services/calendar";
import { TASK_TYPE_LABELS, dueDateWarning, listMyReminders, listTasks, type TaskView } from "@/server/services/tasks";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader } from "@/components/ui/card";
import { StatusBadge, dueTone } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { ActivateDraftForm, ChecklistToggle, ImportForm, NewTaskForm, ReminderForm, StatusButtons } from "./forms";

export const metadata: Metadata = { title: getRoute("command.tasks").route.label };

const PRIORITY_TONE = { low: "neutral", normal: "info", high: "warning", urgent: "danger" } as const;

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; focus?: string }>;
}) {
  const actor = await requirePage("app", "command.tasks");
  const sp = await searchParams;
  const canTeam = actor.isOwner || actor.roleKeys.includes("admin_ops");
  const views: { key: TaskView; label: string }[] = [
    { key: "mine", label: "My open tasks" },
    { key: "delegated", label: "Delegated by me" },
    ...(canTeam ? [{ key: "team" as const, label: "Team" }] : []),
    { key: "drafts", label: "Drafts to activate" },
    { key: "done", label: "Done" },
  ];
  const view = (views.find((v) => v.key === sp.view)?.key ?? "mine") as TaskView;
  const [tasks, users, reminders, cal] = await Promise.all([
    listTasks(actor, view, { q: sp.q }),
    activeUserOptions(actor),
    listMyReminders(actor),
    loadCalendar(),
  ]);
  const { route } = getRoute("command.tasks");
  const now = new Date();

  return (
    <>
      <PageHeader
        eyebrow="Command Centre · Ch.02"
        title={route.label}
        description={route.purpose}
        icon="list-checks"
        accent="management"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Disclosure title="New task" defaultOpen={tasks.length === 0 && view === "mine"}>
          <NewTaskForm users={users} me={actor.userId} isOwner={actor.isOwner} />
        </Disclosure>

        <LinkTabs
          label="Task views"
          current={view}
          items={views.map((v) => ({ key: v.key, label: v.label, href: `/tasks?view=${v.key}` }))}
        />

        {tasks.length === 0 ? (
          <EmptyState
            icon="list-checks"
            title={view === "mine" ? route.emptyState.title : "Nothing here."}
            nextAction={route.emptyState.nextAction}
          />
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Tasks">
            {tasks.map((t) => {
              const warning =
                t.dueAt && (t.status === "open" || t.status === "in_progress") ? dueDateWarning(t.dueAt, cal) : null;
              const checklist = (t.checklist as { text: string; done: boolean }[]) ?? [];
              return (
                <li key={t.id}>
                  <Card
                    className={cn(
                      "flex flex-col gap-3 border-l-4",
                      sp.focus === t.id ? "border-l-primary" : "border-l-border",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p
                          className={cn(
                            "font-medium",
                            (t.status === "done" || t.status === "cancelled") && "text-muted-foreground line-through",
                          )}
                        >
                          {t.title}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {TASK_TYPE_LABELS[t.type]} · {t.owner?.name ?? "no owner yet"}
                          {t.delegatedBy && t.delegatedBy.id !== t.owner?.id ? ` · from ${t.delegatedBy.name}` : ""}
                          {t.recurrenceRule ? ` · repeats (${t.recurrenceRule.toLowerCase()})` : ""}
                          {t._count.subtasks
                            ? ` · ${t._count.subtasks} open subtask${t._count.subtasks === 1 ? "" : "s"}`
                            : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {t.isPrivate && <Badge variant="outline">Private</Badge>}
                        {t.source !== "manual" && <Badge variant="outline">{t.source.replace(/_/g, " ")}</Badge>}
                        <StatusBadge tone={PRIORITY_TONE[t.priority]}>{t.priority}</StatusBadge>
                        {t.dueAt && (
                          <StatusBadge tone={t.status === "done" ? "success" : dueTone(t.dueAt, now)}>
                            {formatDateTime(t.dueAt)}
                          </StatusBadge>
                        )}
                      </div>
                    </div>
                    {warning && <p className="text-xs text-muted-foreground">⚠ {warning.message}</p>}
                    {t.notes && <p className="text-sm whitespace-pre-line text-muted-foreground">{t.notes}</p>}
                    {checklist.length > 0 && (
                      <ChecklistToggle
                        id={t.id}
                        version={t.version}
                        items={checklist}
                        disabled={t.status === "done" || t.status === "cancelled"}
                      />
                    )}
                    {t.relatedEntityType === "RenewalItem" && t.relatedEntityId && (
                      <Link href={`/renewals/${t.relatedEntityId}`} className="text-xs underline underline-offset-4">
                        Open the renewal
                      </Link>
                    )}
                    {t.status === "draft" ? (
                      <ActivateDraftForm id={t.id} version={t.version} users={users} ownerId={t.ownerId} />
                    ) : (
                      t.status !== "done" &&
                      t.status !== "cancelled" && <StatusButtons id={t.id} version={t.version} status={t.status} />
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Reminders" description="A notification at a set time (MGT-02)." />
            <ReminderForm />
            {reminders.length > 0 && (
              <ul className="mt-4 flex flex-col gap-2 text-sm">
                {reminders.map((r) => (
                  <li key={r.id} className="flex justify-between gap-2 rounded-xl border border-border px-3 py-2">
                    <span>{r.title}</span>
                    <span className="text-xs text-muted-foreground">{formatDateTime(r.remindAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader
              title="Move tasks out of Keep and Google Tasks (MGT-09)"
              description="Export from Google Takeout (Keep → one .json per note; Tasks → Tasks.json) and upload the files. Each item arrives as a draft that needs an owner and a due date."
            />
            <ImportForm />
          </Card>
        </div>
      </div>
    </>
  );
}
