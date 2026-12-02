"use client";

import { Download } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import type { ActionState } from "@/lib/action-state";
import { exportAuditAction } from "../actions";

function download(state: ActionState) {
  if (typeof state.data !== "string") return;
  const url = URL.createObjectURL(new Blob([state.data], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `bizmaster-audit-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** SEC-S5: exports need a session signed in with 2FA (E-87) and are themselves audited. */
export function ExportAuditForm({ filter }: { filter: Record<string, string | undefined> }) {
  return (
    <ActionForm action={exportAuditAction} onSuccess={download} aria-label="Export audit log">
      {Object.entries(filter).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      <div>
        <SubmitButton variant="outline" size="sm" pendingLabel="Preparing…">
          <Download aria-hidden="true" />
          Export CSV
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
