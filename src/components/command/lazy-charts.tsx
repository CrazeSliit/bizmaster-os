"use client";

import dynamic from "next/dynamic";

/** The chart library loads only when a tab with charts is open; My Day and Today stay as light as before. */
const loading = () => (
  <div className="h-60 animate-pulse rounded-lg bg-muted" role="status" aria-label="Loading chart" />
);

export const MonthlyBars = dynamic(() => import("@/components/command/charts").then((m) => m.MonthlyBars), {
  ssr: false,
  loading,
});
export const CumulativeArea = dynamic(() => import("@/components/command/charts").then((m) => m.CumulativeArea), {
  ssr: false,
  loading,
});
export const ProductStack = dynamic(() => import("@/components/command/charts").then((m) => m.ProductStack), {
  ssr: false,
  loading,
});
export const ProspectDonut = dynamic(() => import("@/components/command/charts").then((m) => m.ProspectDonut), {
  ssr: false,
  loading,
});
