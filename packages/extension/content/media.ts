// Pages whose text is not in the DOM: a YouTube video (its transcript) and a
// PDF in the browser's viewer (its bytes). Read only when the reader asked;
// otherwise the answer says which click is needed and nothing is fetched.
// Every request goes to the page's own origin, as the page's own would:
// the video's caption track (or, when the player data is stale, the watch
// page itself), or the PDF at the tab's address. Parsing is core's; the
// PDF's bytes go to the background, which has them read in an extension
// document, never here in the page.

import {
  MAX_PDF_BYTES,
  captionTrackUrl,
  chooseCaptionTrack,
  isPdfViewer,
  json3Segments,
  playerResponseFrom,
  transcriptPanelSegments,
  videoArticle,
  videoDetailsOf,
  youTubeVideoId,
  type TranscriptSegment,
  type VideoDetails,
} from "@offline-tldr/core";
import type { ExtractArticleResponse, MediaKind } from "@offline-tldr/shared";
import { toBase64 } from "../lib/base64";
import { hasPdfSignature, readCapped } from "../lib/pdf-bytes";

/**
 * What the readers need from the page: its document, its address, a fetch
 * made from it, and whether the transcript panel's lines are the current
 * video's (`transcript-owner.ts`: the DOM does not say).
 */
export interface MediaPage {
  document: Document;
  url: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  transcriptPanelFor: (videoId: string) => boolean;
}

/**
 * Every request: to the page's own origin only, so a redirect to another
 * host fails before reaching it, with the cookies the page's own request
 * would carry.
 */
const SAME_ORIGIN: RequestInit = { mode: "same-origin", credentials: "same-origin" };

/** Which kind of page this is, when it is one read by fetching. */
export function mediaKind(page: Pick<MediaPage, "document" | "url">): MediaKind | null {
  if (youTubeVideoId(page.url) !== null) {
    return "video";
  }
  return isPdfViewer(page.document) ? "pdf" : null;
}

/**
 * The article for a video or a PDF page, or null for any other page (the
 * DOM extractor reads those). Without `reader`, a video or PDF answers
 * "needs-reader" and fetches nothing.
 */
export async function readMedia(page: MediaPage, reader: boolean): Promise<ExtractArticleResponse | null> {
  const kind = mediaKind(page);
  if (kind === null) {
    return null;
  }
  if (!reader) {
    return { ok: false, error: "needs-reader", media: kind };
  }
  return kind === "video" ? readVideo(page) : readPdf(page);
}

// ---- YouTube ------------------------------------------------------------------------

async function readVideo(page: MediaPage): Promise<ExtractArticleResponse> {
  const videoId = youTubeVideoId(page.url);
  if (videoId === null) {
    return { ok: false, error: "no-captions", media: "video" };
  }
  const details = (await currentVideoDetails(page, videoId)) ?? null;
  const track = details ? chooseCaptionTrack(details.tracks, page.document.documentElement.getAttribute("lang") ?? undefined) : null;
  let segments: TranscriptSegment[] = [];
  if (track) {
    segments = await fetchCaptions(page, track.baseUrl);
  }
  if (segments.length === 0) {
    // YouTube refused the track (some now need a token only its own player
    // has), or the player data could not be had: the transcript panel, when
    // the reader has it open, shows the same captions, unless its lines
    // may be another video's (it outlives moves inside YouTube).
    const panel = transcriptPanelSegments(page.document);
    if (panel.length > 0 && !page.transcriptPanelFor(videoId)) {
      return { ok: false, error: "transcript-stale", media: "video" };
    }
    segments = panel;
  }
  if (segments.length === 0) {
    return { ok: false, error: details !== null && details.tracks.length === 0 ? "no-captions" : "transcript-refused", media: "video" };
  }
  const article = videoArticle(details ?? { title: pageTitle(page.document), author: "", description: "" }, segments, track?.languageCode);
  return article ? { ok: true, article, media: "video" } : { ok: false, error: "transcript-refused", media: "video" };
}

/**
 * The current video's details. The watch page's inline player data is
 * current only until the reader moves to another video inside YouTube, so
 * it is used only when it names this video; otherwise the watch page for
 * this video is fetched again (same origin) and its player data read. The
 * data is parsed as JSON and checked against the video id; nothing from the
 * page's scripts is run.
 */
async function currentVideoDetails(page: MediaPage, videoId: string): Promise<VideoDetails | null> {
  for (const script of page.document.querySelectorAll("script")) {
    const text = script.textContent ?? "";
    if (text.includes("ytInitialPlayerResponse")) {
      const details = videoDetailsOf(playerResponseFrom(text), videoId);
      if (details) {
        return details;
      }
    }
  }
  try {
    const watch = new URL("/watch", page.url);
    watch.searchParams.set("v", videoId);
    const response = await page.fetch(watch.href, SAME_ORIGIN);
    return response.ok ? videoDetailsOf(playerResponseFrom(await response.text()), videoId) : null;
  } catch {
    return null;
  }
}

/** The track's captions; empty when the URL is not YouTube's own timedtext on this origin, or YouTube answers with nothing usable. */
async function fetchCaptions(page: MediaPage, baseUrl: string): Promise<TranscriptSegment[]> {
  const url = captionTrackUrl(baseUrl, page.url);
  if (url === null) {
    return [];
  }
  try {
    const response = await page.fetch(url, SAME_ORIGIN);
    if (!response.ok) {
      return [];
    }
    const text = await response.text();
    return text.trim().length === 0 ? [] : json3Segments(JSON.parse(text) as unknown);
  } catch {
    return [];
  }
}

function pageTitle(document: Document): string {
  return (document.title ?? "").replace(/\s+-\s+YouTube$/, "").trim();
}

// ---- PDF ----------------------------------------------------------------------------


async function readPdf(page: MediaPage): Promise<ExtractArticleResponse> {
  if (page.url.startsWith("file:")) {
    // A web page's content script may not fetch a file:// URL (Chrome blocks
    // it as cross-origin from "null"), so the background loads this one.
    return { ok: true, localPdf: { url: page.url } };
  }
  let bytes: Uint8Array | "too-large";
  try {
    bytes = await fetchCapped(page, MAX_PDF_BYTES);
  } catch {
    return { ok: false, error: "fetch-failed", media: "pdf" };
  }
  if (bytes === "too-large") {
    return { ok: false, error: "too-large", media: "pdf" };
  }
  if (!hasPdfSignature(bytes)) {
    return { ok: false, error: "not-pdf", media: "pdf" };
  }
  return { ok: true, pdf: { data: toBase64(bytes) } };
}

/**
 * The tab's document fetched again from its own address (the browser's
 * cache usually answers), at most `limit` bytes.
 */
async function fetchCapped(page: MediaPage, limit: number): Promise<Uint8Array | "too-large"> {
  const response = await page.fetch(page.url, { ...SAME_ORIGIN, cache: "force-cache" });
  if (!response.ok && response.status !== 0) {
    throw new Error(`HTTP ${response.status}`);
  }
  return readCapped(response, limit);
}
