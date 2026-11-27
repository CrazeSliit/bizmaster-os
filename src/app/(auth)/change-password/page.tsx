import type { Metadata } from "next";
import { requirePage } from "@/server/auth/next";
import { PASSWORD_MIN_LENGTH } from "@/server/security/password";
import { ChangePasswordForm } from "./change-password-form";

export const metadata: Metadata = { title: "Choose a new password" };

/** A temporary password set by an admin must be replaced before anything else. */
export default async function ChangePasswordPage() {
  await requirePage("change_password");
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-2xl font-semibold tracking-tight">Choose a new password</h2>
        <p className="text-sm text-muted-foreground">
          An admin gave you a temporary password. Replace it with one only you know — at least {PASSWORD_MIN_LENGTH}{" "}
          characters; a short sentence works well.
        </p>
      </div>
      <ChangePasswordForm />
    </div>
  );
}
