/**
 * WCAG 2.2 contrast helpers (Section 4.2: "verify every chip combo with an
 * automated contrast test"). Pure functions, no DOM.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Parse `#rgb`, `#rrggbb`, `#rrggbbaa` or `rgb()/rgba()`. */
export function parseColor(input: string): Rgba {
  const s = input.trim().toLowerCase();
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (fn) {
    return { r: Number(fn[1]), g: Number(fn[2]), b: Number(fn[3]), a: fn[4] === undefined ? 1 : Number(fn[4]) };
  }
  throw new Error(`Unsupported colour: ${input}`);
}

/** Composite a (possibly translucent) colour over an opaque background. */
export function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance({ r, g, b }: Rgba): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Contrast ratio of `fg` on `bg`; translucent layers are composited first. */
export function contrastRatio(fg: string, bg: string, base = "#ffffff"): number {
  const baseC = parseColor(base);
  const bgC = composite(parseColor(bg), baseC);
  const fgC = composite(parseColor(fg), bgC);
  const l1 = relativeLuminance(fgC);
  const l2 = relativeLuminance(bgC);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Extract `--token: value;` declarations from one CSS block (e.g. `:root` or
 * `.dark`) of a stylesheet. Used by tests to check the real token values.
 */
export function readTokens(css: string, selector: ":root" | ".dark"): Record<string, string> {
  const escaped = selector.replace(".", "\\.");
  const block = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`));
  if (!block) throw new Error(`No ${selector} block found`);
  const tokens: Record<string, string> = {};
  for (const m of block[2].matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens[m[1]] = m[2].replace(/\/\*.*?\*\//g, "").trim();
  }
  return tokens;
}
