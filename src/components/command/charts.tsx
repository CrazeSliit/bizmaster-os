"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

/**
 * Command Centre charts (16C–16E). Numbers here are for drawing only: every chart has its table next to
 * it, rendered from exact decimals. Colours are tokens checked with the dataviz validator on both card
 * surfaces; a product keeps its colour whatever the filter, and text never wears a series colour.
 */

const compact = (n: number) => {
  const abs = Math.abs(n);
  const one = (v: number) => String(Math.round(v * 10) / 10);
  if (abs >= 1e6) return `${one(n / 1e6)}M`;
  if (abs >= 1e3) return `${one(n / 1e3)}K`;
  return String(Math.round(n));
};
const full = (n: number) => `LKR ${Math.round(n).toLocaleString("en-US")}`;
const TICK = { fill: "var(--muted-foreground)", fontSize: 11 };
const seriesColor = (slot: number) => `var(--series-${slot})`;

interface TipRow {
  name: string;
  value: string;
  color?: string;
}

function Tip({ title, rows }: { title: string; rows: TipRow[] }) {
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium">{title}</p>
      {rows.map((r) => (
        <p key={r.name} className="flex items-center gap-2 tabular-nums">
          {r.color && <span aria-hidden="true" className="size-2 rounded-full" style={{ background: r.color }} />}
          <span>{r.name}</span>
          <span className="ml-auto pl-3 font-medium">{r.value}</span>
        </p>
      ))}
    </div>
  );
}

const AXIS = { tickLine: false, axisLine: false, tick: TICK } as const;

export interface MonthPoint {
  label: string;
  value: number;
  cumulative: number;
}

export function MonthlyBars({ points }: { points: MonthPoint[] }) {
  return (
    <figure aria-label="Monthly sales value, LKR">
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" {...AXIS} interval="preserveStartEnd" minTickGap={12} />
          <YAxis {...AXIS} width={44} tickFormatter={compact} />
          <Tooltip
            cursor={{ fill: "var(--muted)" }}
            content={({ active, payload }) =>
              active && payload?.[0] ? (
                <Tip
                  title={(payload[0].payload as MonthPoint).label}
                  rows={[{ name: "Sales", value: full((payload[0].payload as MonthPoint).value) }]}
                />
              ) : null
            }
          />
          <Bar
            dataKey="value"
            fill="var(--chart-pipeline)"
            radius={[4, 4, 0, 0]}
            maxBarSize={28}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </figure>
  );
}

export function CumulativeArea({ points }: { points: MonthPoint[] }) {
  return (
    <figure aria-label="Cumulative sales, LKR">
      <ResponsiveContainer width="100%" height={240}>
        <AreaChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" {...AXIS} interval="preserveStartEnd" minTickGap={12} />
          <YAxis {...AXIS} width={44} tickFormatter={compact} />
          <Tooltip
            cursor={{ stroke: "var(--border)" }}
            content={({ active, payload }) =>
              active && payload?.[0] ? (
                <Tip
                  title={(payload[0].payload as MonthPoint).label}
                  rows={[{ name: "Running total", value: full((payload[0].payload as MonthPoint).cumulative) }]}
                />
              ) : null
            }
          />
          <Area
            dataKey="cumulative"
            type="linear"
            stroke="var(--chart-pipeline)"
            strokeWidth={2}
            fill="var(--chart-pipeline)"
            fillOpacity={0.12}
            isAnimationActive={false}
            activeDot={{ r: 4 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </figure>
  );
}

export interface StackSeries {
  id: string;
  name: string;
  slot: number;
}

export function ProductStack({
  series,
  points,
}: {
  series: StackSeries[];
  points: ({ label: string } & Record<string, number | string>)[];
}) {
  return (
    <figure aria-label="Monthly sales by product, LKR">
      <ResponsiveContainer width="100%" height={300}>
        <BarChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" {...AXIS} interval="preserveStartEnd" minTickGap={12} />
          <YAxis {...AXIS} width={44} tickFormatter={compact} />
          <Tooltip
            cursor={{ fill: "var(--muted)" }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <Tip
                  title={String(label)}
                  rows={payload
                    .filter((p) => Number(p.value) !== 0)
                    .map((p) => ({ name: String(p.name), value: full(Number(p.value)), color: String(p.color) }))}
                />
              ) : null
            }
          />
          <Legend
            iconType="circle"
            iconSize={8}
            formatter={(v) => <span className="text-xs text-muted-foreground">{v}</span>}
          />
          {series.map((s) => (
            // The card-coloured edge is the 2 px gap between segments.
            <Bar
              key={s.id}
              dataKey={s.id}
              name={s.name}
              stackId="products"
              fill={seriesColor(s.slot)}
              stroke="var(--card)"
              strokeWidth={1}
              maxBarSize={32}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </figure>
  );
}

export interface Slice {
  key: string;
  label: string;
  count: number;
  share: string;
}

/** Prospect mix (16C): three sources, total in the centre, every slice also labelled in the list beside it. */
export function ProspectDonut({ slices, total }: { slices: Slice[]; total: number }) {
  return (
    <figure
      className="flex flex-wrap items-center gap-6"
      aria-label={`Prospect mix: ${slices.map((s) => `${s.label} ${s.count}`).join(", ")}`}
    >
      <div className="relative size-44">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="count"
              nameKey="label"
              innerRadius="68%"
              outerRadius="100%"
              stroke="var(--card)"
              strokeWidth={2}
              startAngle={90}
              endAngle={-270}
              isAnimationActive={false}
            >
              {slices.map((s, i) => (
                <Cell key={s.key} fill={seriesColor(i + 1)} />
              ))}
            </Pie>
            <Tooltip
              content={({ active, payload }) =>
                active && payload?.[0] ? (
                  <Tip
                    title={String(payload[0].name)}
                    rows={[{ name: "Prospects", value: String(payload[0].value) }]}
                  />
                ) : null
              }
            />
          </PieChart>
        </ResponsiveContainer>
        <p className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-semibold tabular-nums">{total}</span>
          <span className="text-xs text-muted-foreground">prospects</span>
        </p>
      </div>
      <ul className="flex flex-col gap-2 text-sm">
        {slices.map((s, i) => (
          <li key={s.key} className="flex items-center gap-2">
            <span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: seriesColor(i + 1) }} />
            <span>{s.label}</span>
            <span className="text-muted-foreground tabular-nums">
              {s.count} · {s.share}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
