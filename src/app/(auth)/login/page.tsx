import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { googleEnabled } from "@/auth";
import { currentSession } from "@/server/auth/next";
import { safeNext, sessionGate } from "@/server/auth/gate";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/status";
import { googleLoginAction } from "../actions";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  google:
    "That Google account can't sign in. Use your company Workspace account, and ask an admin to invite you if you are new.",
  OAuthAccountNotLinked: "That Google account can't sign in.",
  Configuration: "Sign-in is not configured correctly. Tell an admin.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next } = await searchParams;
  // Already signed in → continue through the gate.
  const session = await currentSession();
  if (session.ok) {
    const gate = sessionGate(session, "app");
    redirect(gate.kind === "redirect" ? gate.to : safeNext(next));
  }
  const destination = safeNext(next);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-2xl font-semibold tracking-tight">Welcome back</h2>
        <p className="text-sm text-muted-foreground">Sign in to BIZmaster OS with your own account.</p>
        <p className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-xs font-medium text-foreground">
          <ShieldCheck aria-hidden="true" className="size-3.5" />
          Two-factor authentication is required
        </p>
      </div>
      {error && (
        <Callout tone="danger" role="alert">
          {ERRORS[error] ?? "Sign-in failed. Please try again."}
        </Callout>
      )}
      {googleEnabled && (
        <>
          <form action={googleLoginAction}>
            <input type="hidden" name="next" value={destination} />
            <Button type="submit" variant="outline" className="w-full">
              Continue with Google Workspace
            </Button>
          </form>
          <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
            <span className="h-px flex-1 bg-border" />
            or use your password
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      )}
      <LoginForm next={destination} />
      <p className="border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
        Accounts are by invitation only. Forgot your password or need access? Ask an admin — they can invite you or reset
        your password.
      </p>
    </div>
  );
}
