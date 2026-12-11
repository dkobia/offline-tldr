// The offscreen document's script (Chrome): reads one PDF's text with pdf.js
// and hands it back over the port the background waits on. An extension
// page, never a web page: the PDF's bytes came from the tab, and only its
// text goes back. Nothing in the PDF is rendered or run, and pdf.js fetches
// only its own files (its worker and character maps) from the extension.

import * as pdfjs from "pdfjs-dist";
import { fromBase64 } from "../lib/base64";
import { OFFSCREEN_PDF_PORT, type OffscreenReadRequest } from "./offscreen-pdf";
import { PdfReadError, readPdfText } from "./pdf-text";
import type { PdfReadResult } from "./types";

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdfjs/pdf.worker.mjs");

const port = chrome.runtime.connect({ name: OFFSCREEN_PDF_PORT });
port.onMessage.addListener((message: OffscreenReadRequest) => {
  if (message?.type !== "read-pdf") {
    return;
  }
  void read(message).then((result) => port.postMessage(result));
});

async function read({ data, maxPages }: OffscreenReadRequest): Promise<PdfReadResult> {
  try {
    const content = await readPdfText(pdfjs, fromBase64(data), { maxPages, cMapUrl: chrome.runtime.getURL("pdfjs/cmaps/") });
    return { ok: true, content };
  } catch (error) {
    return { ok: false, reason: error instanceof PdfReadError ? error.reason : "unreadable" };
  }
}
