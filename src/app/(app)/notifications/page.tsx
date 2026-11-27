import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listMyNotifications } from "@/server/services/notifications";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { StatusBadge } from "@/components/ui/status";
import { formatDateTime } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { openNotificationAction } from "../shell-actions";
import { MarkAllReadForm } from "./mark-all-read";

export const metadata: Metadata = { title: getRoute("notifications.home").route.label };

export default async function NotificationsPage() {
  const actor = await requirePage("app", "notifications.home");
  const items = await listMyNotifications(actor, { take: 100 });
  const { route } = getRoute("notifications.home");
  const unread = items.filter((n) => !n.readAt).length;

  return (
    <>
      <PageHeader eyebrow="Notifications" title={route.label} description={route.purpose} icon="bell" />
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-8 sm:px-6">
        {items.length === 0 ? (
          <EmptyState icon="bell" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <>
            {unread > 0 && <MarkAllReadForm />}
            <ul className="flex flex-col gap-2" aria-label="Notifications">
              {items.map((n) => (
                <li key={n.id}>
                  <form action={openNotificationAction}>
                    <input type="hidden" name="id" value={n.id} />
                    <input type="hidden" name="link" value={n.link ?? "/notifications"} />
                    <button
                      type="submit"
                      className={cn(
                        "flex w-full flex-col gap-1 rounded-xl border border-l-4 border-border bg-card px-4 py-3 text-left hover:bg-muted",
                        n.readAt ? "border-l-border" : "border-l-primary",
                      )}
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <span className={cn("text-sm", !n.readAt && "font-semibold")}>{n.title}</span>
                        {!n.readAt && <span className="sr-only">(unread)</span>}
                        {(n.priority === "high" || n.priority === "urgent") && (
                          <StatusBadge tone={n.priority === "urgent" ? "danger" : "warning"}>{n.priority}</StatusBadge>
                        )}
                        <span className="ml-auto text-xs text-muted-foreground">{formatDateTime(n.createdAt)}</span>
                      </span>
                      <span className="text-sm text-muted-foreground">{n.body}</span>
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
