import type { Metadata } from "next";
import { requirePage } from "@/server/auth/next";
import { safeNext } from "@/server/auth/gate";
import { signOutAction } from "../../actions";
import { VerifyForm } from "./verify-form";

export const metadata: Metadata = { title: "Two-factor verification" };

export default async function TwoFactorVerifyPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const actor = await requirePage("two_factor_verify");
  const { next } = await searchParams;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-semibold tracking-tight">Enter your code</h2>
        <p className="text-sm text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{actor.email}</span>. Open your authenticator app
          and enter the 6-digit code — or one of your backup codes.
        </p>
      </div>
      <VerifyForm next={safeNext(next)} />
      <form action={signOutAction}>
        <button
          type="submit"
          className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          Not you? Sign out
        </button>
      </form>
    </div>
  );
}
