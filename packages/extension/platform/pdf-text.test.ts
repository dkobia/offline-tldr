import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { pdfArticle, pdfPagesNote } from "@offline-tldr/core";
import { PdfReadError, readPdfText } from "./pdf-text";

const NOTICE_BYTES = readFileSync(new URL("../../../fixtures/pdfs/allotment-notice.pdf", import.meta.url));

/** A fresh copy each time: pdf.js takes the buffer it is given (it moves to its worker). */
function notice(): Uint8Array {
  return new Uint8Array(NOTICE_BYTES);
}

describe("readPdfText", () => {
  it("reads an authored three-page PDF into lines and its metadata title, which core makes an article", async () => {
    const content = await readPdfText(pdfjs, notice(), { maxPages: 300 });
    expect(content.numPages).toBe(3);
    expect(content.pages).toHaveLength(3);
    expect(content.title).toBe("Millbrook Allotments: Water and Plot Rules 2026");
    expect(content.pages[0]?.[0]).toMatchObject({ text: "Millbrook Allotment Association · Members' notice", x: 72, y: 805, size: 8 });

    const article = pdfArticle(content, "https://example.org/files/notice.pdf");
    expect(article?.title).toBe("Millbrook Allotments: Water and Plot Rules 2026");
    const text = article?.text ?? "";
    // The running header and the "Page N of 3" footers are gone; the headings are paragraphs of their own.
    expect(text).not.toContain("Members' notice");
    expect(text).not.toMatch(/Page \d of 3/);
    expect(text.split("\n\n").slice(0, 3)).toEqual([
      "Water and Plot Rules for 2026",
      "This notice sets out the changes the committee agreed at the autumn meeting, which take effect from the first of March. Every plot holder should read it before the new season begins, because two of the changes affect how water is shared across the site during dry spells.",
      "Water",
    ]);
    // Words the layout hyphenated at line ends are whole again.
    expect(text).toContain("Uncovered containers will be emptied by the committee");
    expect(text).not.toMatch(/\p{Ll}- \p{Ll}/u);
    expect(text.endsWith("The next general meeting is on the twelfth of April in the village hall, starting at half past seven.")).toBe(true);
  });

  it("reads only the first pages of a long PDF, saying how many it has", async () => {
    const content = await readPdfText(pdfjs, notice(), { maxPages: 2 });
    expect(content.pages).toHaveLength(2);
    expect(content.numPages).toBe(3);
    expect(pdfPagesNote(content)).toBe("This PDF has 3 pages; only the first 2 were read.");
  });

  it("rejects bytes pdf.js cannot open as unreadable", async () => {
    const error = await readPdfText(pdfjs, new TextEncoder().encode("%PDF-1.4\nnot really a PDF"), { maxPages: 300 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PdfReadError);
    expect((error as PdfReadError).reason).toBe("unreadable");
  });

  it("stops when the run is stopped", async () => {
    const abort = new AbortController();
    abort.abort(new Error("stopped"));
    await expect(readPdfText(pdfjs, notice(), { maxPages: 300, signal: abort.signal })).rejects.toThrow("stopped");
  });
});
