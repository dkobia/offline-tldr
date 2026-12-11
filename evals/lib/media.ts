// Videos and PDFs as the extension reads them, for the evals: the content
// script's readMedia on an authored watch page or a PDF viewer page, with a
// fetch that answers from authored fixtures (the caption track, the PDF's
// bytes) and refuses anything else; then the background's articleFrom, with
// a PDF reader that runs the extension's own readPdfText on pdf.js in node.
// So an eval measures the same path a reader's click takes, minus the network.

import { readFile } from "node:fs/promises";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { loadHtml, parseHtml } from "offline-evals/dom";
import type { ExtractedArticle } from "../../packages/core/src/index";
import { articleFrom, type ArticleOutcome } from "../../packages/extension/background/media";
import { readMedia } from "../../packages/extension/content/media";
import { fromBase64 } from "../../packages/extension/lib/base64";
import { PdfReadError, readPdfText } from "../../packages/extension/platform/pdf-text";
import type { PdfReader } from "../../packages/extension/platform/types";

/**
 * A video: its authored watch page (under evals/fixtures/videos), its id,
 * and the caption track YouTube answers with, or none (YouTube refused it:
 * an empty reply, as when a proof-of-origin token is required).
 */
export interface VideoSource {
  readonly video: string;
  readonly id: string;
  readonly captions?: string;
}

/** A PDF under evals/fixtures/pdfs, shown in the browser's viewer. */
export interface PdfSource {
  readonly pdf: string;
}

export type MediaSource = VideoSource | PdfSource;

/** Where an authored PDF is served from in the evals; never fetched for real. */
const PDF_ORIGIN = "https://reports.example.org/files/";

/** The PDF reader as Chrome's offscreen document runs it, on pdf.js's node build. */
export const nodePdfReader: PdfReader = {
  async read(data, { maxPages, signal }) {
    try {
      return { ok: true, content: await readPdfText(pdfjs, fromBase64(data), signal ? { maxPages, signal } : { maxPages }) };
    } catch (error) {
      if (error instanceof PdfReadError) {
        return { ok: false, reason: error.reason };
      }
      throw error;
    }
  },
};

/** The URLs a media read fetched, in order, with the outcome. */
export interface MediaRead {
  readonly outcome: ArticleOutcome;
  readonly fetched: readonly string[];
  readonly pageUrl: string;
}

export async function readMediaSource(source: MediaSource): Promise<MediaRead> {
  const fetched: string[] = [];
  if ("video" in source) {
    const pageUrl = `https://www.youtube.com/watch?v=${source.id}`;
    const document = loadHtml(new URL(`../fixtures/videos/${source.video}`, import.meta.url));
    const captions = source.captions === undefined ? "" : await readFile(new URL(`../fixtures/videos/${source.captions}`, import.meta.url), "utf8");
    const fetch = async (url: string) => {
      fetched.push(url);
      return new URL(url).pathname === "/api/timedtext" ? new Response(captions, { status: 200 }) : new Response("", { status: 404 });
    };
    // A transcript panel in a fixture is one the reader opened on this video.
    const response = await readMedia({ document, url: pageUrl, fetch, transcriptPanelFor: (id) => id === source.id }, true);
    if (response === null) {
      throw new Error(`${source.video}: not read as a video`);
    }
    return { outcome: await articleFrom(response, { asked: true, url: pageUrl, reader: nodePdfReader }), fetched, pageUrl };
  }
  const pageUrl = `${PDF_ORIGIN}${source.pdf}`;
  const bytes = await readFile(new URL(`../fixtures/pdfs/${source.pdf}`, import.meta.url));
  // Chrome's viewer page: the PDF's address, a body of one <embed>.
  const document = parseHtml('<!doctype html><html><head></head><body><embed type="application/pdf" src="about:blank"></body></html>');
  const fetch = async (url: string) => {
    fetched.push(url);
    return url === pageUrl ? new Response(new Uint8Array(bytes), { status: 200, headers: { "content-length": String(bytes.length) } }) : new Response("", { status: 404 });
  };
  const response = await readMedia({ document, url: pageUrl, fetch, transcriptPanelFor: () => false }, true);
  if (response === null) {
    throw new Error(`${source.pdf}: not read as a PDF`);
  }
  return { outcome: await articleFrom(response, { asked: true, url: pageUrl, reader: nodePdfReader }), fetched, pageUrl };
}

/** The article a video or PDF gives; throws when it gives none. */
export async function mediaArticle(source: MediaSource): Promise<ExtractedArticle> {
  const { outcome } = await readMediaSource(source);
  if (!outcome.ok) {
    throw new Error(`${"video" in source ? source.video : source.pdf}: ${outcome.message}`);
  }
  return outcome.article;
}
