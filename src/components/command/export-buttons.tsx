"use client";

import { Download } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import type { ActionState } from "@/lib/action-state";
import { exportCommandAction } from "@/app/(app)/(command)/command/actions";

function download(state: ActionState) {
  const f = state.data as { fileName: string; contentType: string; base64: string } | undefined;
  if (!f?.base64) return;
  const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: f.contentType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = f.fileName;
  a.click();
  URL.revokeObjectURL(url);
}

/** One form per format: the step-up resubmits the form, which would lose a button's own value. */
export function ExportButtons({ params }: { params: Record<string, string | undefined> }) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      {(["csv", "pdf"] as const).map((format) => (
        <ActionForm key={format} action={exportCommandAction} onSuccess={download} aria-label={`Export as ${format.toUpperCase()}`}>
          {Object.entries({ ...params, format }).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
          <div>
            <SubmitButton variant="outline" size="sm" pendingLabel="Preparing…">
              <Download aria-hidden="true" />
              {format.toUpperCase()}
            </SubmitButton>
          </div>
        </ActionForm>
      ))}
    </div>
  );
}
