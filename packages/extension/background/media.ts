// What the background makes of the content script's answer to
// "extract-article": an article (a page's, a video's transcript, or a PDF
// read through Platform.pdfReader), or why there is none, in plain words.
// Parameterized over the reader so it is testable with a fake.

import { MAX_PDF_BYTES, MAX_PDF_PAGES, pdfArticle, pdfPagesNote, type ExtractedArticle } from "@offline-tldr/core";
import type { ExtractArticleResponse, MediaError, MediaKind, SummarizeErrorCode } from "@offline-tldr/shared";
import type { PdfReader } from "../platform/types";
import { toBase64 } from "../lib/base64";
import { hasPdfSignature, readCapped } from "../lib/pdf-bytes";

export type ArticleOutcome =
  | {
      ok: true;
      article: ExtractedArticle;
      /** Set for a video or a PDF: their text was fetched, so a question reuses it instead of fetching again. */
      media?: MediaKind;
      /** Shown with the summary (a PDF longer than the pages read). */
      note?: string;
    }
  | { ok: false; code: SummarizeErrorCode; message: string };

/** What auto mode says on a video or PDF, which it never fetches. */
export const NEEDS_CLICK: Readonly<Record<MediaKind, string>> = {
  video: "Click Summarize to read this video’s transcript.",
  pdf: "Click Summarize to read this PDF.",
};

export const NO_CONTENT_MESSAGE = "No readable article text found on this page.";
export const PDF_NO_TEXT = "This PDF has no text to read (it may be scanned images).";
export const PDF_READER_FAILED = "The PDF reader stopped before it finished. Try again.";
export const PDF_UNSUPPORTED = "Reading PDFs isn’t supported in this browser yet.";
/** A local PDF the background could not load while the browser forbids the extension file:// URLs. */
export const PDF_FILE_ACCESS_OFF =
  "This PDF file could not be read. Turn on “Allow access to file URLs” for Offline TL;DR in the browser’s extension settings, then try again.";
/** A local PDF the background could not load, with file access on: gone, moved, or unreadable. */
export const PDF_FILE_UNREADABLE = "This PDF file could not be read from this computer. Check that it is still there, then reload the tab and try again.";

const MEDIA_FAILURES: Readonly<Record<Exclude<MediaError, "needs-reader">, { code: SummarizeErrorCode; message: string }>> = {
  "no-captions": { code: "transcript-unavailable", message: "This video has no captions to read." },
  "transcript-refused": {
    code: "transcript-unavailable",
    message: "This video’s transcript could not be read. Open “Show transcript” under the video, then try again.",
  },
  // The open transcript panel may show another video's lines (YouTube keeps it across moves inside the site).
  "transcript-stale": {
    code: "transcript-unavailable",
    message: "The open transcript may be from another video. Reload the page, open “Show transcript” under the video, then try again.",
  },
  "too-large": { code: "pdf-unreadable", message: "This PDF is larger than 25 MB, too large to read." },
  "fetch-failed": { code: "pdf-unreadable", message: "This PDF could not be loaded again from its address. Reload the tab and try again." },
  "not-pdf": { code: "pdf-unreadable", message: "This tab’s PDF could not be read." },
};

const PDF_READ_FAILURES = {
  password: "This PDF is password-protected, so it can’t be read.",
  unreadable: "This PDF could not be read; it may be damaged.",
} as const;

/**
 * How the background loads a PDF open from this computer: the browser's
 * fetch (an extension may fetch file:// URLs when the reader allows it,
 * which a web page's content script never may), and whether that switch is
 * on, asked only once a load has failed.
 */
export interface LocalFiles {
  fetch(url: string, init: { signal?: AbortSignal }): Promise<Response>;
  fileSchemeAccess(): Promise<boolean | undefined>;
}

/**
 * The article in an extract reply. A PDF's bytes are read through `reader`
 * (absent on a browser without one); a local PDF's are loaded first through
 * `files`. A read the signal aborts rejects, and the run, already stopped,
 * posts nothing.
 */
export async function articleFrom(
  response: ExtractArticleResponse | undefined,
  { url, asked, reader, files, signal }: { url: string; asked: boolean; reader: PdfReader | undefined; files?: LocalFiles; signal?: AbortSignal },
): Promise<ArticleOutcome> {
  if (!response || typeof response !== "object") {
    return { ok: false, code: "no-content", message: NO_CONTENT_MESSAGE };
  }
  if (response.ok) {
    if ("article" in response) {
      return response.media === "video" ? { ok: true, article: response.article, media: "video" } : { ok: true, article: response.article };
    }
    if (!asked) {
      // The background's own word on whether the reader asked, not the
      // content script's: without it, no file is read from disk and no PDF
      // is parsed, whatever the reply carries.
      return { ok: false, code: "needs-click", message: NEEDS_CLICK.pdf };
    }
    if ("localPdf" in response) {
      return readLocalPdf(response.localPdf.url, url, reader, files, signal);
    }
    return readPdf(response.pdf.data, url, reader, signal);
  }
  if (response.error === "no-content") {
    return { ok: false, code: "no-content", message: NO_CONTENT_MESSAGE };
  }
  if (response.error === "needs-reader") {
    return { ok: false, code: "needs-click", message: NEEDS_CLICK[response.media] };
  }
  return { ok: false, ...(MEDIA_FAILURES[response.error] ?? { code: "no-content", message: NO_CONTENT_MESSAGE }) };
}

/**
 * A PDF open from this computer, loaded here from the page's own file://
 * address (never any other: it must be a file: URL, and the page the run is
 * for), at most MAX_PDF_BYTES, then read as any PDF. Only a load that fails
 * asks whether file access is off, so the words name the switch only then.
 */
async function readLocalPdf(
  reported: string,
  url: string,
  reader: PdfReader | undefined,
  files: LocalFiles | undefined,
  signal?: AbortSignal,
): Promise<ArticleOutcome> {
  if (!reader || !files) {
    return { ok: false, code: "pdf-unreadable", message: PDF_UNSUPPORTED };
  }
  const address = withoutHash(reported);
  if (!address.startsWith("file:") || address !== withoutHash(url)) {
    return { ok: false, ...MEDIA_FAILURES["not-pdf"] };
  }
  let bytes: Uint8Array | "too-large";
  try {
    const response = await files.fetch(address, signal ? { signal } : {});
    if (!response.ok && response.status !== 0) {
      throw new Error(`status ${response.status}`);
    }
    bytes = await readCapped(response, MAX_PDF_BYTES);
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    const access = await files.fileSchemeAccess().catch(() => undefined);
    return { ok: false, code: "pdf-unreadable", message: access === false ? PDF_FILE_ACCESS_OFF : PDF_FILE_UNREADABLE };
  }
  if (bytes === "too-large") {
    return { ok: false, ...MEDIA_FAILURES["too-large"] };
  }
  if (!hasPdfSignature(bytes)) {
    return { ok: false, ...MEDIA_FAILURES["not-pdf"] };
  }
  return readPdf(toBase64(bytes), url, reader, signal);
}

/** An address without its fragment (Chrome's viewer may add `#page=2`). */
function withoutHash(address: string): string {
  try {
    const parsed = new URL(address);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return "";
  }
}

async function readPdf(data: string, url: string, reader: PdfReader | undefined, signal?: AbortSignal): Promise<ArticleOutcome> {
  if (!reader) {
    return { ok: false, code: "pdf-unreadable", message: PDF_UNSUPPORTED };
  }
  let read: Awaited<ReturnType<PdfReader["read"]>>;
  try {
    read = await reader.read(data, signal ? { maxPages: MAX_PDF_PAGES, signal } : { maxPages: MAX_PDF_PAGES });
  } catch (error) {
    // A stop is the run's to handle; anything else (the reader's document
    // failing to start) is this PDF not read, not a model error.
    if (signal?.aborted) {
      throw error;
    }
    return { ok: false, code: "pdf-unreadable", message: PDF_READER_FAILED };
  }
  if (!read.ok) {
    return { ok: false, code: "pdf-unreadable", message: PDF_READ_FAILURES[read.reason] };
  }
  const article = pdfArticle(read.content, url);
  if (!article) {
    return { ok: false, code: "pdf-unreadable", message: PDF_NO_TEXT };
  }
  const note = pdfPagesNote(read.content);
  return note === null ? { ok: true, article, media: "pdf" } : { ok: true, article, media: "pdf", note };
}
