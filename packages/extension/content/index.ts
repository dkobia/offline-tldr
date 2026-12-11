// Content script. Thin by design: hands the live Document to core's extractor
// when the background asks and returns the clean article, nothing else.
// It also answers for the page URL - the tabs API scrubs tab.url without the
// "tabs" permission, so location.href here is the only URL the extension sees.
// The reader's selection is read only when a run of it is asked for; until
// then the panel hears only how long it is. A YouTube video or a PDF has no
// article in its DOM: media.ts reads them, fetching from the page's own
// origin, and only when the background says the reader asked.

import { platform } from "@platform";
import { extractArticle, isYouTubeHost, normalizeSelection, readSelection, selectionBlocked, selectionNoticeDue } from "@offline-tldr/core";
import type {
  ExtractArticleRequest,
  ExtractArticleResponse,
  GetPageUrlResponse,
  GetSelectionResponse,
  PageChangedNotice,
  SelectionChangedNotice,
  SelectionLengthResponse,
} from "@offline-tldr/shared";
import { readMedia } from "./media";
import { watchTranscriptOwner, type TranscriptOwnerWatch } from "./transcript-owner";

/** A selection being dragged changes many times a second; its length is told once it settles. */
const SELECTION_NOTICE_DELAY_MS = 300;

// The background injects this script on demand into tabs that predate the
// extension load; the guard keeps a second injection from adding a second
// listener. The flag lives in the extension's isolated world, not the page's.
const LOADED_FLAG = "__offlineTldrContentReady";
const world = globalThis as Record<string, unknown>;

if (!world[LOADED_FLAG]) {
  world[LOADED_FLAG] = true;
  // The selection length the panel last heard of (a notice or its own ask); one
  // made before this script loaded counts as told, since the panel asks on watching.
  let announced = selectionLength();
  // A request from the page, as the page would make it (same origin, its
  // cookies). A local file is never fetched here: the background loads it.
  const pageFetch = (url: string, init?: RequestInit) => fetch(url, init);
  // On YouTube, which video the transcript panel's lines are for (the DOM
  // does not say); told of every in-site navigation below.
  const transcriptOwner: TranscriptOwnerWatch | null = isYouTubeHost(location.href) ? watchTranscriptOwner(document, () => location.href) : null;
  const transcriptPanelFor = (videoId: string) => transcriptOwner?.ownedBy(videoId) ?? false;
  platform.onMessage((message) => {
    switch ((message as { type?: string })?.type) {
      case "extract-article": {
        const reader = (message as ExtractArticleRequest).reader === true;
        return readMedia({ document, url: location.href, fetch: pageFetch, transcriptPanelFor }, reader).then((media): ExtractArticleResponse => {
          if (media) {
            return media;
          }
          const article = extractArticle(document);
          return article ? { ok: true, article } : { ok: false, error: "no-content" };
        });
      }
      case "get-page-url": {
        const response: GetPageUrlResponse = { url: location.href };
        return Promise.resolve(response);
      }
      case "get-selection": {
        const response: GetSelectionResponse = { text: readSelection(document), title: document.title };
        if (selectionBlocked(document)) {
          response.blocked = true;
        }
        const lang = document.documentElement.getAttribute("lang");
        if (lang) {
          response.lang = lang;
        }
        return Promise.resolve(response);
      }
      case "get-selection-length": {
        // The panel now knows this length, so later notices are measured from it.
        announced = selectionLength();
        const response: SelectionLengthResponse = { chars: announced };
        return Promise.resolve(response);
      }
      default:
        return undefined;
    }
  });

  // Same-document (SPA) navigations never reach tabs.onUpdated as a load, so
  // announce them for the panel's auto-summarize mode. The Navigation API is
  // not available everywhere (Firefox); pages without it just miss SPA auto
  // runs.
  const navigation = (globalThis as { navigation?: EventTarget }).navigation;
  const onNavigate = () => {
    transcriptOwner?.navigated();
    notify({ type: "page-changed" } satisfies PageChangedNotice);
  };
  navigation?.addEventListener("currententrychange", onNavigate);
  // YouTube announces its own in-site moves (and Firefox has no Navigation API).
  const onYouTubeNavigate = () => transcriptOwner?.navigated();
  if (transcriptOwner) {
    document.addEventListener("yt-navigate-start", onYouTubeNavigate);
    document.addEventListener("yt-navigate-finish", onYouTubeNavigate);
    globalThis.addEventListener("popstate", onYouTubeNavigate);
  }

  // The selection's length, for the panel's "Summarize selection": told when
  // it crosses the minimum or changes above it, never the text. Captured, so
  // a selection inside a text field (whose event some browsers fire at the
  // field) is heard too. Focus moving into or out of a text field changes
  // what is read without a selectionchange, so it is checked as well.
  const SELECTION_EVENTS = ["selectionchange", "focusin", "focusout"];
  let pending: ReturnType<typeof setTimeout> | undefined;
  const checkSelection = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      const chars = selectionLength();
      if (!selectionNoticeDue(announced, chars)) {
        return;
      }
      announced = chars;
      notify({ type: "selection-changed", chars } satisfies SelectionChangedNotice);
    }, SELECTION_NOTICE_DELAY_MS);
  };
  for (const type of SELECTION_EVENTS) {
    document.addEventListener(type, checkSelection, { capture: true });
  }

  /**
   * Sends a notice to the extension. A rejection (no panel open, so no
   * receiver) is fine. A throw means this script outlived its extension (an
   * update or a reload left it in the page): it stops listening for good.
   */
  function notify(message: PageChangedNotice | SelectionChangedNotice): void {
    try {
      void platform.sendMessage(message).catch(() => {});
    } catch {
      clearTimeout(pending);
      navigation?.removeEventListener("currententrychange", onNavigate);
      document.removeEventListener("yt-navigate-start", onYouTubeNavigate);
      document.removeEventListener("yt-navigate-finish", onYouTubeNavigate);
      globalThis.removeEventListener("popstate", onYouTubeNavigate);
      for (const type of SELECTION_EVENTS) {
        document.removeEventListener(type, checkSelection, { capture: true });
      }
    }
  }
}

/** The selection's length as the background will measure it. */
function selectionLength(): number {
  return normalizeSelection(readSelection(document)).length;
}
