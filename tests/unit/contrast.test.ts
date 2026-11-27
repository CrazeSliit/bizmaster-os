import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseColor, readTokens } from "@/lib/contrast";

const css = readFileSync(resolve(__dirname, "../../src/app/globals.css"), "utf8");
const light = readTokens(css, ":root");
// Dark inherits anything it doesn't override (e.g. --primary-hover, status colours).
const dark = { ...light, ...readTokens(css, ".dark") };

/** Text pairs actually used in the UI: [foreground token, background token]. WCAG AA 4.5:1. */
const TEXT_PAIRS: [string, string][] = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["muted-foreground", "muted"],
  ["secondary-foreground", "secondary"],
  ["primary-foreground", "primary"],
  ["primary-foreground", "primary-hover"],
  ["accent-foreground", "accent"],
  ["destructive-foreground", "destructive"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["sidebar-accent-foreground", "sidebar-accent"], // active nav item — incl. #c89bea on #333333
  ["sidebar-accent-foreground", "accent-soft"], // milestone chips + soft badges
  ["foreground", "highlight-soft"], // secondary CTA / highlight badge
  ["foreground", "input"],
];

/** Non-text UI (status dots, focus ring) needs 3:1 against the surface (WCAG 1.4.11). */
const NON_TEXT_PAIRS: [string, string][] = [
  ["status-success", "background"],
  ["status-warning", "background"],
  ["status-danger", "background"],
  ["status-info", "background"],
  ["status-success", "card"],
  ["status-warning", "card"],
  ["status-danger", "card"],
  ["status-info", "card"],
];

describe("design tokens — Section 4.1", () => {
  it("uses BIZ Purple #5d0e8b as primary and ring in both themes", () => {
    expect(light.primary).toBe("#5d0e8b");
    expect(light.ring).toBe("#5d0e8b");
    expect(dark.primary).toBe("#5d0e8b");
  });

  it("defines all six module accents from the blueprint", () => {
    for (const m of ["management", "crm", "finance", "operations", "hr", "renewals"]) {
      expect(() => parseColor(light[`module-${m}`])).not.toThrow();
    }
  });
});

describe.each([
  ["light", light],
  ["dark", dark],
] as const)("contrast — %s theme (Section 4.2, WCAG 2.2 AA)", (_name, t) => {
  it.each(TEXT_PAIRS)("text %s on %s ≥ 4.5:1", (fg, bg) => {
    expect(contrastRatio(t[fg], t[bg], t.background)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(NON_TEXT_PAIRS)("indicator %s on %s ≥ 3:1", (fg, bg) => {
    expect(contrastRatio(t[fg], t[bg], t.background)).toBeGreaterThanOrEqual(3);
  });

  it("hero band text is readable on every gradient stop", () => {
    for (const stop of ["hero-from", "hero-via", "hero-to"]) {
      expect(contrastRatio(t["hero-foreground"], t[stop])).toBeGreaterThanOrEqual(4.5);
      // Glow is composited over the stop at its brightest point.
      const glowed = contrastRatio(t["hero-muted"], t["hero-glow"], t[stop]);
      expect(glowed).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("contrast helpers", () => {
  it("matches the WCAG reference value for black on white", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  it("composites translucent colours over the base", () => {
    expect(contrastRatio("#000000", "rgba(0, 0, 0, 0)", "#ffffff")).toBeCloseTo(21, 5);
  });

  it("expands 3-digit hex", () => {
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });

  it("rejects unknown formats", () => {
    expect(() => parseColor("purple")).toThrow();
  });
});
