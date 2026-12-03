// Regenerates the File(s) / Test(s) / Status columns of docs/TRACEABILITY.md from requirement-ID references
// in src/ + prisma/ (files) and tests/ (tests). A row is `done` only when a test names its ID (rule 13).
// Usage: pnpm docs:trace
import fs from "node:fs";
import path from "node:path";
const root = process.argv[2] ?? process.cwd();

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (["node_modules", ".next", ".next-e2e", "storage", ".pgdata"].includes(e.name)) continue;
      walk(p, out);
    } else if (/\.(ts|tsx|sql|prisma)$/.test(e.name)) out.push(p);
  }
  return out;
}

const pad = (n, w) => String(n).padStart(w, "0");
function idsIn(text) {
  const ids = new Set();
  for (const m of text.matchAll(/(?<![A-Za-z0-9-])([A-Z]{1,4})-(S?)(\d+)\.\.(?:\1-)?(S?)(\d+)(?![0-9])/g)) {
    const [, p, s, a, , b] = m;
    const w = a.length;
    for (let i = Number(a); i <= Number(b) && i - Number(a) < 60; i++) {
      ids.add(`${p}-${s}${pad(i, w)}`);
      ids.add(`${p}-${s}${i}`);
    }
  }
  for (const m of text.matchAll(/(?<![A-Za-z0-9-])([A-Z]{1,4}-[A-Z]?\d+|CRM-EXIT)(?![0-9])/g)) ids.add(m[1]);
  return ids;
}

const files = walk(path.join(root, "src")).concat(walk(path.join(root, "prisma")));
const tests = walk(path.join(root, "tests"));
const index = (list) =>
  list.map((f) => ({ f: path.relative(root, f).replace(/\\/g, "/"), ids: idsIn(fs.readFileSync(f, "utf8")) }));
const src = index(files);
const tst = index(tests);

const short = (f) =>
  f
    .replace(/^src\/server\//, "")
    .replace(/^src\/app\/\(app\)\//, "")
    .replace(/^src\//, "")
    .replace(/^tests\//, "");
const list = (arr, max) =>
  arr.length ? arr.slice(0, max).map(short).join(", ") + (arr.length > max ? ", …" : "") : "—";

const docPath = path.join(root, "docs/TRACEABILITY.md");
const lines = fs.readFileSync(docPath, "utf8").split("\n");
let changed = 0;
const out = lines.map((line) => {
  const cells = line.split("|");
  if (cells.length !== 8) return line;
  const id = cells[1].trim();
  if (!/^([A-Z]{1,4}-[A-Z]?\d+|CRM-EXIT)$/.test(id)) return line;
  const s = src.filter((x) => x.ids.has(id)).map((x) => x.f);
  const t = tst.filter((x) => x.ids.has(id)).map((x) => x.f);
  const prev = cells[6].trim();
  const status = prev === "done" || t.length ? "done" : s.length ? "in-progress" : prev;
  const fileCol = s.length ? list(s, 4) : cells[4].trim();
  const testCol = t.length ? list(t, 3) : cells[5].trim();
  changed++;
  return ["", ` ${id} `, cells[2], cells[3], ` ${fileCol} `, ` ${testCol} `, ` ${status} `, ""].join("|");
});

// Scenario table: test files that name any scenario of the family.
const final = out.map((line) => {
  const m = /^\|\s*([A-Z]{2,4})-S(\d+)\.\.S(\d+)\s*\|/.exec(line);
  if (!m) return line;
  const [, p, a, b] = m;
  const want = [];
  for (let i = Number(a); i <= Number(b); i++) want.push(`${p}-S${i}`);
  const hits = tst.filter((x) => want.some((w) => x.ids.has(w))).map((x) => short(x.f));
  if (!hits.length) return line;
  const missing = want.filter((w) => !tst.some((x) => x.ids.has(w)));
  return `| ${p}-S${a}..S${b} | ${hits.join(", ")}${missing.length ? ` (not yet named in a test: ${missing.join(", ")})` : ""} |`;
});

fs.writeFileSync(docPath, final.join("\n"));
const counts = {};
for (const l of final) {
  const c = l.split("|");
  if (c.length === 8 && /^([A-Z]{1,4}-[A-Z]?\d+|CRM-EXIT)$/.test(c[1].trim()))
    counts[c[6].trim()] = (counts[c[6].trim()] ?? 0) + 1;
}
console.log("rows updated:", changed, counts);
