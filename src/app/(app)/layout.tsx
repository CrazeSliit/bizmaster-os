import { AppShell } from "@/components/shell/app-shell";
import { requireAppRoute } from "@/server/auth/next";
import { openableHrefs } from "@/server/policies/routes";
import { unreadCount } from "@/server/services/notifications";
import { prisma } from "@/server/db";
import { signOutAction } from "../(auth)/actions";

/**
 * Every app route sits behind the session gate (SEC-S1: no 2FA → nothing) and
 * the route-access check (11.1: HTTP 403 when the role may not open it).
 * Navigation shows only what the user's role may open (P-5).
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireAppRoute();
  const [unread, me] = await Promise.all([
    unreadCount(actor),
    prisma.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { theme: true } }),
  ]);

  return (
    <AppShell
      user={{ name: actor.name, email: actor.email }}
      allowedHrefs={openableHrefs(actor)}
      unread={unread}
      theme={me.theme}
      signOut={signOutAction}
    >
      {children}
    </AppShell>
  );
}
