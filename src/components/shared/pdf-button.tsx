"use client";

import { useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/status";
import { printPdf, saveFile } from "./print-pdf";

type Pdf = { blob: Blob; name: string };

/** Fetches a PDF route and opens the print dialog (E-70). A refusal or a server error is returned as text to show. */
function useGeneratedPdf(href: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<Pdf | null>(null);

  async function generate() {
    setBusy(true);
    setError(null);
    setPdf(null);
    try {
      const res = await fetch(href, { cache: "no-store" });
      const type = res.headers.get("Content-Type") ?? "";
      if (!res.ok || !type.startsWith("application/pdf")) {
        const body = !res.ok && type.startsWith("text/plain") ? (await res.text()).trim() : "";
        setError(body || "The PDF couldn't be generated. Please try again.");
        return;
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1];
      const file = { blob: await res.blob(), name: name ? decodeURIComponent(name) : "document.pdf" };
      setPdf(file);
      printPdf(file.blob, file.name);
    } catch {
      setError("The PDF couldn't be generated — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, pdf, generate };
}

/** "Generate PDF": opens the print dialog, then offers the same file as a download. */
export function GeneratePdfButton({ href, label }: { href: string; label: string }) {
  const { busy, error, pdf, generate } = useGeneratedPdf(href);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" onClick={generate} disabled={busy} aria-busy={busy}>
          {busy ? "Generating…" : label}
        </Button>
        {pdf && (
          <Button variant="outline" size="sm" onClick={() => saveFile(pdf.blob, pdf.name)}>
            Download
          </Button>
        )}
      </div>
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
    </div>
  );
}

/** A PDF link that opens the print dialog; Ctrl/Shift-click (or no JavaScript) still opens the PDF itself. */
export function PrintPdfLink({
  href,
  children,
  className,
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  const { busy, error, generate } = useGeneratedPdf(href);
  const onClick = (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (!busy) void generate();
  };
  return (
    <>
      <a href={href} onClick={onClick} aria-busy={busy} className={className}>
        {busy ? "Generating…" : children}
      </a>
      {error && (
        <Callout tone="danger" role="alert" className="mt-2">
          {error}
        </Callout>
      )}
    </>
  );
}
