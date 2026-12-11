import { afterEach, describe, expect, it, vi } from "vitest";
import { createOffscreenPdfReader, OFFSCREEN_PDF_PORT, type OffscreenApi, type OffscreenPort, type OffscreenReadRequest } from "./offscreen-pdf";
import type { PdfReadResult } from "./types";

const RESULT: PdfReadResult = { ok: true, content: { pages: [], numPages: 0 } };

/**
 * Chrome's offscreen API as the reader sees it: a document that, once
 * created, connects after `connectAfter` ms (or never) and answers each
 * request with RESULT. Every call is logged in order.
 */
function fakeApi({ leftover = false, connectAfter = 0 as number | null, createAfter = 0 } = {}) {
  const log: string[] = [];
  const listeners = new Set<(port: OffscreenPort) => void>();
  const posted: OffscreenReadRequest[] = [];
  let exists = leftover;
  const api: OffscreenApi = {
    async hasDocument() {
      log.push("has");
      return exists;
    },
    async createDocument() {
      log.push("create");
      await new Promise((resolve) => setTimeout(resolve, createAfter));
      exists = true;
      if (connectAfter !== null) {
        setTimeout(() => {
          if (!exists) {
            return; // closed before it could connect
          }
          const answers: ((message: PdfReadResult) => void)[] = [];
          const port: OffscreenPort = {
            name: OFFSCREEN_PDF_PORT,
            postMessage(message) {
              posted.push(message);
              queueMicrotask(() => answers.forEach((answer) => answer(RESULT)));
            },
            onMessage: { addListener: (listener) => answers.push(listener) },
            onDisconnect: { addListener: () => {} },
          };
          log.push("connect");
          listeners.forEach((listener) => listener(port));
        }, connectAfter);
      }
    },
    async closeDocument() {
      log.push(exists ? "close" : "close-none");
      exists = false;
    },
    onConnect(listener) {
      log.push("listen");
      listeners.add(listener);
      return () => {
        log.push("unlisten");
        listeners.delete(listener);
      };
    },
  };
  return { api, log, posted, listeners, documentExists: () => exists };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createOffscreenPdfReader", () => {
  it("creates a document, sends it the PDF, and closes it after the answer", async () => {
    const fake = fakeApi();
    expect(await createOffscreenPdfReader(fake.api).read("JVBERi0=", { maxPages: 300 })).toEqual(RESULT);
    expect(fake.posted).toEqual([{ type: "read-pdf", data: "JVBERi0=", maxPages: 300 }]);
    expect(fake.log).toEqual(["has", "listen", "create", "connect", "unlisten", "close"]);
    expect(fake.listeners.size).toBe(0);
  });

  it("closes a document left by an earlier read before it listens, so the leftover never answers", async () => {
    const fake = fakeApi({ leftover: true });
    await createOffscreenPdfReader(fake.api).read("x", { maxPages: 1 });
    expect(fake.log.slice(0, 4)).toEqual(["has", "close", "listen", "create"]);
  });

  it("stops at once when the reader stops while the document is starting, sending nothing, and closes it", async () => {
    const fake = fakeApi({ connectAfter: 50 });
    const abort = new AbortController();
    const read = createOffscreenPdfReader(fake.api).read("x", { maxPages: 1, signal: abort.signal });
    await vi.waitFor(() => expect(fake.log).toContain("create"), { interval: 1 });
    abort.abort(new Error("stopped"));
    await expect(read).rejects.toThrow("stopped");
    // Stopped then, not once the document had connected.
    expect(fake.log).not.toContain("connect");
    await vi.waitFor(() => expect(fake.log.at(-1)).toBe("close"));
    // Closed without waiting for the document to connect (or time out).
    expect(fake.log).toEqual(["has", "listen", "create", "unlisten", "close"]);
    expect(fake.posted).toEqual([]);
    expect(fake.listeners.size).toBe(0);
  });

  it("closes a document that was still being created when the read stopped", async () => {
    const fake = fakeApi({ createAfter: 100 });
    const abort = new AbortController();
    const read = createOffscreenPdfReader(fake.api).read("x", { maxPages: 1, signal: abort.signal });
    await vi.waitFor(() => expect(fake.log).toContain("create"), { interval: 1 });
    abort.abort(new Error("stopped"));
    await expect(read).rejects.toThrow("stopped");
    await vi.waitFor(() => expect(fake.log.at(-1)).toBe("close"));
    expect(fake.documentExists()).toBe(false);
  });

  it("gives up on a document that never connects, clearing its timer", async () => {
    vi.useFakeTimers();
    const fake = fakeApi({ connectAfter: null });
    const read = createOffscreenPdfReader(fake.api, 1000).read("x", { maxPages: 1 });
    read.catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    await expect(read).rejects.toThrow("the PDF reader did not start");
    expect(fake.log.at(-1)).toBe("close");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer behind when the document fails to be created", async () => {
    vi.useFakeTimers();
    const fake = fakeApi();
    fake.api.createDocument = async () => {
      throw new Error("no offscreen document");
    };
    await expect(createOffscreenPdfReader(fake.api).read("x", { maxPages: 1 })).rejects.toThrow("no offscreen document");
    expect(vi.getTimerCount()).toBe(0);
    expect(fake.listeners.size).toBe(0);
  });

  it("lets the next read run after a stopped one, including one stopped while it waited its turn", async () => {
    const fake = fakeApi({ connectAfter: 200 });
    const reader = createOffscreenPdfReader(fake.api);
    const first = new AbortController();
    const waiting = new AbortController();
    const stopped = reader.read("first", { maxPages: 1, signal: first.signal });
    const queued = reader.read("queued", { maxPages: 1, signal: waiting.signal });
    const next = reader.read("next", { maxPages: 1 });
    waiting.abort(new Error("stopped while waiting"));
    await expect(queued).rejects.toThrow("stopped while waiting");
    // At once: the read ahead of it is still waiting for its document.
    expect(fake.log).not.toContain("connect");
    first.abort(new Error("stopped"));
    await expect(stopped).rejects.toThrow("stopped");
    expect(await next).toEqual(RESULT);
    expect(fake.posted.map((request) => request.data)).toEqual(["next"]);
  });
});
