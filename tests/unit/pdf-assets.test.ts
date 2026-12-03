/** E-58: PDF fonts and artwork travel inside the bundle, so PDFs render on serverless hosts (Netlify). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderProposalPdf } from "@/pdf/proposal";
import { GENERATED_PATH, renderPdfAssets } from "../../scripts/pdf-assets";

describe("E-58 embedded PDF assets", () => {
  it("src/pdf/assets.generated.ts matches public/ and @fontsource/inter — run `pnpm pdf:assets` if this fails", () => {
    // Compared as a boolean: a failing diff of 300 KB of base64 helps nobody.
    expect(readFileSync(GENERATED_PATH, "utf8") === renderPdfAssets()).toBe(true);
  });

  it("renders a branded proposal with no app files reachable from the working directory", async () => {
    const cwd = process.cwd();
    const elsewhere = mkdtempSync(join(tmpdir(), "bizmaster-pdf-cwd-"));
    process.chdir(elsewhere); // like a serverless function: no public/ or node_modules/ under cwd
    try {
      const pdf = await renderProposalPdf({
        number: "QUO-2026-0001",
        revision: "1.0",
        date: "2026-12-04",
        validUntil: "2026-12-31",
        clientName: "Lanka Tiles (Pvt) Ltd",
        contactName: "Nimal Perera",
        title: "E-commerce website",
        currency: "LKR",
        lines: [
          { description: "Web & Mobile Apps", quantity: "1", unitPrice: "50000", lineTotal: "50000", recurring: false },
        ],
        subtotal: "50000",
        discountPct: "0",
        discountAmount: "0",
        taxTotal: "1250",
        total: "51250",
        terms: null,
        notes: null,
      });
      const text = pdf.toString("latin1");
      expect(text.startsWith("%PDF-")).toBe(true);
      expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+Inter/); // Inter embedded, not a Helvetica fallback
      // Letterhead + watermark (each transparent PNG also adds a soft-mask image).
      expect(text.match(/\/Subtype \/Image/g)?.length).toBeGreaterThanOrEqual(2);
    } finally {
      process.chdir(cwd);
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("renders when unicode-properties' data.trie can't be read (patches/unicode-properties@2.0.2.patch)", () => {
    // The server loads @react-pdf/renderer from node_modules at runtime (Next.js keeps it external). Unpatched,
    // unicode-properties reads data.trie beside itself while loading — a file a Netlify function may not have.
    // A fresh Node process makes every read of that file fail, then renders, exactly as the server would.
    const script = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const real = fs.readFileSync;
      fs.readFileSync = function (p, ...rest) {
        if (String(p).includes("data.trie")) throw Object.assign(new Error("ENOENT: data.trie (simulated)"), { code: "ENOENT" });
        return real.call(this, p, ...rest);
      };
      syncBuiltinESMExports();
      const { createElement: h } = await import("react");
      const { Document, Page, Text, renderToBuffer } = await import("@react-pdf/renderer");
      const pdf = await renderToBuffer(h(Document, null, h(Page, null, h(Text, null, "Proposal QUO-2026-0001"))));
      process.stdout.write(pdf.subarray(0, 5).toString("latin1"));
    `;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      encoding: "latin1",
      timeout: 60_000,
    });
    expect(out).toBe("%PDF-");
  });
});
