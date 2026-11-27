import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col items-start justify-center gap-4 px-4 sm:px-6">
      <p className="text-sm font-semibold text-muted-foreground">404</p>
      <h1 className="text-2xl font-semibold">This page has no home in BIZmaster OS</h1>
      <p className="text-sm text-muted-foreground">Check the address, or go back to the overview.</p>
      <Link href="/" className={buttonVariants()}>
        Back to overview
      </Link>
    </main>
  );
}
