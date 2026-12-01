/**
 * A generated PDF goes straight to the browser's print dialog (E-70), where the user prints it or picks "Save as PDF".
 * Browsers that can't print a PDF from a page (phones, Firefox, Chrome set to download PDFs) save the file instead.
 */

const FRAME_ID = "print-pdf-frame";
/** Long enough to finish with the dialog; closing it fires no event, so the frame can't be removed on that. */
const KEEP_FRAME_MS = 10 * 60_000;
/** The dialog reads the page title once, as it opens, for the file name it suggests. */
const KEEP_TITLE_MS = 2_000;

/** Saves a file the page already holds. */
export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function canPrint(): boolean {
  // any-pointer: a laptop with a touchscreen has a mouse or trackpad too; a phone has neither.
  return navigator.pdfViewerEnabled === true && window.matchMedia("(any-pointer: fine)").matches;
}

let restoreTitle = () => {};

/** The print dialog names the file after the page title, so the page carries the file's name while it opens. */
function setPrintTitle(printTitle: string) {
  restoreTitle();
  const pageTitle = document.title;
  document.title = printTitle;
  const restore = () => {
    // Left alone if the user has opened another page meanwhile, which set its own title.
    if (document.title === printTitle) document.title = pageTitle;
  };
  restoreTitle = restore;
  setTimeout(restore, KEEP_TITLE_MS);
}

/** Opens the print dialog for `pdf`. `name` is the file name "Save as PDF" suggests. */
export function printPdf(pdf: Blob, name: string) {
  if (!canPrint()) return saveFile(pdf, name);

  document.getElementById(FRAME_ID)?.remove();
  // A blob: frame, not the API route: our own responses refuse to be framed (X-Frame-Options, next.config.ts).
  const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
  const frame = document.createElement("iframe");
  frame.id = FRAME_ID;
  frame.title = name;
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  // Zero-sized rather than display:none, which Chrome prints but not every browser does.
  Object.assign(frame.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });

  frame.addEventListener(
    "load",
    () => {
      try {
        const view = frame.contentWindow;
        if (!view) throw new Error("no print frame");
        setPrintTitle(name.replace(/\.pdf$/i, ""));
        view.focus();
        view.print();
      } catch {
        // The browser keeps its PDF viewer out of reach (Firefox) or blocked the frame: the user still gets the file.
        restoreTitle();
        frame.remove();
        saveFile(pdf, name);
      }
    },
    { once: true },
  );
  setTimeout(() => {
    frame.remove();
    URL.revokeObjectURL(url);
  }, KEEP_FRAME_MS);
  frame.src = url;
  document.body.append(frame);
}
