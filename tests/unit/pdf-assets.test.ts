/** E-58: PDF fonts and artwork travel inside the bundle, so PDFs render on serverless hosts (Netlify). */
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
        lines: [{ description: "Web & Mobile Apps", quantity: "1", unitPrice: "50000", lineTotal: "50000", recurring: false }],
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
});
