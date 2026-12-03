/**
 * Does a PDF render from only the files Next ships (E-72)? A serverless host (Netlify) and the Docker image run the
 * traced files, not the whole node_modules, so a PDF can work on a laptop and answer 500 there. Copies the files traced
 * for the proposal PDF route into an empty folder and renders there. Run after a build: `pnpm build && pnpm pdf:trace`.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const root = realpathSync(process.cwd());
const trace = join(root, process.env.NEXT_DIST_DIR || ".next", "server/app/api/proposals/[id]/pdf/route.js.nft.json");
const out = mkdtempSync(join(tmpdir(), "bizmaster-pdf-trace-"));

// The features every document uses (src/pdf/brand.tsx): an embedded WOFF font, a PNG, and text that wraps.
const render = `
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const [entry, font, image] = process.argv.slice(2);
const { createElement: h } = createRequire(entry)("react");
const { Document, Font, Image, Page, Text, renderToBuffer } = await import(pathToFileURL(entry).href);
Font.register({ family: "Inter", src: "data:font/woff;base64," + readFileSync(font, "base64") });
const page = h(Page, { style: { fontFamily: "Inter" } }, h(Image, { src: { data: readFileSync(image), format: "png" } }), h(Text, null, "A proposal with enough words to wrap onto a second line. ".repeat(6)));
const pdf = await renderToBuffer(h(Document, null, page));
if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("not a PDF");
console.log("PDF rendered from the traced files: " + pdf.length + " bytes");
`;

try {
  const links = [];
  for (const listed of JSON.parse(readFileSync(trace, "utf8")).files) {
    const from = resolve(dirname(trace), listed);
    const to = join(out, relative(root, from));
    if (relative(root, from).startsWith("..")) continue;
    mkdirSync(dirname(to), { recursive: true });
    const stat = lstatSync(from);
    if (stat.isSymbolicLink() || stat.isDirectory()) links.push([to, join(out, relative(root, realpathSync(from)))]);
    else copyFileSync(from, to);
  }
  for (const [link, target] of links) {
    mkdirSync(target, { recursive: true });
    symlinkSync(target, link, "junction"); // Windows needs no rights for a junction; elsewhere it is a plain symlink
  }
  const store = join(out, "node_modules/.pnpm");
  const renderer = readdirSync(store).find((d) => d.startsWith("@react-pdf+renderer@"));
  if (!renderer) throw new Error("@react-pdf/renderer is not in the trace");
  const script = join(out, "render.mjs");
  writeFileSync(script, render);
  const entry = join(store, renderer, "node_modules/@react-pdf/renderer/lib/react-pdf.js");
  const font = join(root, "node_modules/@fontsource/inter/files/inter-latin-400-normal.woff");
  execFileSync(process.execPath, [script, entry, font, join(root, "public/Picture2.png")], {
    cwd: out,
    stdio: "inherit",
  });
} finally {
  rmSync(out, { recursive: true, force: true });
}
