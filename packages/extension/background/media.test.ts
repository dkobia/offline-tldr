import { describe, expect, it, vi } from "vitest";
import { MAX_PDF_PAGES, type PdfContent, type PdfLine } from "@offline-tldr/core";
import type { PdfReader, PdfReadResult } from "../platform/types";
import { readFileSync } from "node:fs";
import { NEEDS_CLICK, PDF_FILE_ACCESS_OFF, PDF_FILE_UNREADABLE, PDF_NO_TEXT, PDF_READER_FAILED, PDF_UNSUPPORTED, articleFrom, type LocalFiles } from "./media";

const URL = "https://example.org/files/notice.pdf";

function line(text: string, y: number): PdfLine {
  return { text, x: 72, end: 500, y, size: 10 };
}

function reader(result: PdfReadResult | Error): PdfReader & { calls: { data: string; maxPages: number }[] } {
  const calls: { data: string; maxPages: number }[] = [];
  return {
    calls,
    read: vi.fn(async (data: string, { maxPages }: { maxPages: number }) => {
      calls.push({ data, maxPages });
      if (result instanceof Error) {
        throw result;
      }
      return result;
    }),
  };
}

const CONTENT: PdfContent = { pages: [[line("Hoses may be used before nine in the morning or after seven.", 700)]], numPages: 1, title: "Water rules" };

describe("articleFrom", () => {
  it("passes a page's article through, marking a video's for reuse by questions", async () => {
    const article = { title: "T", text: "Body" };
    expect(await articleFrom({ ok: true, article }, { asked: true, url: URL, reader: undefined })).toEqual({ ok: true, article });
    expect(await articleFrom({ ok: true, article, media: "video" }, { asked: true, url: URL, reader: undefined })).toEqual({ ok: true, article, media: "video" });
  });

  it("has a PDF's bytes read by the platform's reader, first pages only, and makes them an article", async () => {
    const pdf = reader({ ok: true, content: CONTENT });
    expect(await articleFrom({ ok: true, pdf: { data: "JVBERi0=" } }, { asked: true, url: URL, reader: pdf })).toEqual({
      ok: true,
      media: "pdf",
      article: { title: "Water rules", text: "Hoses may be used before nine in the morning or after seven." },
    });
    expect(pdf.calls).toEqual([{ data: "JVBERi0=", maxPages: MAX_PDF_PAGES }]);
  });

  it("notes a PDF longer than the pages read", async () => {
    const pdf = reader({ ok: true, content: { ...CONTENT, numPages: 412 } });
    expect(await articleFrom({ ok: true, pdf: { data: "x" } }, { asked: true, url: URL, reader: pdf })).toMatchObject({ ok: true, note: "This PDF has 412 pages; only the first 1 were read." });
  });

  it("says a scanned PDF has no text, and a locked or damaged one cannot be read", async () => {
    expect(await articleFrom({ ok: true, pdf: { data: "x" } }, { asked: true, url: URL, reader: reader({ ok: true, content: { pages: [[], []], numPages: 2 } }) })).toEqual({
      ok: false,
      code: "pdf-unreadable",
      message: PDF_NO_TEXT,
    });
    expect(await articleFrom({ ok: true, pdf: { data: "x" } }, { asked: true, url: URL, reader: reader({ ok: false, reason: "password" }) })).toEqual({
      ok: false,
      code: "pdf-unreadable",
      message: "This PDF is password-protected, so it can’t be read.",
    });
    expect(await articleFrom({ ok: true, pdf: { data: "x" } }, { asked: true, url: URL, reader: reader({ ok: false, reason: "unreadable" }) })).toMatchObject({ ok: false, code: "pdf-unreadable" });
  });

  it("says when the browser has no PDF reader, or the reader failed to start", async () => {
    expect(await articleFrom({ ok: true, pdf: { data: "x" } }, { asked: true, url: URL, reader: undefined })).toEqual({ ok: false, code: "pdf-unreadable", message: PDF_UNSUPPORTED });
    expect(await articleFrom({ ok: true, pdf: { data: "x" } }, { asked: true, url: URL, reader: reader(new Error("no document")) })).toEqual({
      ok: false,
      code: "pdf-unreadable",
      message: PDF_READER_FAILED,
    });
  });

  it("lets a stop reach the run instead of reporting it as a failed read", async () => {
    const abort = new AbortController();
    abort.abort(new Error("stopped"));
    await expect(articleFrom({ ok: true, pdf: { data: "x" } }, { asked: true, url: URL, reader: reader(new Error("stopped")), signal: abort.signal })).rejects.toThrow("stopped");
  });

  it("asks for a click on a video or PDF an auto run reached, quietly", async () => {
    expect(await articleFrom({ ok: false, error: "needs-reader", media: "video" }, { asked: true, url: URL, reader: undefined })).toEqual({ ok: false, code: "needs-click", message: NEEDS_CLICK.video });
    expect(await articleFrom({ ok: false, error: "needs-reader", media: "pdf" }, { asked: true, url: URL, reader: undefined })).toEqual({ ok: false, code: "needs-click", message: NEEDS_CLICK.pdf });
    expect(NEEDS_CLICK).toEqual({ video: "Click Summarize to read this video’s transcript.", pdf: "Click Summarize to read this PDF." });
  });

  it("puts each video or PDF failure in plain words that say what to do", async () => {
    const cases = [
      ["no-captions", "video", "transcript-unavailable", "This video has no captions to read."],
      ["transcript-refused", "video", "transcript-unavailable", "Open “Show transcript” under the video"],
      ["transcript-stale", "video", "transcript-unavailable", "may be from another video. Reload the page"],
      ["too-large", "pdf", "pdf-unreadable", "larger than 25 MB"],
      ["fetch-failed", "pdf", "pdf-unreadable", "Reload the tab"],
      ["not-pdf", "pdf", "pdf-unreadable", "could not be read"],
    ] as const;
    for (const [error, media, code, words] of cases) {
      const outcome = await articleFrom({ ok: false, error, media }, { asked: true, url: URL, reader: undefined });
      expect(outcome, error).toMatchObject({ ok: false, code });
      expect(outcome.ok ? "" : outcome.message, error).toContain(words);
    }
  });

  describe("a PDF open from this computer", () => {
    const FILE = "file:///Users/someone/water%20rules.pdf";
    const PDF = new Uint8Array(readFileSync(new globalThis.URL("../../../fixtures/pdfs/allotment-notice.pdf", import.meta.url)));
    const local = { ok: true, localPdf: { url: FILE } } as const;

    /** Files served from memory; `access` is Chrome's "Allow access to file URLs". */
    function files(serve: (url: string) => Response | Promise<Response>, access: boolean | undefined = true): LocalFiles & { fetched: string[]; asked: number } {
      const state = {
        fetched: [] as string[],
        asked: 0,
        fetch: async (url: string) => {
          state.fetched.push(url);
          return serve(url);
        },
        fileSchemeAccess: async () => {
          state.asked += 1;
          return access;
        },
      };
      return state;
    }

    it("is loaded by the background from the page's own address and read like any PDF", async () => {
      const served = files(() => new Response(PDF));
      const pdf = reader({ ok: true, content: CONTENT });
      const outcome = await articleFrom(local, { asked: true, url: FILE, reader: pdf, files: served });
      expect(outcome).toMatchObject({ ok: true, media: "pdf", article: { title: "Water rules" } });
      expect(served.fetched).toEqual([FILE]);
      expect(pdf.calls[0]?.data.startsWith("JVBERi")).toBe(true);
      expect(served.asked).toBe(0);
    });

    it("ignores the viewer's #page fragment, and loads nothing but the run's own file: page", async () => {
      const served = files(() => new Response(PDF));
      await articleFrom({ ok: true, localPdf: { url: `${FILE}#page=2` } }, { asked: true, url: FILE, reader: reader({ ok: true, content: CONTENT }), files: served });
      expect(served.fetched).toEqual([FILE]);
      for (const [reported, page] of [
        ["https://example.org/notice.pdf", "https://example.org/notice.pdf"],
        ["file:///Users/someone/other.pdf", FILE],
      ] as const) {
        const none = files(() => new Response(PDF));
        expect(await articleFrom({ ok: true, localPdf: { url: reported } }, { asked: true, url: page, reader: reader({ ok: true, content: CONTENT }), files: none })).toMatchObject({ ok: false, code: "pdf-unreadable" });
        expect(none.fetched).toEqual([]);
      }
    });

    it("names the file-access switch only when the load failed and the switch is off", async () => {
      const blocked = () => Promise.reject(new TypeError("Failed to fetch"));
      expect(await articleFrom(local, { asked: true, url: FILE, reader: reader({ ok: true, content: CONTENT }), files: files(blocked, false) })).toEqual({ ok: false, code: "pdf-unreadable", message: PDF_FILE_ACCESS_OFF });
      expect(await articleFrom(local, { asked: true, url: FILE, reader: reader({ ok: true, content: CONTENT }), files: files(blocked, true) })).toEqual({ ok: false, code: "pdf-unreadable", message: PDF_FILE_UNREADABLE });
      expect(PDF_FILE_UNREADABLE).not.toContain("Allow access");
    });

    it("stops loading at 25 MB, whatever the file claims, and refuses a file that is not a PDF", async () => {
      let pulled = 0;
      // 40 MB in 1 MB pieces, with no Content-Length to go by.
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          if (pulled > 40) {
            controller.close();
            return;
          }
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      });
      expect(await articleFrom(local, { asked: true, url: FILE, reader: reader({ ok: true, content: CONTENT }), files: files(() => new Response(endless)) })).toMatchObject({ ok: false, message: expect.stringContaining("larger than 25 MB") });
      expect(pulled).toBeLessThan(30);
      expect(await articleFrom(local, { asked: true, url: FILE, reader: reader({ ok: true, content: CONTENT }), files: files(() => new Response("<html>")) })).toMatchObject({ ok: false, code: "pdf-unreadable" });
    });

    it("says the browser cannot read PDFs where it has no reader, loading nothing", async () => {
      const served = files(() => new Response(PDF));
      expect(await articleFrom(local, { asked: true, url: FILE, reader: undefined, files: served })).toEqual({ ok: false, code: "pdf-unreadable", message: PDF_UNSUPPORTED });
      expect(served.fetched).toEqual([]);
    });

    it("reads no PDF, local or fetched, for a run the reader did not ask for, whatever the reply carries", async () => {
      const served = files(() => new Response(PDF));
      const pdf = reader({ ok: true, content: CONTENT });
      expect(await articleFrom({ ok: true, localPdf: { url: FILE } }, { asked: false, url: FILE, reader: pdf, files: served })).toEqual({ ok: false, code: "needs-click", message: NEEDS_CLICK.pdf });
      expect(await articleFrom({ ok: true, pdf: { data: "JVBERi0=" } }, { asked: false, url: URL, reader: pdf })).toEqual({ ok: false, code: "needs-click", message: NEEDS_CLICK.pdf });
      expect(served.fetched).toEqual([]);
      expect(pdf.calls).toEqual([]);
    });
  });

  it("treats a page without an article, or no answer at all, as nothing to read", async () => {
    expect(await articleFrom({ ok: false, error: "no-content" }, { asked: true, url: URL, reader: undefined })).toMatchObject({ ok: false, code: "no-content" });
    expect(await articleFrom(undefined, { asked: true, url: URL, reader: undefined })).toMatchObject({ ok: false, code: "no-content" });
  });
});
