import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { adminHealth } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { Icon } from "@/components/shared/icon";
import { Card } from "@/components/ui/card";
import { Callout } from "@/components/ui/status";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: getRoute("admin.home").route.label };

function Tile({ label, value, tone }: { label: string; value: number; tone: "ok" | "attention" }) {
  return (
    <Card
      className={cn(
        "flex flex-col gap-1 border-l-4",
        tone === "ok" ? "border-l-status-success" : "border-l-status-warning",
      )}
    >
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
    </Card>
  );
}

export default async function AdminHome() {
  const actor = await requirePage("app", "admin.home");
  const h = await adminHealth(actor);
  const { route } = getRoute("admin.home");
  const links = ["admin.users", "admin.roles", "admin.audit"].map((k) => getRoute(k).route);

  return (
    <>
      <PageHeader eyebrow="Admin · Ch.11" title={route.label} description={route.purpose} icon="shield" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {h.activeAdmins < h.minAdmins && (
          <Callout tone="danger" role="alert" title={`Only ${h.activeAdmins} active admin — no backup`}>
            {route.emptyState.nextAction} Two admins means no single point of failure (11.4).
          </Callout>
        )}
        {h.withoutTwoFactor > 0 && (
          <Callout
            tone="warning"
            title={`${h.withoutTwoFactor} user${h.withoutTwoFactor === 1 ? " has" : "s have"} not set up 2FA yet`}
          >
            They will be asked to set it up at their next sign-in and can&apos;t open anything until they do.
          </Callout>
        )}
        {h.emailsSkipped > 0 && (
          <Callout tone="warning" title="Email notifications are not being sent">
            {h.emailsSkipped} email{h.emailsSkipped === 1 ? " was" : "s were"} skipped this week because no email
            transport is configured (SMTP_URL). In-app notifications still work.
          </Callout>
        )}
        {h.deadEvents > 0 && (
          <Callout tone="danger" title={`${h.deadEvents} background event${h.deadEvents === 1 ? "" : "s"} failed`}>
            Some notifications could not be processed after several retries. Check the worker logs.
          </Callout>
        )}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Tile label="Active users" value={h.activeUsers} tone="ok" />
          <Tile
            label="Active admins (min 2)"
            value={h.activeAdmins}
            tone={h.activeAdmins >= h.minAdmins ? "ok" : "attention"}
          />
          <Tile label="Without 2FA" value={h.withoutTwoFactor} tone={h.withoutTwoFactor ? "attention" : "ok"} />
          <Tile label="Locked now" value={h.locked} tone={h.locked ? "attention" : "ok"} />
        </div>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {links.map((r) => (
            <li key={r.key}>
              <Link
                href={r.href}
                className="flex h-full flex-col gap-2 rounded-lg border border-border bg-card p-5 hover:bg-muted"
              >
                <span className="flex items-center gap-2 font-semibold">
                  <Icon name={r.icon} className="size-5 text-primary dark:text-sidebar-accent-foreground" />
                  {r.label}
                </span>
                <span className="text-sm text-muted-foreground">{r.purpose}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
