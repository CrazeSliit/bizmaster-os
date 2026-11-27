import type { Metadata } from "next";
import QRCode from "qrcode";
import { requirePage } from "@/server/auth/next";
import { beginTotpEnrollment } from "@/server/services/auth";
import { signOutAction } from "../../actions";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = { title: "Set up two-factor authentication" };

/** SEC-S1: users without 2FA land here and can reach nothing else until it is set up. */
export default async function TwoFactorSetupPage() {
  const actor = await requirePage("two_factor_setup");
  const { secret, uri } = await beginTotpEnrollment(actor);
  const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220, errorCorrectionLevel: "M" });
  const grouped = secret.match(/.{1,4}/g)?.join(" ") ?? secret;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-semibold tracking-tight">Set up two-factor authentication</h2>
        <p className="text-sm text-muted-foreground">
          Every BIZmaster OS account needs an authenticator app (Google Authenticator, Microsoft Authenticator,
          1Password …). You can&apos;t open anything else until this is done.
        </p>
      </div>
      <ol className="flex list-decimal flex-col gap-4 pl-5 text-sm">
        <li>
          Scan this code with your authenticator app.
          <div className="mt-3 inline-block rounded-xl border border-border bg-background p-2">
            {/* Inline data: image — no third-party QR service sees the secret. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr} alt="QR code for your authenticator app" width={220} height={220} />
          </div>
          <p className="mt-2 text-muted-foreground">
            Can&apos;t scan? Enter this key instead:{" "}
            <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs break-all text-foreground">
              {grouped}
            </code>
          </p>
        </li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <SetupForm />
      <form action={signOutAction}>
        <button
          type="submit"
          className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          Sign out
        </button>
      </form>
    </div>
  );
}
