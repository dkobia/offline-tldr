// Reads a PDF's text with pdf.js: the metadata title, and each page's text
// items as lines (core's pdfPageLines), up to a page limit. Runs in an
// extension document (Chrome's offscreen document), never in a web page; the
// tests and evals run it on authored PDFs in node. pdf.js is passed in, so
// the browser and node builds of the same pinned version both fit.

import { pdfPageLines, type PdfContent, type PdfTextItem } from "@offline-tldr/core";

/** Why a PDF could not be read: it needs a password, or it is not a PDF pdf.js can open. */
export class PdfReadError extends Error {
  constructor(readonly reason: "password" | "unreadable") {
    super(reason === "password" ? "the PDF is password-protected" : "the PDF could not be opened");
    this.name = "PdfReadError";
  }
}

/** The part of pdf.js this reads with (its getDocument), structurally. */
export interface PdfJs {
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfJsDocument>; destroy(): Promise<void> };
}

interface PdfJsDocument {
  numPages: number;
  getMetadata(): Promise<{ info?: unknown }>;
  getPage(number: number): Promise<{ getTextContent(): Promise<{ items: readonly unknown[] }>; cleanup(): unknown }>;
}

export interface ReadPdfOptions {
  /** The most pages to read, from the first. */
  maxPages: number;
  /** Where pdf.js finds its character maps (needed for some CJK fonts); none in node. */
  cMapUrl?: string;
  signal?: AbortSignal;
}

/**
 * The PDF's text, page by page as lines, with its metadata title. Images,
 * fonts, and scripts in the PDF are never rendered or run: only text is
 * asked for. Rejects with PdfReadError when pdf.js cannot open it, and with
 * the signal's reason when aborted. pdf.js takes `data`'s buffer (it moves
 * to its worker), so the caller must not use it afterwards.
 */
export async function readPdfText(pdfjs: PdfJs, data: Uint8Array, { maxPages, cMapUrl, signal }: ReadPdfOptions): Promise<PdfContent> {
  signal?.throwIfAborted();
  const task = pdfjs.getDocument({
    data,
    ...(cMapUrl === undefined ? {} : { cMapUrl, cMapPacked: true }),
    // Text only: no fonts loaded into the document, no wasm image decoders,
    // no scripting, and no network (the bytes are all it has).
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    verbosity: 0,
  });
  const abort = () => void task.destroy();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    let doc: PdfJsDocument;
    try {
      doc = await task.promise;
    } catch (error) {
      signal?.throwIfAborted();
      throw new PdfReadError((error as { name?: unknown })?.name === "PasswordException" ? "password" : "unreadable");
    }
    const metadata = await doc.getMetadata().catch(() => ({ info: undefined }));
    const title = (metadata.info as { Title?: unknown } | undefined)?.Title;
    const pages: PdfContent["pages"] = [];
    const count = Math.min(doc.numPages, maxPages);
    for (let number = 1; number <= count; number += 1) {
      signal?.throwIfAborted();
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      pages.push(pdfPageLines(content.items.flatMap(textItem)));
      page.cleanup();
    }
    const result: PdfContent = { pages, numPages: doc.numPages };
    if (typeof title === "string" && title.trim().length > 0) {
      result.title = title.trim();
    }
    return result;
  } finally {
    signal?.removeEventListener("abort", abort);
    // Frees the document and its worker-side state, read or not.
    await task.destroy().catch(() => {});
  }
}

/** A pdf.js text item as core reads it; marked-content markers carry no text and are skipped. */
function textItem(item: unknown): PdfTextItem[] {
  const { str, transform, width, height } = (item ?? {}) as { str?: unknown; transform?: unknown; width?: unknown; height?: unknown };
  if (typeof str !== "string" || !Array.isArray(transform)) {
    return [];
  }
  const x = Number(transform[4]);
  const y = Number(transform[5]);
  // The item's height is its font size; a run drawn without one falls back to the transform's scale.
  const size = typeof height === "number" && height > 0 ? height : Math.hypot(Number(transform[2]), Number(transform[3]));
  return [{ str, x, y, width: typeof width === "number" ? width : 0, height: size }];
}
