"use client";

import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Backup codes, shown once (11.4). Download keeps them out of chat/screenshots. */
export function BackupCodes({ codes }: { codes: string[] }) {
  const download = () => {
    const text = [
      "BIZmaster OS — two-factor backup codes",
      "Each code works once. Keep them somewhere safe (your password manager).",
      "",
      ...codes,
      "",
    ].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "bizmaster-os-backup-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-3">
      <ul
        className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-card p-4 font-mono text-sm"
        aria-label="Backup codes"
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <Button variant="outline" onClick={download}>
        <Download aria-hidden="true" />
        Download codes
      </Button>
    </div>
  );
}
