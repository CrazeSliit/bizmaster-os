import { cn } from "@/lib/utils";
import { formatMoney, formatMoneyCompact } from "@/lib/money";

export interface PipelineChartBar {
  label: string;
  count: number;
  /** LKR. */
  value: string;
  kind: "open" | "won" | "lost";
}

const FILL: Record<PipelineChartBar["kind"], string> = {
  open: "bg-chart-pipeline",
  won: "bg-chart-won",
  lost: "bg-chart-lost",
};

/**
 * Pipeline by stage (MGT-07): one horizontal bar per chart group — open stages
 * in the pipeline hue, Won green, Lost muted. Every bar is labelled with its
 * stage and count (identity is never colour alone); hover or focus shows the
 * LKR value; the same numbers are available as a table.
 */
export function PipelineChart({ bars, caption }: { bars: PipelineChartBar[]; caption: string }) {
  const max = Math.max(1, ...bars.map((b) => b.count));
  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="text-xs text-muted-foreground">{caption}</figcaption>
      <div className="flex flex-col gap-0.5" role="list" aria-label="Pipeline by stage">
        {bars.map((b) => {
          const width = b.count === 0 ? 0 : Math.max(2, (b.count / max) * 100);
          return (
            <div
              key={b.label}
              role="listitem"
              tabIndex={0}
              aria-label={`${b.label}: ${b.count} ${b.count === 1 ? "project" : "projects"}, ${formatMoney(b.value)}`}
              className="group relative grid grid-cols-[5.5rem_1fr] items-center gap-3 rounded-md py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[6.5rem_1fr]"
            >
              <span className="truncate text-sm text-muted-foreground">{b.label}</span>
              {/* Track keeps 2.5rem free on the right so the value at the bar tip always fits. */}
              <span className="relative mr-10 h-5">
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute inset-y-0 left-0 rounded-r-[4px] transition-opacity group-hover:opacity-80",
                    FILL[b.kind],
                  )}
                  style={{ width: `${width}%` }}
                />
                <span
                  className="absolute top-1/2 -translate-y-1/2 pl-2 text-sm font-medium tabular-nums"
                  style={{ left: `${width}%` }}
                >
                  {b.count}
                </span>
              </span>
              <span
                role="tooltip"
                className="pointer-events-none absolute top-full left-24 z-10 hidden rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md group-hover:block group-focus-visible:block sm:left-28"
              >
                <span className="block font-medium">{b.label}</span>
                <span className="block tabular-nums">
                  {b.count} {b.count === 1 ? "project" : "projects"} · {formatMoney(b.value)}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Show as table</summary>
        <table className="mt-2 w-full text-left text-sm">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="py-1 font-medium">Stage</th>
              <th className="py-1 text-right font-medium">Count</th>
              <th className="py-1 text-right font-medium">Value (LKR)</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((b) => (
              <tr key={b.label} className="border-t border-border">
                <td className="py-1">{b.label}</td>
                <td className="py-1 text-right tabular-nums">{b.count}</td>
                <td className="py-1 text-right tabular-nums" title={formatMoney(b.value)}>
                  {formatMoneyCompact(b.value)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
