import Link from "next/link";
import type { Priority } from "@prisma/client";
import { cn } from "@/lib/utils";
import { relativeDue } from "@/lib/dates";

export interface AttentionRow {
  id: string;
  kind: string;
  title: string;
  detail?: string;
  href: string;
  dueAt: Date;
  priority: Priority;
}

const KIND_LABEL: Record<string, string> = {
  task: "Task",
  approval: "Approval",
  opportunity: "Project",
  lead: "Lead",
  renewal: "Renewal",
  proposal: "Proposal",
  invoice: "Invoice",
  milestone: "Milestone",
  ticket: "Ticket",
};

/** Red = overdue or urgent, amber = high, blue = normal, grey = low (Section 4.2). */
function dot(p: Priority, overdue: boolean): { cls: string; label: string } {
  if (overdue || p === "urgent") return { cls: "bg-status-danger", label: overdue ? "Overdue" : "Urgent" };
  if (p === "high") return { cls: "bg-status-warning", label: "High priority" };
  if (p === "normal") return { cls: "bg-status-info", label: "Normal priority" };
  return { cls: "bg-muted-foreground", label: "Low priority" };
}

/** "Needs your attention" (MGT-07): item, coloured priority dot, relative due. */
export function AttentionList({ items, now, empty }: { items: AttentionRow[]; now: Date; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex flex-col divide-y divide-border">
      {items.map((i) => {
        const overdue = i.dueAt < now;
        const d = dot(i.priority, overdue);
        return (
          <li key={`${i.kind}-${i.id}`}>
            <Link href={i.href} className="flex items-center gap-3 rounded-md py-2.5 hover:bg-muted">
              <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-full", d.cls)} />
              <span className="sr-only">{d.label}:</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{i.title}</span>
                <span className="block text-xs text-muted-foreground">
                  {KIND_LABEL[i.kind] ?? i.kind}
                  {i.detail ? ` · ${i.detail}` : ""}
                </span>
              </span>
              <span
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  overdue ? "font-semibold text-foreground" : "text-muted-foreground",
                )}
              >
                {relativeDue(i.dueAt, now)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
