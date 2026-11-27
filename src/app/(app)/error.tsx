"use client";

import { Button } from "@/components/ui/button";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto flex max-w-2xl flex-col items-start gap-4 px-4 py-16 sm:px-6">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="text-sm text-muted-foreground">
        The page could not be loaded. Nothing you entered has been lost — try again, and if it keeps happening, quote
        this reference to your admin{error.digest ? `: ${error.digest}` : "."}
      </p>
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
