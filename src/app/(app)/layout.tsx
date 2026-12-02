import { AppShell } from "@/components/shell/app-shell";
import { requireAppRoute } from "@/server/auth/next";
import { openableHrefs } from "@/server/policies/routes";
import { unreadByModule, unreadCount } from "@/server/services/notifications";
import { signOutAction } from "../(auth)/actions";

/**
 * Every app route sits behind the session gate (SEC-S1: no 2FA → nothing) and
 * the route-access check (11.1: HTTP 403 when the role may not open it).
 * Navigation shows only what the user's role may open (P-5).
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const actor = await requireAppRoute();
  // Cached per user (E-51); the theme comes with the actor's user row. E-86: and the sidebar's module badges.
  const [unread, badges] = await Promise.all([unreadCount(actor), unreadByModule(actor)]);

  return (
    <AppShell
      user={{ name: actor.name, email: actor.email }}
      allowedHrefs={openableHrefs(actor)}
      unread={unread}
      badges={badges}
      theme={actor.theme ?? "light"}
      signOut={signOutAction}
    >
      {children}
    </AppShell>
  );
}
