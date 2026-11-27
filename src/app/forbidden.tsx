import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

/** No-permission state (rule 17.9), rendered with HTTP 403 by `forbidden()`. */
export default function Forbidden() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-start gap-4 px-4 py-16 sm:px-6">
      <span className="flex size-12 items-center justify-center rounded-xl bg-accent-soft">
        <ShieldAlert aria-hidden="true" className="size-6 text-primary dark:text-sidebar-accent-foreground" />
      </span>
      <h1 className="text-2xl font-semibold tracking-tight">You don&apos;t have access to this page</h1>
      <p className="text-sm text-muted-foreground">
        Your role doesn&apos;t include this area (least-privilege access). If you need it for your work, ask the Owner
        to review your role.
      </p>
      <Link href="/" className={buttonVariants({ variant: "outline" })}>
        Back to home
      </Link>
    </div>
  );
}
