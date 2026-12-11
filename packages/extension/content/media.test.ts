import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { MAX_PDF_BYTES } from "@offline-tldr/core";
import type { ExtractArticleResponse } from "@offline-tldr/shared";
import { fromBase64 } from "../lib/base64";
import { mediaKind, readMedia, type MediaPage } from "./media";
import { watchTranscriptOwner } from "./transcript-owner";

function fixture(name: string): string {
  return readFileSync(new URL(`../../../fixtures/${name}`, import.meta.url), "utf8");
}

function doc(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

const WATCH = "https://www.youtube.com/watch?v=Orchard0001";
const CAPTIONS = JSON.stringify({
  events: [
    { tStartMs: 2000, segs: [{ utf8: "This tree has not been pruned" }] },
    { tStartMs: 5000, segs: [{ utf8: "for at least twenty years." }] },
  ],
});

/** A fetch that answers by URL and records every request and its options; anything unknown is a 404. */
function fakeFetch(routes: Record<string, () => Response | Promise<Response>>): MediaPage["fetch"] & { calls: string[]; inits: (RequestInit | undefined)[] } {
  const calls: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push(url);
    inits.push(init);
    const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    return route ? route[1]() : new Response("", { status: 404 });
  };
  return Object.assign(fetch, { calls, inits });
}

/** The transcript panel's lines are the current video's (what the content script's watch would say). */
const PANEL_OURS = { transcriptPanelFor: () => true };

function article(response: ExtractArticleResponse | null) {
  return response?.ok && "article" in response ? response.article : null;
}

describe("mediaKind", () => {
  it("tells videos and the PDF viewer from every other page", () => {
    expect(mediaKind({ document: doc("<html><body><p>Hi</p></body></html>"), url: WATCH })).toBe("video");
    expect(mediaKind({ document: doc('<html><body><embed type="application/pdf" src="about:blank"></body></html>'), url: "https://example.org/a.pdf" })).toBe("pdf");
    expect(mediaKind({ document: doc("<html><body><article>Text</article></body></html>"), url: "https://example.org/article" })).toBeNull();
  });
});

describe("readMedia", () => {
  it("leaves every other page to the DOM extractor, fetching nothing", async () => {
    const fetch = fakeFetch({});
    expect(await readMedia({ document: doc("<html><body><article>Text</article></body></html>"), url: "https://example.org/a", fetch, ...PANEL_OURS }, true)).toBeNull();
    expect(fetch.calls).toEqual([]);
  });

  it("fetches nothing for a video or a PDF until the reader asks: it says which click is needed", async () => {
    const fetch = fakeFetch({});
    expect(await readMedia({ document: doc(fixture("youtube/watch.html")), url: WATCH, fetch, ...PANEL_OURS }, false)).toEqual({ ok: false, error: "needs-reader", media: "video" });
    const viewer = doc('<html><body><embed type="application/pdf" src="about:blank"></body></html>');
    expect(await readMedia({ document: viewer, url: "https://example.org/a.pdf", fetch, ...PANEL_OURS }, false)).toEqual({ ok: false, error: "needs-reader", media: "pdf" });
    expect(fetch.calls).toEqual([]);
  });

  describe("a video", () => {
    it("reads the written captions in the page's language from the page's own origin, as an article", async () => {
      const fetch = fakeFetch({ "https://www.youtube.com/api/timedtext": () => new Response(CAPTIONS) });
      const response = await readMedia({ document: doc(fixture("youtube/watch.html")), url: WATCH, fetch, ...PANEL_OURS }, true);
      expect(fetch.calls).toEqual(["https://www.youtube.com/api/timedtext?v=Orchard0001&lang=en&fmt=json3"]);
      expect(response).toMatchObject({ ok: true, media: "video" });
      expect(article(response)).toEqual({
        title: "Pruning an old apple tree in three winters",
        lang: "en",
        timestamped: true,
        text: [
          "A video by Hedgerow Orchard Club.",
          "From the description: An overgrown apple tree can be brought back in three winters, taking out no more than a quarter of the wood each time. We show which branches go first and why.",
          "Transcript",
          "[0:02] This tree has not been pruned for at least twenty years.",
        ].join("\n\n"),
      });
    });

    it("asks for every request to stay on the page's origin, so a redirect elsewhere fails before leaving it", async () => {
      const stale = fixture("youtube/watch.html");
      const fetch = fakeFetch({
        "https://www.youtube.com/watch?v=Orchard0002": () => new Response(stale.replaceAll("Orchard0001", "Orchard0002")),
        "https://www.youtube.com/api/timedtext": () => new Response(CAPTIONS),
      });
      await readMedia({ document: doc(stale), url: "https://www.youtube.com/watch?v=Orchard0002", fetch, ...PANEL_OURS }, true);
      expect(fetch.calls).toHaveLength(2);
      for (const init of fetch.inits) {
        expect(init).toMatchObject({ mode: "same-origin", credentials: "same-origin" });
      }
    });

    it("fetches the watch page again when the page's player data is about the video before (an in-app move)", async () => {
      const stale = fixture("youtube/watch.html");
      const current = stale.replaceAll("Orchard0001", "Orchard0002").replace("Pruning an old apple tree in three winters\",", "Grafting in spring\",");
      const fetch = fakeFetch({
        "https://www.youtube.com/watch?v=Orchard0002": () => new Response(current),
        "https://www.youtube.com/api/timedtext": () => new Response(CAPTIONS),
      });
      const response = await readMedia({ document: doc(stale), url: "https://www.youtube.com/watch?v=Orchard0002", fetch, ...PANEL_OURS }, true);
      expect(fetch.calls).toEqual(["https://www.youtube.com/watch?v=Orchard0002", "https://www.youtube.com/api/timedtext?v=Orchard0002&lang=en&fmt=json3"]);
      expect(article(response)?.title).toBe("Grafting in spring");
    });

    it("reads the open transcript panel when YouTube answers the track with nothing", async () => {
      const page = fixture("youtube/watch.html").replace("</body>", `${fixture("youtube/transcript-panel.html").replace(/^[\s\S]*<body>/, "").replace(/<\/body>[\s\S]*$/, "")}</body>`);
      const fetch = fakeFetch({ "https://www.youtube.com/api/timedtext": () => new Response("") });
      const response = await readMedia({ document: doc(page), url: WATCH, fetch, ...PANEL_OURS }, true);
      expect(article(response)?.text).toContain("[0:02] This tree has not been pruned for at least twenty years.");
      expect(article(response)?.text).toContain("[1:02:03] Take out the dead wood first.");
    });

    it("reads the transcript YouTube draws in an open panel with no transcript target-id, captions only", async () => {
      const page = fixture("youtube/watch.html").replace("</body>", `${fixture("youtube/transcript-panel-nested.html").replace(/^[\s\S]*<body>/, "").replace(/<\/body>[\s\S]*$/, "")}</body>`);
      const fetch = fakeFetch({ "https://www.youtube.com/api/timedtext": () => new Response("") });
      const text = article(await readMedia({ document: doc(page), url: WATCH, fetch, ...PANEL_OURS }, true))?.text ?? "";
      expect(text).toContain("[0:07] This orchard was planted in 1952.");
      expect(text).not.toContain("seconds");
    });

    it("never reads a closed panel's lines, which YouTube keeps in the page", async () => {
      const page = fixture("youtube/watch.html").replace("</body>", `${fixture("youtube/transcript-panel-hidden.html").replace(/^[\s\S]*<body>/, "").replace(/<\/body>[\s\S]*$/, "")}</body>`);
      const fetch = fakeFetch({ "https://www.youtube.com/api/timedtext": () => new Response("") });
      expect(await readMedia({ document: doc(page), url: WATCH, fetch, ...PANEL_OURS }, true)).toEqual({ ok: false, error: "transcript-refused", media: "video" });
    });

    it("never summarizes an open panel's lines that may be another video's: it asks for a reload instead", async () => {
      // The reader moved to a video without captions; the panel still shows the earlier video's lines.
      const document = doc(fixture("youtube/transcript-panel-other-video.html"));
      const url = "https://www.youtube.com/watch?v=Orchard0002";
      const owner = watchTranscriptOwner(document, () => url);
      const fetch = fakeFetch({});
      expect(await readMedia({ document, url, fetch, transcriptPanelFor: (id) => owner.ownedBy(id) }, true)).toEqual({ ok: false, error: "transcript-stale", media: "video" });
      // The same lines are read once the panel is known to have been filled on this video.
      const response = await readMedia({ document, url, fetch, transcriptPanelFor: (id) => id === "Orchard0002" }, true);
      expect(article(response)?.title).toBe("Grafting in spring");
    });

    it("says to open the transcript panel when YouTube refuses the track and the panel is closed", async () => {
      for (const reply of [() => new Response(""), () => new Response("forbidden", { status: 403 }), () => new Response("<html>not json</html>"), () => Promise.reject(new Error("offline"))]) {
        const fetch = fakeFetch({ "https://www.youtube.com/api/timedtext": reply });
        expect(await readMedia({ document: doc(fixture("youtube/watch.html")), url: WATCH, fetch, ...PANEL_OURS }, true)).toEqual({ ok: false, error: "transcript-refused", media: "video" });
      }
    });

    it("says a video without captions has none, without fetching a track", async () => {
      const page = fixture("youtube/watch.html").replace(/"captions":\{.*?\]\}\},/, "");
      const fetch = fakeFetch({});
      expect(await readMedia({ document: doc(page), url: WATCH, fetch, ...PANEL_OURS }, true)).toEqual({ ok: false, error: "no-captions", media: "video" });
      expect(fetch.calls).toEqual([]);
    });

    it("never fetches a track from a path other than YouTube's timedtext", async () => {
      const page = fixture("youtube/watch.html").replaceAll("/api/timedtext", "/api/elsewhere");
      const fetch = fakeFetch({});
      expect(await readMedia({ document: doc(page), url: WATCH, fetch, ...PANEL_OURS }, true)).toEqual({ ok: false, error: "transcript-refused", media: "video" });
      expect(fetch.calls).toEqual([]);
    });
  });

  describe("a PDF", () => {
    const viewer = () => doc('<html><body><embed type="application/pdf" src="about:blank"></body></html>');
    const url = "https://example.org/files/notice.pdf";
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n% made up\n");

    it("fetches the tab's own address, on its origin only, and hands the bytes over as base64", async () => {
      const fetch = fakeFetch({ [url]: () => new Response(pdfBytes) });
      const response = await readMedia({ document: viewer(), url, fetch, ...PANEL_OURS }, true);
      expect(fetch.calls).toEqual([url]);
      expect(fetch.inits).toEqual([{ mode: "same-origin", credentials: "same-origin", cache: "force-cache" }]);
      expect(response?.ok && "pdf" in response ? fromBase64(response.pdf.data) : null).toEqual(pdfBytes);
    });

    it("refuses a PDF over the size cap by its declared length, reading none of it", async () => {
      let pulled = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(pdfBytes);
        },
      });
      const fetch = fakeFetch({ [url]: () => new Response(body, { headers: { "content-length": String(MAX_PDF_BYTES + 1) } }) });
      expect(await readMedia({ document: viewer(), url, fetch, ...PANEL_OURS }, true)).toEqual({ ok: false, error: "too-large", media: "pdf" });
      expect(pulled).toBeLessThanOrEqual(1);
    });

    it("stops reading a PDF that turns out larger than the cap without saying so", async () => {
      const chunk = new Uint8Array(4 * 1024 * 1024);
      chunk.set(pdfBytes);
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.length;
          controller.enqueue(chunk);
        },
      });
      const fetch = fakeFetch({ [url]: () => new Response(body) });
      expect(await readMedia({ document: viewer(), url, fetch, ...PANEL_OURS }, true)).toEqual({ ok: false, error: "too-large", media: "pdf" });
      expect(sent).toBeLessThanOrEqual(MAX_PDF_BYTES + 2 * chunk.length);
    });

    it("says what failed: not a PDF, or the address no longer answering", async () => {
      expect(await readMedia({ document: viewer(), url, fetch: fakeFetch({ [url]: () => new Response("<html>login</html>") }), ...PANEL_OURS }, true)).toEqual({ ok: false, error: "not-pdf", media: "pdf" });
      expect(await readMedia({ document: viewer(), url, fetch: fakeFetch({}), ...PANEL_OURS }, true)).toEqual({ ok: false, error: "fetch-failed", media: "pdf" });
    });

    it("never fetches a PDF open from this computer, which the page may not: it hands its address to the background", async () => {
      const file = "file:///Users/someone/notice.pdf";
      const fetch = fakeFetch({ [file]: () => new Response(pdfBytes) });
      expect(await readMedia({ document: viewer(), url: file, fetch, ...PANEL_OURS }, true)).toEqual({ ok: true, localPdf: { url: file } });
      expect(fetch.calls).toEqual([]);
      // Auto mode still only asks for the click.
      expect(await readMedia({ document: viewer(), url: file, fetch, ...PANEL_OURS }, false)).toEqual({ ok: false, error: "needs-reader", media: "pdf" });
    });
  });
});
