import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listOwnSessions } from "@/server/services/auth";
import { getMyPreferences } from "@/server/services/notifications";
import { ROLES } from "@/server/policies/matrix";
import { prisma } from "@/server/db";
import { PageHeader } from "@/components/shared/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { BackupCodesForm, PasswordForm, PreferencesForm, SignOutOthersForm } from "./forms";

export const metadata: Metadata = { title: getRoute("account.home").route.label };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ backupCodesLeft?: string }> }) {
  const actor = await requirePage("app", "account.home");
  const { backupCodesLeft } = await searchParams;
  const [sessions, prefs, me, codesLeft] = await Promise.all([
    listOwnSessions(actor),
    getMyPreferences(actor),
    prisma.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { passwordHash: true, googleSub: true } }),
    prisma.backupCode.count({ where: { userId: actor.userId, usedAt: null } }),
  ]);
  const { route } = getRoute("account.home");

  return (
    <>
      <PageHeader eyebrow="Account" title={actor.name} description={actor.email} icon="user-cog" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {backupCodesLeft !== undefined && (
          <Callout tone="warning" role="status" title={`You signed in with a backup code — ${backupCodesLeft} left`}>
            If you lost your phone, ask an admin to reset your 2FA. Otherwise create a fresh set of codes below.
          </Callout>
        )}
        <Card>
          <CardHeader
            title="Your roles"
            description="What you can open is decided by your roles (least privilege). Ask the Owner if you need more."
          />
          <ul className="flex flex-wrap gap-2">
            {actor.roleKeys.map((k) => (
              <li key={k}>
                <Badge>{ROLES.find((r) => r.key === k)?.name ?? k}</Badge>
              </li>
            ))}
          </ul>
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="Password"
              description={
                me.passwordHash
                  ? "Used when Google sign-in is not available."
                  : "You sign in with Google. You can add a fallback password."
              }
            />
            <PasswordForm hasPassword={!!me.passwordHash} />
          </Card>
          <Card>
            <CardHeader
              title="Two-factor backup codes"
              description={`${codesLeft} unused code${codesLeft === 1 ? "" : "s"} left. Each works once if you lose your phone.`}
            />
            {codesLeft <= 3 && (
              <Callout tone="warning" className="mb-4">
                {route.emptyState.nextAction}
              </Callout>
            )}
            <BackupCodesForm />
          </Card>
        </div>

        <Card>
          <CardHeader
            title="Where you're signed in"
            description="Sessions end after 8 hours, or 60 minutes without activity."
          />
          <ul className="mb-4 flex flex-col gap-2" aria-label="Active sessions">
            {sessions.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-4 py-3 text-sm"
              >
                <span className="min-w-0 truncate">{s.userAgent ?? "Unknown device"}</span>
                <span className="text-xs text-muted-foreground">
                  {s.ip ?? "—"} · last active {formatDateTime(s.lastSeenAt)}
                  {s.id === actor.sessionId && " · this device"}
                </span>
              </li>
            ))}
          </ul>
          {sessions.length > 1 && <SignOutOthersForm />}
        </Card>

        <Card>
          <CardHeader
            title="Notifications"
            description="Choose how you hear about each kind of event. Security alerts are always shown."
          />
          <PreferencesForm types={prefs.types} quietStart={prefs.quietHoursStart} quietEnd={prefs.quietHoursEnd} />
        </Card>
      </div>
    </>
  );
}
