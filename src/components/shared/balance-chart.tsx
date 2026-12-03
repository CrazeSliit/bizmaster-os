import { cn } from "@/lib/utils";
import { formatMoney, formatMoneyCompact } from "@/lib/money";

export interface BalancePoint {
  key: string;
  /** Short axis label, e.g. "07/12". */
  label: string;
  closing: string;
  inflow: string;
  outflow: string;
}

/**
 * Closing cash by week (FIN-10): one series of columns from a zero baseline —
 * up in the pipeline hue, below zero in the danger status colour (with the word
 * "below zero" in the tooltip, never colour alone). The weekly table under the
 * chart carries every number.
 */
export function BalanceChart({ points }: { points: BalancePoint[] }) {
  const values = points.map((p) => Number(p.closing));
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const zeroFromTop = (max / span) * 100;
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-xs text-muted-foreground">
        Closing cash at the end of each week, LKR — hover or focus a column for the week&apos;s money in and out.
      </figcaption>
      <div className="flex gap-2">
        <div
          className="flex w-14 shrink-0 flex-col justify-between text-right text-[10px] text-muted-foreground tabular-nums"
          aria-hidden="true"
        >
          <span>{formatMoneyCompact(max).replace("LKR ", "")}</span>
          {min < 0 && <span>{formatMoneyCompact(min).replace("LKR ", "")}</span>}
        </div>
        <div className="relative h-44 flex-1" role="list" aria-label="Closing cash by week">
          <div
            aria-hidden="true"
            className="absolute inset-x-0 border-t border-border"
            style={{ top: `${zeroFromTop}%` }}
          />
          <div className="absolute inset-0 flex items-stretch gap-[2px]">
            {points.map((p) => {
              const v = Number(p.closing);
              const h = (Math.abs(v) / span) * 100;
              const negative = v < 0;
              return (
                <div
                  key={p.key}
                  role="listitem"
                  tabIndex={0}
                  aria-label={`Week of ${p.label}: closing ${formatMoney(p.closing)}${negative ? ", below zero" : ""}`}
                  className="group relative flex-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div
                    aria-hidden="true"
                    className={cn(
                      "absolute inset-x-[15%] mx-auto max-w-6 transition-opacity group-hover:opacity-80",
                      negative ? "rounded-b-[4px] bg-status-danger" : "rounded-t-[4px] bg-chart-pipeline",
                    )}
                    style={
                      negative
                        ? { top: `${zeroFromTop}%`, height: `${h}%` }
                        : { bottom: `${100 - zeroFromTop}%`, height: `${Math.max(h, v === 0 ? 0 : 1)}%` }
                    }
                  />
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden w-44 -translate-x-1/2 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md group-hover:block group-focus-visible:block"
                  >
                    <span className="block font-medium">Week of {p.label}</span>
                    <span className="block tabular-nums">In {formatMoney(p.inflow)}</span>
                    <span className="block tabular-nums">Out {formatMoney(p.outflow)}</span>
                    <span className="block font-medium tabular-nums">
                      Closing {formatMoney(p.closing)}
                      {negative ? " — below zero" : ""}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="ml-16 flex gap-[2px] text-center text-[10px] text-muted-foreground" aria-hidden="true">
        {points.map((p, i) => (
          <span key={p.key} className={cn("flex-1", i % 2 === 1 && "invisible sm:visible")}>
            {p.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
