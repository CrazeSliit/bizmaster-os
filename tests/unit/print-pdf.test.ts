/** E-70: a generated PDF opens the browser's print dialog; a browser that can't print it saves the file instead. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { printPdf } from "@/components/shared/print-pdf";

const PDF = new Blob(["%PDF-1.7"], { type: "application/pdf" });
const NAME = "2026-12-01_Acme_Proposal_v1.0.pdf";

interface FakeElement {
  tag: string;
  style: Record<string, string>;
  src?: string;
  href?: string;
  download?: string;
  removed: boolean;
  contentWindow: { focus: () => void; print: () => void };
  load: () => void;
}

/** The few browser objects the helper touches (the unit project runs in Node). */
function browser({
  pdfViewer = true,
  touchOnly = false,
  print = () => {},
}: { pdfViewer?: boolean; touchOnly?: boolean; print?: () => void } = {}) {
  const saved: string[] = [];
  const frames: FakeElement[] = [];
  const doc = {
    title: "Proposal — BIZmaster OS",
    body: { append: (el: FakeElement) => frames.push(el) },
    getElementById: () => frames.findLast((f) => !f.removed) ?? null,
    createElement: (tag: string) => {
      const el: FakeElement & Record<string, unknown> = {
        tag,
        style: {},
        removed: false,
        contentWindow: { focus: () => {}, print },
        load: () => {},
        setAttribute: () => {},
        addEventListener: (_: string, fn: () => void) => (el.load = fn),
        remove: () => (el.removed = true),
        click: () => saved.push(el.download ?? ""),
      };
      return el;
    },
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { pdfViewerEnabled: pdfViewer });
  vi.stubGlobal("window", { matchMedia: (q: string) => ({ matches: q === "(any-pointer: fine)" && !touchOnly }) });
  return { doc, saved, frames };
}

describe("E-70 print a generated PDF", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens the print dialog with the file's name as the suggested name, then puts the page title back", () => {
    let titleAtPrint = "";
    const print = vi.fn(() => void (titleAtPrint = b.doc.title));
    const b = browser({ print });
    printPdf(PDF, NAME);
    expect(b.frames[0].src).toMatch(/^blob:/);
    expect(print).not.toHaveBeenCalled(); // only once the PDF has loaded
    b.frames[0].load();
    expect(print).toHaveBeenCalledOnce();
    expect(titleAtPrint).toBe("2026-12-01_Acme_Proposal_v1.0");
    vi.advanceTimersByTime(5_000);
    expect(b.doc.title).toBe("Proposal — BIZmaster OS");
    expect(b.saved).toEqual([]);
  });

  it("keeps one print frame, and a second print in quick succession still restores the real page title", () => {
    const b = browser();
    printPdf(PDF, NAME);
    b.frames[0].load();
    printPdf(PDF, "Second.pdf");
    expect(b.frames[0].removed).toBe(true);
    b.frames[1].load();
    expect(b.doc.title).toBe("Second");
    vi.advanceTimersByTime(5_000);
    expect(b.doc.title).toBe("Proposal — BIZmaster OS");
  });

  it("leaves a title set by the next page alone", () => {
    const b = browser();
    printPdf(PDF, NAME);
    b.frames[0].load();
    b.doc.title = "Pipeline";
    vi.advanceTimersByTime(5_000);
    expect(b.doc.title).toBe("Pipeline");
  });

  it.each([
    ["has no PDF viewer", { pdfViewer: false }],
    ["is a phone or tablet", { touchOnly: true }],
  ])("saves the file when the browser %s", (_, opts) => {
    const b = browser(opts);
    printPdf(PDF, NAME);
    expect(b.frames).toEqual([]);
    expect(b.saved).toEqual([NAME]);
  });

  it("saves the file when the browser refuses to print the frame", () => {
    const b = browser({
      print: () => {
        throw new Error("cross-origin frame");
      },
    });
    printPdf(PDF, NAME);
    b.frames[0].load();
    expect(b.saved).toEqual([NAME]);
    expect(b.frames[0].removed).toBe(true);
    expect(b.doc.title).toBe("Proposal — BIZmaster OS");
  });

  it("the CSP allows a blob: frame and still refuses plugins and being framed (11.4)", async () => {
    const [{ headers }] = (await nextConfig("phase-development-server").headers?.()) ?? [];
    const csp = headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    expect(csp).toContain("frame-src 'self' blob:");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });
});
