// Chrome's PDF reader: pdf.js runs in an offscreen document (an extension
// page with no window), because the service worker cannot start pdf.js's
// worker. The document is created for one PDF and closed after it, so it
// holds nothing between reads. Reads go one at a time (Chrome allows one
// offscreen document per extension); a stopped read leaves the queue at
// once, and its document is closed before the next read starts.

import type { PdfReader, PdfReadResult } from "./types";

/** The offscreen document's page, built from platform/offscreen.ts. */
const OFFSCREEN_PAGE = "offscreen.html";
/** The port the offscreen document opens to take its one PDF. */
export const OFFSCREEN_PDF_PORT = "offscreen-pdf";
/** How long the document may take to load pdf.js and connect. */
const CONNECT_TIMEOUT_MS = 15_000;

/** What the background sends over the port: the PDF's bytes (base64) and how many pages to read. */
export interface OffscreenReadRequest {
  type: "read-pdf";
  data: string;
  maxPages: number;
}

/** The port the document connects with, as far as the reader uses it. */
export interface OffscreenPort {
  readonly name: string;
  postMessage(message: OffscreenReadRequest): void;
  onMessage: { addListener(listener: (message: PdfReadResult) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

/** The browser's offscreen document and runtime connections, as the reader uses them. */
export interface OffscreenApi {
  hasDocument(): Promise<boolean>;
  createDocument(): Promise<void>;
  closeDocument(): Promise<void>;
  /** Adds a listener for ports the extension's pages open; returns its removal. */
  onConnect(listener: (port: OffscreenPort) => void): () => void;
}

/** Chrome's offscreen API and runtime.onConnect, reached only when a PDF is read. */
export function chromeOffscreenApi(): OffscreenApi {
  return {
    hasDocument: () => chrome.offscreen.hasDocument(),
    createDocument: () =>
      chrome.offscreen.createDocument({
        url: OFFSCREEN_PAGE,
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: "Reads the text of a PDF the user asked to summarize, with pdf.js in a web worker.",
      }),
    closeDocument: () => chrome.offscreen.closeDocument(),
    onConnect(listener) {
      const wrapped = (port: chrome.runtime.Port) => listener(port as unknown as OffscreenPort);
      chrome.runtime.onConnect.addListener(wrapped);
      return () => chrome.runtime.onConnect.removeListener(wrapped);
    },
  };
}

export function createOffscreenPdfReader(api: OffscreenApi, connectTimeoutMs = CONNECT_TIMEOUT_MS): PdfReader {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    read(data, options) {
      const run = queue.then(() => readOnce(api, data, options, connectTimeoutMs));
      queue = run.catch(() => {});
      // A read stopped while it waits for an earlier one ends now; its turn is then skipped.
      return options.signal ? Promise.race([run, abortion(options.signal)]) : run;
    },
  };
}

/** A promise that rejects with the signal's reason when it aborts (and never settles otherwise). */
function abortion(signal: AbortSignal): Promise<never> {
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  aborted.catch(() => {});
  return aborted;
}

async function readOnce(
  api: OffscreenApi,
  data: string,
  { maxPages, signal }: { maxPages: number; signal?: AbortSignal },
  connectTimeoutMs: number,
): Promise<PdfReadResult> {
  signal?.throwIfAborted();
  // A document left by a read that failed to close it would block creating
  // another, and must not answer for this read: it goes before anything listens.
  if (await api.hasDocument()) {
    await api.closeDocument().catch(() => {});
  }
  signal?.throwIfAborted();
  const stopped = signal ? abortion(signal) : new Promise<never>(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopListening: (() => void) | undefined;
  let creating: Promise<void> | undefined;
  try {
    const connected = new Promise<OffscreenPort>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("the PDF reader did not start")), connectTimeoutMs);
      stopListening = api.onConnect((port) => {
        if (port.name === OFFSCREEN_PDF_PORT) {
          resolve(port);
        }
      });
    });
    connected.catch(() => {});
    creating = api.createDocument();
    await Promise.race([creating, stopped]);
    const port = await Promise.race([connected, stopped]);
    clearTimeout(timer);
    signal?.throwIfAborted();
    return await Promise.race([
      stopped,
      new Promise<PdfReadResult>((resolve, reject) => {
        port.onMessage.addListener(resolve);
        port.onDisconnect.addListener(() => reject(new Error("the PDF reader stopped")));
        port.postMessage({ type: "read-pdf", data, maxPages });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    stopListening?.();
    // A document still being created when the read stopped is closed once it exists.
    await creating?.catch(() => {});
    await api.closeDocument().catch(() => {});
  }
}
