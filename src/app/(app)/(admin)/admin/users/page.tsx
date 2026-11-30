import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listSalesTeams } from "@/server/services/sales-teams";
import { listUsers } from "@/server/services/users";
import { ROLES } from "@/server/policies/matrix";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Card, CardHeader } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates";
import { InviteForm, UserActions } from "./forms";
import { SalesTeamForm } from "./team-form";

export const metadata: Metadata = { title: getRoute("admin.users").route.label };

export default async function UsersPage() {
  const actor = await requirePage("app", "admin.users");
  const [users, { teams, people }] = await Promise.all([listUsers(actor), listSalesTeams(actor)]);
  const { route } = getRoute("admin.users");
  const now = new Date();
  const roleOptions = ROLES.map((r) => ({ key: r.key, name: r.name, isAdmin: r.isAdmin }));

  return (
    <>
      <PageHeader eyebrow="Admin · Ch.11" title={route.label} description={route.purpose} icon="user-cog" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Card>
          <CardHeader
            title="Invite a person"
            description="One email, one person — no shared accounts. Google Workspace sign-in is preferred; a temporary password is the fallback. Everyone sets up 2FA on first sign-in."
          />
          <InviteForm roles={roleOptions} isOwner={actor.isOwner} />
        </Card>

        <Card>
          <CardHeader
            title="Sales teams"
            description="A team's lead sees its Business / Sales tab in the Command Centre. A person is in one team; adding them here moves them."
          />
          <div className="flex flex-col gap-6">
            {teams.length === 0 && !actor.isOwner && (
              <p className="text-sm text-muted-foreground">No sales teams yet. Ask an Owner to create the first one.</p>
            )}
            {teams.map((t) =>
              actor.isOwner ? (
                <SalesTeamForm key={`${t.id}-${t.version}`} team={t} people={people} teams={teams} />
              ) : (
                <p key={t.id} className="text-sm">
                  <span className="font-medium">{t.name}</span>{" "}
                  <span className="text-muted-foreground">
                    · {t.memberIds.length} member{t.memberIds.length === 1 ? "" : "s"}
                    {t.active ? "" : " · closed"}
                  </span>
                </p>
              ),
            )}
            {actor.isOwner && <SalesTeamForm people={people} teams={teams} />}
          </div>
        </Card>

        {users.length === 0 ? (
          <EmptyState icon="user-cog" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Users">
            {users.map((u) => {
              const locked = !!u.lockedUntil && u.lockedUntil > now;
              return (
                <li key={u.id}>
                  <Card className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold">
                          {u.name}
                          {u.id === actor.userId && (
                            <span className="ml-2 text-xs font-normal text-muted-foreground">(you)</span>
                          )}
                        </p>
                        <p className="truncate text-sm text-muted-foreground">{u.email}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {u.roles.map((r) => (
                          <Badge key={r.role.key}>{r.role.name}</Badge>
                        ))}
                        <StatusBadge tone={u.status === "active" ? "success" : "neutral"}>{u.status}</StatusBadge>
                        <StatusBadge tone={u.twoFactorEnrolled ? "success" : "warning"}>
                          {u.twoFactorEnrolled ? "2FA on" : "2FA not set up"}
                        </StatusBadge>
                        {locked && <StatusBadge tone="danger">locked</StatusBadge>}
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Sign-in:{" "}
                      {[u.hasGoogle && "Google", u.hasPassword && "password"].filter(Boolean).join(" + ") ||
                        "Google (not yet linked)"}{" "}
                      · Last sign-in: {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "never"} · {u._count.sessions}{" "}
                      active session
                      {u._count.sessions === 1 ? "" : "s"}
                    </p>
                    {u.id !== actor.userId && (
                      <UserActions
                        user={{
                          id: u.id,
                          version: u.version,
                          status: u.status,
                          roleKeys: u.roleKeys,
                          locked,
                          name: u.name,
                        }}
                        roles={roleOptions}
                        isOwner={actor.isOwner}
                      />
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
