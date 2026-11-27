"use client";

import { ActionForm, SubmitButton } from "@/components/shared/action-form";
import { markAllReadAction } from "../shell-actions";

export function MarkAllReadForm() {
  return (
    <ActionForm action={markAllReadAction} showMessage={false} aria-label="Mark all as read">
      <div>
        <SubmitButton variant="outline" size="sm" pendingLabel="Marking…">
          Mark all as read
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
