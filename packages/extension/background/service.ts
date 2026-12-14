// Background orchestration: engine configuration, summarization and answer
// routing, and the per-tab store (a summary and the questions asked about the
// page since). The background owns each tab's summary state
// (issue #7); the panel is a view over the active tab's entry, watching it
// through the summarize port. Parameterized over Platform and the engine
// factory so it is testable with fakes; the entry point (index.ts) wires in
// the real implementations.
//
// MV3 constraint honored by startBackground: no top-level await, and all
// listeners are registered synchronously when it is called at load. The store
// is mirrored to storage.session so a service-worker restart keeps finished
// summaries; handlers that touch it await the restore first.

import type { Platform, PlatformPort } from "../platform/types";
import {
  MAX_QUESTION_CHARS,
  MIN_SELECTION_CHARS,
  countWords,
  normalizeSelection,
  pageKey,
  planAnswer,
  planSummary,
  runSummary,
  selectionArticle,
  type ExtractedArticle,
} from "@offline-tldr/core";
import {
  SUMMARIZE_PORT,
  type BackgroundRequest,
  type ChatTurn,
  type ExtractArticleRequest,
  type ExtractArticleResponse,
  type ExtractedText,
  type GetActivePageResponse,
  type GetExtractedTextResponse,
  type GetPageUrlResponse,
  type GetReviewPromptResponse,
  type GetSelectionResponse,
  type SelectionLengthResponse,
  type GetSettingsResponse,
  type ReviewPromptChangedNotice,
  type ReviewPromptState,
  type SettingsChangedNotice,
  type GetTabStateResponse,
  type ProbeEngineResponse,
  type Settings,
  type SummarizeCommand,
  type SummarizeErrorCode,
  type SummarizeEvent,
  type SummarizePortEvent,
  type TabSummaryState,
} from "@offline-tldr/shared";
import { autoSiteRule, defaultSettings, editAutoSites, normalizeSettings, resolveFormat, resolveLanguage } from "../lib/settings";
import {
  REVIEW_PROMPT_KEY,
  dismissReviewPrompt,
  normalizeReviewPrompt,
  recordReviewSuccess,
  type ReviewTransition,
} from "../lib/review-prompt";
import { EngineError, type EngineClient } from "./engines";
import { MENU_ITEMS, menuAction, type SelectionSource } from "./context-menu";
import { commandAction } from "./commands";
import { articleFrom, type ArticleOutcome, type LocalFiles } from "./media";
import { createExtractedStore } from "./extracted-store";
import { runMeta } from "./summary-meta";

const SETTINGS_KEY = "settings";
const TAB_STATE_KEY = "tab-state";
/** Finished entries that a running re-summarize of the same page replaced, so a stop or a restart can put them back. */
const REPLACED_STATE_KEY = "tab-state-replaced";
/** Streaming chunks arrive fast; batch their session-storage writes. */
const PERSIST_THROTTLE_MS = 300;

/** What a summary run is of: the page, or the reader's selection (and where to read it). */
interface RunRequest {
  auto: boolean;
  /** Present for a selection run; never with auto. */
  selection?: SelectionSource;
  /** The selection, read and long enough, before the run took the slot (startRun sets it). */
  selected?: ExtractedArticle;
  /** The page's URL, when startRun already asked for it (with the selection, or to check an auto run's site). */
  url?: string;
}

const SELECTION_TOO_SHORT = { type: "error", code: "selection-too-short", message: "Select a longer passage to summarize." } as const;

/** How long after a too-short reason is told an auto run refused for it still repeats it (the opening panel's own auto run). */
const NOTICE_FRESH_MS = 5_000;

/**
 * How many tabs keep the text fetched for their video or PDF, so a question
 * reuses it instead of fetching again; in memory only, so after a restart a
 * question fetches once more (at the reader's request, as it is).
 */
const MEDIA_TEXT_TABS = 3;

/** Page identity for invalidation; raw URL for the rare non-http(s) page (file://). */
function urlKey(url: string): string {
  return pageKey(url) ?? url;
}

/**
 * How often a running summary touches extension storage. MV3 stops a service
 * worker after 30 s without an extension event or API call, and a run can be
 * silent far longer than that: a long prompt being processed, or a long
 * page's notes passes, which stream nothing to the panel.
 */
const KEEP_ALIVE_MS = 20_000;

export interface BackgroundDeps {
  platform: Platform;
  createEngine: (settings: Settings) => EngineClient;
  /** Heartbeat interval while a run is active; tests shorten it. */
  keepAliveMs?: number;
  /**
   * How a PDF open from this computer is loaded: the background's own fetch
   * (a web page's content script may not fetch file:// URLs); tests serve files.
   */
  fetchFile?: (url: string, init: { signal?: AbortSignal }) => Promise<Response>;
  /** Clock for local review-prompt timestamps; tests override it. */
  now?: () => number;
}

export function startBackground({
  platform,
  createEngine,
  keepAliveMs = KEEP_ALIVE_MS,
  fetchFile = (url, init) => fetch(url, init),
  now = () => Date.now(),
}: BackgroundDeps): void {
  platform.initPanelBehavior();

  /** A local PDF is loaded here, on the reader's click only; the switch is asked only when that fails. */
  const localFiles: LocalFiles = { fetch: fetchFile, fileSchemeAccess: () => platform.fileSchemeAccess() };

  /** A fresh install uses the browser's built-in model where there is one; a saved choice is kept as saved. */
  const defaults = defaultSettings(platform.builtInModel !== undefined);

  const tabStates = new Map<number, TabSummaryState>();
  /** Ports watching a tab's run events; a port watches at most one tab. */
  const watchers = new Map<PlatformPort, { tabId: number; watchId: number }>();
  /**
   * The one in-flight run, a summary or an answer; local engines are
   * resource-hungry, so starting either supersedes any other.
   */
  let activeRun: {
    tabId: number;
    kind: "summary" | "answer";
    /** A summary auto mode started; any other run is one the reader asked for. */
    auto: boolean;
    abort: AbortController;
  } | null = null;
  /**
   * Per tab, the finished entry a running re-summarize of the same page
   * replaced. A stop puts it back, and so does a restart: the running entry
   * would otherwise go, and the summary and the thread with it.
   */
  const replacedStates = new Map<number, TabSummaryState>();
  /**
   * Tabs whose reader asked for a selection too short to summarize, by the
   * page's key: a panel that starts watching that page (the one the menu
   * click opened, often too late for the broadcast) is told why, and auto
   * mode leaves the page alone until the reader starts a run. In memory only.
   */
  const selectionNotices = new Map<number, { page: string; toldAt: number | null }>();
  /** Tabs whose reader's selection is being read, before its run takes the slot. */
  const readingSelection = new Set<number>();
  /**
   * Per tab, the article a summary fetched for its video or PDF, and the
   * page it is of: a question about that page reads it from here. Dropped
   * with the tab's entry; at most MEDIA_TEXT_TABS tabs, the oldest going first.
   */
  const mediaArticles = new Map<number, { url: string; article: ExtractedArticle }>();
  /**
   * Per tab, the text its finished summary was made from, in session storage
   * under its own key (never in the tab state every panel is sent), read only
   * when a panel asks. Written when a summary finishes; dropped wherever the
   * entry is dropped, and when a run starts that has no finished entry to
   * give back. A re-summarize of the same page leaves the finished entry's
   * text in place until it finishes, so a stop or a restart that puts that
   * entry back puts back its text too.
   */
  const extracted = createExtractedStore({
    get: (key, fallback) => platform.getSessionValue(key, fallback),
    set: (key, value) => platform.setSessionValue(key, value),
    remove: (key) => platform.removeSessionValue(key),
    enqueue: enqueueSessionWrite,
  });
  const ready = restore();

  platform.onTabRemoved((tabId) => {
    selectionNotices.delete(tabId);
    mediaArticles.delete(tabId);
    void ready.then(() => dropTabState(tabId));
  });

  // The menu items are created again at every start (removing any first), so
  // an update, a restart, or a browser that does not keep them all end up
  // with exactly these two.
  platform.createContextMenus(MENU_ITEMS).catch((error: unknown) => console.error("[offline-tldr] context menu setup failed", error));
  platform.onContextMenuClick((click) => {
    const action = menuAction(click);
    if (action) {
      openPanelAndRun(action.tabId, action.windowId, action.selection ? { auto: false, selection: action.selection } : { auto: false });
    }
  });
  // The keyboard shortcut is the menu's "Summarize page" without the menu:
  // a run the reader asked for, so a video's transcript or a PDF may be read.
  platform.onCommand((invocation) => {
    const action = commandAction(invocation);
    if (action) {
      openPanelAndRun(action.tabId, action.windowId, { auto: false });
    }
  });

  /**
   * A run the reader asked for outside the panel: a menu click or the
   * shortcut. The panel opens first, before any await: the browser lets it
   * open only while the gesture lasts. Failing to open it is fine; the run
   * goes on and shows when the panel is opened. Without a tab (a shortcut
   * on a Firefox that does not say), the run is of the active tab.
   */
  function openPanelAndRun(tabId: number | undefined, windowId: number | undefined, run: RunRequest): void {
    platform.openPanel(tabId, windowId);
    if (tabId !== undefined) {
      void startPageRun(tabId, run);
      return;
    }
    void platform.getActiveTab().then(
      (tab) => (tab === undefined ? undefined : startPageRun(tab.id, run)),
      () => {},
    );
  }

  /** Whether the reader's own summary of the page is running on the tab (not auto mode's, nor a selection's). */
  function readerPageRunOn(tabId: number): boolean {
    const state = tabStates.get(tabId);
    return activeRun?.tabId === tabId && activeRun.kind === "summary" && !activeRun.auto && state?.status.kind === "running" && state.source !== "selection";
  }

  /**
   * A menu click or shortcut press: summarizes the page, unless the reader's
   * own summary of this same page is already running on the tab (a second
   * press), which goes on instead of starting over and losing what it has
   * written. A press on another tab or page starts a new run as always; a
   * selection is always read anew.
   */
  async function startPageRun(tabId: number, run: RunRequest): Promise<void> {
    // A run is going only once the stored states are back, so this needs no wait for them; anything else starts as it always did.
    if (run.selection || !readerPageRunOn(tabId)) {
      return startRun(tabId, run);
    }
    let url: string | undefined;
    try {
      url = ((await askTab(tabId, { type: "get-page-url" })) as GetPageUrlResponse).url;
    } catch {
      url = undefined;
    }
    const state = tabStates.get(tabId);
    if (url !== undefined && state !== undefined && readerPageRunOn(tabId) && urlKey(state.url) === urlKey(url)) {
      return;
    }
    await startRun(tabId, run);
  }

  platform.onMessage((message) => {
    const request = message as BackgroundRequest;
    switch (request?.type) {
      case "get-settings":
        return loadSettings().then((settings): GetSettingsResponse => ({ settings }));
      case "update-settings":
        return writeSettings(async () => {
          const stored = await loadSettings();
          const when = typeof request.when === "object" && request.when !== null ? request.when : {};
          if (
            (when.engine !== undefined && when.engine !== stored.engine) ||
            (when.endpoint !== undefined && when.endpoint !== stored.endpoint) ||
            (when.model !== undefined && when.model !== stored.model)
          ) {
            return null;
          }
          const changes = typeof request.changes === "object" && request.changes !== null ? request.changes : {};
          // The auto sites change only by an edit made over the stored list,
          // never by a panel's copy of the whole list, which may predate
          // another window's change.
          const autoSites = request.autoSites === undefined ? stored.autoSites : editAutoSites(stored.autoSites, request.autoSites);
          return normalizeSettings({ ...stored, ...changes, autoSites }, defaults);
        });
      case "probe-engine":
        return probeEngine(normalizeSettings(request.settings, defaults));
      case "get-active-page":
        return getActivePage();
      case "get-tab-state":
        return readTabState(request.tabId, request.url).then((state): GetTabStateResponse => ({ state }));
      case "get-selection-length":
        return selectionLength(request.tabId);
      case "get-extracted-text":
        return extractedTextOf(request.tabId).then((text): GetExtractedTextResponse => ({ extracted: text }));
      case "get-review-prompt":
        return updateReviewPrompt((state) => ({ state, changed: false }), { broadcastChange: false });
      case "dismiss-review-prompt":
        return updateReviewPrompt(dismissReviewPrompt, { broadcastChange: true });
      default:
        return undefined;
    }
  });

  platform.onConnect((port) => {
    if (port.name !== SUMMARIZE_PORT) {
      return;
    }
    port.onDisconnect(() => watchers.delete(port));
    port.onMessage((message) => {
      const command = message as SummarizeCommand;
      switch (command?.type) {
        case "watch":
          void handleWatch(port, command);
          break;
        case "start":
          // A selection is summarized only when the reader asks; an auto run is always of the page.
          void startRun(command.tabId, command.source === "selection" && !command.auto ? { auto: false, selection: {} } : { auto: command.auto === true });
          break;
        case "cancel":
          void ready.then(() => {
            if (activeRun?.tabId === command.tabId) {
              stopActiveRun();
            }
          });
          break;
        case "ask":
          void startAsk(command.tabId, command.question);
          break;
        case "clear-chat":
          void clearChat(command.tabId);
          break;
      }
    });
  });

  // ---- Per-tab summary store --------------------------------------------------------

  async function restore(): Promise<void> {
    const stored = await platform.getSessionValue<Record<string, TabSummaryState>>(TAB_STATE_KEY, {});
    const replaced = await platform.getSessionValue<Record<string, TabSummaryState>>(REPLACED_STATE_KEY, {});
    for (const [tabId, entry] of Object.entries(stored)) {
      // A run does not survive a background restart; only finished entries
      // return, without a turn whose answer was still being written. A
      // re-summarize that was running gives way to the entry it replaced.
      const state = entry.status.kind === "running" ? replaced[tabId] : entry;
      if (state && state.status.kind !== "running") {
        if (state.chat) {
          state.chat = state.chat.filter(finished);
        }
        tabStates.set(Number(tabId), state);
      }
    }
    // A text is of a finished summary; one whose entry did not come back goes.
    await extracted.ready;
    extracted.retain((tabId) => tabStates.get(tabId)?.status.kind === "done");
  }

  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  let persistChain: Promise<void> = Promise.resolve();

  /** Queues a session write after every one queued before it; resolves once it has run, failed or not. */
  function enqueueSessionWrite(write: () => Promise<void>): Promise<void> {
    persistChain = persistChain.then(write).catch(() => {});
    return persistChain;
  }

  function persistNow(): void {
    clearTimeout(persistTimer);
    persistTimer = undefined;
    const snapshot = Object.fromEntries([...tabStates].map(([tabId, state]) => [String(tabId), state]));
    const replaced = Object.fromEntries([...replacedStates].map(([tabId, state]) => [String(tabId), state]));
    // Chained so a slow earlier write can never land after a newer snapshot;
    // the restore path trusts the last write. The replaced entries go first:
    // a running entry is never stored without the one it would give way to.
    void enqueueSessionWrite(async () => {
      await platform.setSessionValue(REPLACED_STATE_KEY, replaced);
      await platform.setSessionValue(TAB_STATE_KEY, snapshot);
    });
  }

  function persistSoon(): void {
    persistTimer ??= setTimeout(persistNow, PERSIST_THROTTLE_MS);
  }

  /**
   * The tab's stored state, validated against the page the tab currently
   * shows: a mismatch means the tab navigated, so the entry (and its run) is
   * stale and dropped. Without a caller-supplied URL the tab is asked; when
   * even that fails the page is unreadable right now (browser-internal,
   * mid-load), so nothing is shown but the entry is kept.
   */
  async function readTabState(tabId: number, url?: string): Promise<TabSummaryState | null> {
    await ready;
    const state = tabStates.get(tabId);
    if (!state) {
      return null;
    }
    let currentUrl = url;
    if (currentUrl === undefined) {
      try {
        currentUrl = ((await askTab(tabId, { type: "get-page-url" })) as GetPageUrlResponse).url;
      } catch {
        return null;
      }
    }
    if (urlKey(currentUrl) !== urlKey(state.url)) {
      dropTabState(tabId);
      return null;
    }
    return state;
  }

  function dropTabState(tabId: number): void {
    mediaArticles.delete(tabId);
    extracted.drop(tabId);
    if (activeRun?.tabId === tabId) {
      activeRun.abort.abort();
      activeRun = null;
    }
    const hadReplaced = replacedStates.delete(tabId);
    if (tabStates.delete(tabId) || hadReplaced) {
      persistNow();
    }
  }

  /**
   * The text the tab's finished summary was made from: only while the tab's
   * entry is a finished summary, and only the text of that summary (its page
   * and its source), so a panel never shows one summary's text under another.
   */
  async function extractedTextOf(tabId: number): Promise<ExtractedText | null> {
    await ready;
    const entry = tabStates.get(tabId);
    if (entry?.status.kind !== "done") {
      return null;
    }
    const text = await extracted.get(tabId);
    const current = tabStates.get(tabId);
    if (!text || current?.status.kind !== "done" || urlKey(text.url) !== urlKey(current.url) || text.source !== current.source) {
      return null;
    }
    return text;
  }

  /**
   * Aborts the in-flight run. A summary's unfinished entry is forgotten, so
   * revisiting that tab can run again, unless it re-summarized a page that
   * already had a finished summary: that entry (and its thread) comes back,
   * and watchers get a fresh snapshot of it. An answer's unfinished turn is taken
   * out of the thread (the summary and earlier turns stay), and watchers are
   * told, since the aborted run itself posts nothing more.
   */
  function stopActiveRun(): void {
    if (!activeRun) {
      return;
    }
    const { tabId, kind, abort } = activeRun;
    abort.abort();
    activeRun = null;
    const entry = tabStates.get(tabId);
    if (kind === "summary" && entry?.status.kind === "running") {
      const replaced = replacedStates.get(tabId);
      replacedStates.delete(tabId);
      if (replaced) {
        // Its text was never replaced: the run writes one only when it finishes.
        tabStates.set(tabId, replaced);
        resync(tabId, replaced);
      } else {
        tabStates.delete(tabId);
        extracted.drop(tabId);
      }
      persistNow();
    } else if (kind === "summary" && entry) {
      // Stopped before it replaced the entry: the panel already cleared its
      // view for the new run, so it gets the summary it had back.
      resync(tabId, entry);
    } else if (kind === "answer") {
      if (entry?.chat?.some((turn) => !finished(turn))) {
        entry.chat = entry.chat.filter(finished);
        persistNow();
      }
      broadcast(tabId, { type: "answer-stopped" });
    }
  }

  /** Sends the event to every watcher of the tab; says whether any received it. */
  function broadcast(tabId: number, event: SummarizeEvent): boolean {
    const message: SummarizePortEvent = { type: "tab-event", tabId, event };
    let reached = false;
    for (const [port, watched] of watchers) {
      if (watched.tabId !== tabId) {
        continue;
      }
      try {
        port.postMessage(message);
        reached = true;
      } catch {
        watchers.delete(port);
      }
    }
    return reached;
  }

  /** Sends each watcher of the tab a snapshot for its current watch, when the stored state changed under a run's events. */
  function resync(tabId: number, state: TabSummaryState | null): void {
    for (const [port, watched] of watchers) {
      if (watched.tabId !== tabId) {
        continue;
      }
      const message: SummarizePortEvent = { type: "tab-state", watchId: watched.watchId, tabId, state };
      try {
        port.postMessage(message);
      } catch {
        watchers.delete(port);
      }
    }
  }

  async function handleWatch(port: PlatformPort, { tabId, url, watchId }: Extract<SummarizeCommand, { type: "watch" }>): Promise<void> {
    // Subscribe before the (possibly slow) read; the panel ignores run events
    // until the snapshot arrives, and the snapshot folds them in.
    watchers.set(port, { tabId, watchId });
    const state = await readTabState(tabId, url);
    const message: SummarizePortEvent = { type: "tab-state", watchId, tabId, state };
    const notice = selectionNotices.get(tabId);
    const noticeHere = notice !== undefined && url !== undefined && notice.page === urlKey(url);
    if (notice !== undefined && url !== undefined && !noticeHere) {
      // The tab is on another page now: the notice was about the old one.
      selectionNotices.delete(tabId);
    }
    try {
      port.postMessage(message);
      if (noticeHere && notice.toldAt === null && !(activeRun?.tabId === tabId && activeRun.kind === "summary")) {
        // Told once, after the snapshot, which the panel folds run events
        // into; later visits show the tab as it is, without the old reason.
        const reason: SummarizePortEvent = { type: "tab-event", tabId, event: SELECTION_TOO_SHORT };
        port.postMessage(reason);
        notice.toldAt = Date.now();
      }
    } catch {
      watchers.delete(port);
    }
  }

  // ---- Settings and probing ---------------------------------------------------------

  /**
   * Settings writes run one at a time, so an update reads what the write
   * before it stored (two panels changing different fields both land).
   */
  let settingsWrites: Promise<unknown> = Promise.resolve();
  function writeSettings(next: () => Promise<Settings | null>): Promise<GetSettingsResponse> {
    const write = settingsWrites.then(async (): Promise<GetSettingsResponse> => {
      const settings = await next();
      if (settings === null) {
        // Nothing to write (a conditional update whose condition no longer holds): answer with what is stored.
        return { settings: await loadSettings() };
      }
      await platform.setSetting(SETTINGS_KEY, settings);
      const notice: SettingsChangedNotice = { type: "settings-changed" };
      // No open panel means no receiver, which rejects; that is fine.
      void platform.sendMessage(notice).catch(() => {});
      return { settings };
    });
    settingsWrites = write.catch(() => {});
    return write;
  }

  async function loadSettings(): Promise<Settings> {
    return normalizeSettings(await platform.getSetting<unknown>(SETTINGS_KEY, undefined), defaults);
  }

  /**
   * Review-prompt writes run one at a time, so a summary finishing never
   * overwrites a concurrent dismissal (or vice versa).
   */
  let reviewWrites: Promise<unknown> = Promise.resolve();
  function updateReviewPrompt(
    step: (state: ReviewPromptState) => ReviewTransition,
    { broadcastChange }: { broadcastChange: boolean },
  ): Promise<GetReviewPromptResponse> {
    if (!platform.storeReviewUrl) {
      return Promise.resolve({ state: { firstSeenAt: 0, successes: 0, dismissed: true } });
    }
    const write = reviewWrites.then(async (): Promise<GetReviewPromptResponse> => {
      const normalized = normalizeReviewPrompt(await platform.getSetting<unknown>(REVIEW_PROMPT_KEY, undefined), now());
      const next = step(normalized.state);
      if (normalized.changed || next.changed) {
        await platform.setSetting(REVIEW_PROMPT_KEY, next.state);
        if (broadcastChange && next.changed) {
          const notice: ReviewPromptChangedNotice = { type: "review-prompt-changed", state: next.state };
          // No open panel means no receiver, which rejects; that is fine.
          void platform.sendMessage(notice).catch(() => {});
        }
      }
      return { state: next.state };
    });
    reviewWrites = write.catch(() => {});
    return write;
  }

  async function probeEngine(settings: Settings): Promise<ProbeEngineResponse> {
    try {
      return { status: await createEngine(settings).probe() };
    } catch (error) {
      return { status: { state: "error", detail: String(error) } };
    }
  }

  /**
   * Asks the tab's content script something. When the tab predates the
   * extension's install or reload it has no content script yet (declared
   * scripts only reach pages loaded afterwards), so inject it and retry once.
   */
  async function askTab(tabId: number, message: unknown): Promise<unknown> {
    try {
      return await platform.sendTabMessage(tabId, message);
    } catch {
      await platform.injectContentScript(tabId);
      return platform.sendTabMessage(tabId, message);
    }
  }

  /**
   * The tab's article. `reader` says the reader asked (a run that is not
   * auto, or a question): only then may a video's transcript or a PDF be
   * fetched; an auto run gets "needs-click" for them instead. A PDF's bytes
   * are read here, through the platform's reader, never in the page.
   */
  async function extractFromTab(tabId: number, url: string, reader: boolean, signal: AbortSignal): Promise<ArticleOutcome> {
    const request: ExtractArticleRequest = { type: "extract-article", reader };
    let response: ExtractArticleResponse;
    try {
      response = (await askTab(tabId, request)) as ExtractArticleResponse;
    } catch {
      return { ok: false, code: "page-unsupported", message: "This page cannot be read." };
    }
    if (signal.aborted) {
      return { ok: false, code: "page-unsupported", message: "This page cannot be read." };
    }
    return articleFrom(response, { url, asked: reader, reader: platform.pdfReader, files: localFiles, signal });
  }

  /** Keeps a video's or PDF's article for questions about the same page. */
  function keepMediaArticle(tabId: number, url: string, article: ExtractedArticle): void {
    mediaArticles.delete(tabId);
    mediaArticles.set(tabId, { url, article });
    for (const oldest of mediaArticles.keys()) {
      if (mediaArticles.size <= MEDIA_TEXT_TABS) {
        break;
      }
      mediaArticles.delete(oldest);
    }
  }

  /**
   * The reader's selection as an article, or null when there is none to
   * read. The content script of the frame the selection is in reads it (the
   * top frame unless a menu click said otherwise); in a frame it does not
   * run in, the text the menu already has stands in, under the top page's
   * title and language.
   */
  async function readSelectionOf(tabId: number, source: SelectionSource): Promise<ExtractedArticle | null> {
    const frameId = source.frameId ?? 0;
    let read: GetSelectionResponse | undefined;
    try {
      read = (await (frameId === 0 ? askTab(tabId, { type: "get-selection" }) : platform.sendTabMessage(tabId, { type: "get-selection" }, frameId))) as
        | GetSelectionResponse
        | undefined;
    } catch {
      read = undefined;
    }
    let text = typeof read?.text === "string" ? read.text : "";
    if (text.trim().length === 0 && source.fallbackText !== undefined && read?.blocked !== true) {
      text = source.fallbackText;
    }
    if (text.trim().length === 0) {
      return null;
    }
    let page = read;
    if (page === undefined || frameId !== 0) {
      // The title and language are the page's, from the top frame.
      try {
        page = (await askTab(tabId, { type: "get-selection" })) as GetSelectionResponse | undefined;
      } catch {
        page = undefined;
      }
    }
    return selectionArticle(text, {
      title: typeof page?.title === "string" ? page.title : "",
      ...(typeof page?.lang === "string" && page.lang.length > 0 ? { lang: page.lang } : {}),
    });
  }

  /** How long the tab's selection is; 0 when its content script cannot say (the panel then offers no selection summary). */
  async function selectionLength(tabId: number): Promise<SelectionLengthResponse> {
    try {
      const response = (await platform.sendTabMessage(tabId, { type: "get-selection-length" })) as SelectionLengthResponse | undefined;
      return { chars: typeof response?.chars === "number" ? response.chars : 0 };
    } catch {
      return { chars: 0 };
    }
  }

  /**
   * The active tab plus its URL as its content script sees it. Null when the
   * content script is unreachable even after injection (browser-internal
   * pages, tabs the extension has no access to) - callers treat that as "not
   * a summarizable page".
   */
  async function getActivePage(): Promise<GetActivePageResponse> {
    const tab = await platform.getActiveTab();
    if (!tab) {
      return { page: null };
    }
    try {
      const { url } = (await askTab(tab.id, { type: "get-page-url" })) as GetPageUrlResponse;
      return { page: { tabId: tab.id, url, complete: tab.complete } };
    } catch {
      return { page: null };
    }
  }

  // ---- Summarize runs ---------------------------------------------------------------

  async function startRun(tabId: number, run: RunRequest): Promise<void> {
    await ready;
    if (run.auto && (readingSelection.has(tabId) || selectionNotices.has(tabId))) {
      // The reader asked for this tab's selection (being read now, or too
      // short to summarize): auto mode does not summarize the page instead.
      // The panel, which shows a run starting, gets the tab's entry back,
      // and the reason when there is one.
      resync(tabId, tabStates.get(tabId) ?? null);
      const notice = selectionNotices.get(tabId);
      if (notice && (notice.toldAt === null || Date.now() - notice.toldAt < NOTICE_FRESH_MS)) {
        // The panel that asked shows a run starting, and has just been told
        // why none does (often its own opening, the watch and the auto run
        // racing): the reason stays. A later visit is not told again.
        if (broadcast(tabId, SELECTION_TOO_SHORT)) {
          notice.toldAt ??= Date.now();
        }
      }
      return;
    }
    if (!run.auto) {
      selectionNotices.delete(tabId);
    }
    if (run.auto) {
      // The reader's site rules, checked again here against the settings as
      // stored: the panel that asked may hold a copy from before another
      // window's panel changed them. A page they rule out keeps what it has;
      // a page with no site (file://) is the panel's to rule on, as before.
      let url: string | undefined;
      try {
        url = ((await askTab(tabId, { type: "get-page-url" })) as GetPageUrlResponse).url;
      } catch {
        url = undefined;
      }
      if (url !== undefined) {
        // A site edit already sent (the quick switch, then the auto run it
        // lets start) is stored before the rules are read.
        await settingsWrites;
        if (autoSiteRule((await loadSettings()).autoSites, url)?.allowed === false) {
          // The panel gets the tab's entry back. A summary running on the tab
          // (the reader's, perhaps still starting on this very page) settles
          // the entry itself: it is neither read against this page nor dropped.
          const running = activeRun?.tabId === tabId && activeRun.kind === "summary";
          resync(tabId, running ? (tabStates.get(tabId) ?? null) : await readTabState(tabId, url));
          return;
        }
        run = { ...run, url };
      }
    }
    if (run.selection) {
      // Read now, at the reader's request, and not before; read before
      // anything is stopped or replaced, so a selection too short to
      // summarize leaves a running summary running, and the tab's summary
      // and its thread as they were.
      readingSelection.add(tabId);
      let selected: ExtractedArticle | null;
      let url: string | undefined;
      try {
        try {
          url = ((await askTab(tabId, { type: "get-page-url" })) as GetPageUrlResponse).url;
        } catch {
          url = undefined;
        }
        selected = await readSelectionOf(tabId, run.selection);
      } finally {
        readingSelection.delete(tabId);
      }
      if (!selected || normalizeSelection(selected.text).length < MIN_SELECTION_CHARS) {
        // The panel cleared its view for the run it asked for: it gets the
        // tab's entry back (dropped if it was another page's), then the reason.
        const running = activeRun?.tabId === tabId && activeRun.kind === "summary";
        const entry = url === undefined || running ? (tabStates.get(tabId) ?? null) : await readTabState(tabId, url);
        resync(tabId, entry);
        const told = broadcast(tabId, SELECTION_TOO_SHORT) ? Date.now() : null;
        if (url !== undefined && !running) {
          // Kept to hold auto mode off the page, and to tell the panel the
          // click opened if it was not watching yet. A running summary
          // already settles the tab: no notice outlives it.
          selectionNotices.set(tabId, { page: urlKey(url), toldAt: told });
        }
        return;
      }
      run = url === undefined ? { ...run, selected } : { ...run, selected, url };
    }
    if (run.auto && activeRun?.tabId === tabId && activeRun.kind === "summary" && !activeRun.auto) {
      // The reader started a run on this tab (a menu click can come just
      // before the panel that it opened decides to auto-summarize): auto
      // mode never replaces it. The panel, which already shows a run
      // starting, gets the tab's entry back; the run's events follow.
      resync(tabId, tabStates.get(tabId) ?? null);
      return;
    }
    stopActiveRun();
    await holdRunSlot(tabId, "summary", (signal) => runSummarize(tabId, run, signal), run.auto);
  }

  /**
   * Runs `work` as the one in-flight run. Each heartbeat writes the tab
   * store: an extension API call, which keeps the worker (and with it the
   * run) alive, and leaves the stored state current. The caller has already
   * stopped whatever ran before.
   */
  async function holdRunSlot(tabId: number, kind: "summary" | "answer", work: (signal: AbortSignal) => Promise<void>, auto = false): Promise<void> {
    const abort = new AbortController();
    const run = { tabId, kind, auto, abort };
    activeRun = run;
    const heartbeat = setInterval(persistNow, keepAliveMs);
    try {
      await work(abort.signal);
    } finally {
      clearInterval(heartbeat);
      if (activeRun === run) {
        activeRun = null;
        // The run ended on its own: its entry stands, and nothing is left to put back.
        if (kind === "summary") {
          replacedStates.delete(tabId);
        }
      }
      persistNow();
    }
  }

  async function runSummarize(tabId: number, { auto, selection, selected, url: knownUrl }: RunRequest, signal: AbortSignal): Promise<void> {
    let state: TabSummaryState | null = null;

    const post = (event: SummarizeEvent) => {
      if (!signal.aborted) {
        broadcast(tabId, event);
      }
    };
    /** Mutates the tab's entry; a no-op once aborted (a superseding run may own the slot now). */
    const write = (mutate: (state: TabSummaryState) => void, { urgent = true } = {}) => {
      if (signal.aborted || !state) {
        return;
      }
      mutate(state);
      if (urgent) {
        persistNow();
      } else {
        persistSoon();
      }
    };
    const fail = (code: SummarizeErrorCode, message: string) => {
      // Stored (when the page is known) so auto mode does not retry-loop it.
      write((entry) => {
        entry.status = { kind: "error", code, message };
      });
      if (!signal.aborted && state) {
        // The failed entry stands in place of any finished one, so that one's text goes too.
        extracted.drop(tabId);
      }
      post({ type: "error", code, message });
    };

    try {
      const settings = await loadSettings();

      let url: string;
      try {
        url = knownUrl ?? ((await askTab(tabId, { type: "get-page-url" })) as GetPageUrlResponse).url;
      } catch {
        // No page to key an entry on; the error only reaches watching panels.
        post({ type: "error", code: "page-unsupported", message: "This page cannot be read." });
        return;
      }
      if (signal.aborted) {
        return;
      }
      // The entry replaces any previous state for the tab BEFORE "extracting"
      // is broadcast: a watcher attaching mid-run must never see an old
      // snapshot without the reset event that follows it, or it would append
      // the new run's chunks to the old summary. Re-summarizing the same page
      // (another format, say) keeps the questions answered about it.
      const previous = tabStates.get(tabId);
      const samePage = previous !== undefined && urlKey(previous.url) === urlKey(url);
      if (auto && samePage) {
        // Auto mode summarizes only a page the tab holds nothing for; one it
        // does (a selection summary the reader asked for, finished as the
        // panel was deciding) stays, and the panel gets it back.
        resync(tabId, previous);
        return;
      }

      // A selection run's text was read (and found long enough) in startRun.
      let article: ExtractedArticle | undefined = selection ? selected : undefined;

      if (!samePage) {
        mediaArticles.delete(tabId);
      }
      const chat = samePage ? (previous.chat ?? []).filter((turn) => turn.status === "done") : [];
      if (samePage && previous.status.kind === "done") {
        // Stopping this run, or a restart during it, puts the finished summary and its thread back.
        replacedStates.set(tabId, { ...previous, chat });
      } else {
        replacedStates.delete(tabId);
      }
      state = { url, status: { kind: "running", phase: "extracting" }, title: "", truncated: false, markdown: "", auto, chat, ...runMeta(settings) };
      if (selection) {
        state.source = "selection";
      }
      if (!replacedStates.has(tabId)) {
        // No finished entry to give back: the text that went with the old entry goes now.
        extracted.drop(tabId);
      }
      tabStates.set(tabId, state);
      persistNow();
      if (previous && !samePage) {
        // The panel keeps a thread across a re-summarize; another page's thread must go.
        post({ type: "chat-cleared" });
      }
      post(selection ? { type: "phase", phase: "extracting", auto, source: "selection" } : { type: "phase", phase: "extracting", auto });

      let note: string | undefined;
      if (!article) {
        // Only a run the reader asked for fetches a video's transcript or a PDF.
        const extracted = await extractFromTab(tabId, url, !auto, signal);
        if (signal.aborted) {
          return;
        }
        if (!extracted.ok) {
          fail(extracted.code, extracted.message);
          return;
        }
        article = extracted.article;
        note = extracted.note;
        if (extracted.media) {
          keepMediaArticle(tabId, url, article);
        }
      }

      const engine = createEngine(settings);
      const sourceWords = countWords(article.text);
      // Summarizing starts before the budget is known: asking the runtime for
      // its context can load the model, which belongs to this phase.
      write((entry) => {
        entry.title = article.title;
        entry.sourceWords = sourceWords;
        entry.status = { kind: "running", phase: "summarizing" };
      });
      post({ type: "phase", phase: "summarizing" });

      // The article is planned against what the loaded model can actually
      // take, with the generation cap planned alongside it so the two never
      // overlap; runtimes that report nothing get the fixed defaults, and a
      // model that cannot think gets no reasoning headroom out of its context.
      // An article that fits is one request; a longer one is summarized in
      // parts whose notes are then combined, and only text past the most
      // parts a run takes is dropped.
      const contextTokens = await engine.contextLength(signal);
      if (signal.aborted) {
        return;
      }
      // A preset is a custom summary with the preset's instructions; a built-in format sends none.
      // A chosen language goes with them; the page's own (the default) sends none.
      const style = { ...resolveFormat(settings), ...resolveLanguage(settings) };
      const plan = planSummary({
        text: article.text,
        contextTokens,
        maxWords: settings.maxWords,
        reasoning: engine.reasoning,
        ...(style.instructions === undefined ? {} : { instructions: style.instructions }),
        ...(style.language === undefined ? {} : { language: style.language }),
        ...(selection ? { source: "selection" as const } : {}),
        ...(article.timestamped === true ? { timestamped: true } : {}),
      });
      // Words the model reads: fewer than the source's only when the plan cut the text.
      const readWords = plan.readChars >= article.text.length ? sourceWords : countWords(article.text.slice(0, plan.readChars));
      write((entry) => {
        entry.truncated = plan.truncated;
        if (note !== undefined) {
          entry.note = note;
        }
        if (readWords < sourceWords) {
          entry.readWords = readWords;
        } else {
          delete entry.readWords;
        }
      });
      const meta = { sourceWords, ...(readWords < sourceWords ? { readWords } : {}), ...runMeta(settings) };
      post({ type: "article", title: article.title, truncated: plan.truncated, ...(note === undefined ? {} : { note }), url, meta });

      const stream = runSummary(
        engine,
        {
          article,
          ...style,
          maxWords: settings.maxWords,
          plan,
          ...(selection ? { source: "selection" as const } : {}),
          onProgress: (progress) => {
            write((entry) => {
              entry.status = { kind: "running", phase: "summarizing", progress };
            });
            post({ type: "phase", phase: "summarizing", progress });
          },
        },
        signal,
      );
      let sawContent = false;
      for await (const chunk of stream) {
        // Whitespace alone is no summary or answer (a thinking model can end with just newlines).
        sawContent ||= chunk.trim().length > 0;
        write(
          (entry) => {
            entry.markdown += chunk;
          },
          { urgent: false },
        );
        post({ type: "chunk", text: chunk });
      }
      if (!sawContent) {
        // Thinking models can spend the whole output budget reasoning and end
        // the stream cleanly with no summary; surface that instead of a
        // silent, empty "done".
        fail("empty-summary", "The model finished without producing any summary text.");
        return;
      }
      if (!signal.aborted) {
        // Queued before the entry turns done, so a panel that asks for it once told finds it.
        extracted.put(tabId, {
          url,
          ...(selection ? { source: "selection" as const } : {}),
          title: article.title,
          text: article.text,
          totalChars: article.text.length,
          readChars: plan.readChars,
          words: sourceWords,
          readWords,
        });
      }
      write((entry) => {
        entry.status = { kind: "done" };
      });
      post({ type: "done" });
      if (!signal.aborted && tabStates.get(tabId) === state && platform.storeReviewUrl) {
        void updateReviewPrompt(recordReviewSuccess, { broadcastChange: true }).catch(() => {});
      }
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      if (error instanceof EngineError) {
        fail(error.code, error.message);
      } else {
        fail("engine-error", String(error));
      }
    }
  }

  // ---- Questions about the page -----------------------------------------------------

  /**
   * Asks a question about a tab's page, once its summary is done. The page is
   * read again for every question (cheap, and current), so the stored state
   * stays small and an answer is grounded in what the page shows now; a
   * video's transcript or a PDF the summary fetched is reused instead, and
   * fetched again only when it is gone (a restart), the reader having asked.
   */
  async function startAsk(tabId: number, rawQuestion: string): Promise<void> {
    await ready;
    const question = typeof rawQuestion === "string" ? rawQuestion.trim() : "";
    if (question.length === 0 || question.length > MAX_QUESTION_CHARS) {
      return;
    }
    // Validates the entry against the page the tab shows now; a tab that
    // navigated loses its entry here, and the question with it. A panel that
    // asked about the old page (a navigation it did not see) is told, so it
    // stops offering a summary that is gone.
    const before = tabStates.get(tabId);
    const entry = await readTabState(tabId);
    if (before && !tabStates.has(tabId)) {
      resync(tabId, null);
    }
    if (!entry || entry.status.kind !== "done" || tabStates.get(tabId) !== entry) {
      return;
    }
    stopActiveRun();
    await holdRunSlot(tabId, "answer", (signal) => runAnswer(tabId, entry, question, signal));
  }

  async function runAnswer(tabId: number, entry: TabSummaryState, question: string, signal: AbortSignal): Promise<void> {
    const history = (entry.chat ?? []).filter((turn) => turn.status === "done").map(({ question: asked, answer }) => ({ question: asked, answer }));
    const turn: ChatTurn = { question, answer: "", status: "reading", excerpted: false };
    entry.chat = [...(entry.chat ?? []), turn];
    persistNow();
    broadcast(tabId, { type: "ask", question });

    const post = (event: SummarizeEvent) => {
      if (!signal.aborted) {
        broadcast(tabId, event);
      }
    };
    /** Mutates the turn; a no-op once aborted, or once the entry is no longer the tab's. */
    const write = (mutate: (turn: ChatTurn) => void, { urgent = true } = {}) => {
      if (signal.aborted || tabStates.get(tabId) !== entry) {
        return;
      }
      mutate(turn);
      if (urgent) {
        persistNow();
      } else {
        persistSoon();
      }
    };
    const fail = (code: SummarizeErrorCode, message: string) => {
      write((target) => {
        target.status = "error";
        target.error = { code, message };
      });
      post({ type: "answer-error", code, message });
    };

    try {
      const settings = await loadSettings();
      const kept = mediaArticles.get(tabId);
      let article: ExtractedArticle;
      if (kept !== undefined && urlKey(kept.url) === urlKey(entry.url)) {
        article = kept.article;
      } else {
        const extracted = await extractFromTab(tabId, entry.url, true, signal);
        if (signal.aborted) {
          return;
        }
        if (!extracted.ok) {
          fail(extracted.code, extracted.message);
          return;
        }
        article = extracted.article;
        if (extracted.media) {
          keepMediaArticle(tabId, entry.url, article);
        }
      }
      const engine = createEngine(settings);
      // Planned like a summary, against what the loaded model can take: the
      // whole page when it fits, otherwise the summary and the passages that
      // best match the question.
      const contextTokens = await engine.contextLength(signal);
      if (signal.aborted) {
        return;
      }
      const plan = planAnswer({
        text: article.text,
        // An excerpted page goes with its summary, as the summary of the
        // whole page; a selection's summary is not that, so it stays out.
        summary: entry.source === "selection" ? "" : entry.markdown,
        history,
        question,
        contextTokens,
        maxWords: settings.maxWords,
        reasoning: engine.reasoning,
      });
      write((target) => {
        target.status = "answering";
        target.excerpted = plan.pass.excerpted;
      });
      post({ type: "answer-start", excerpted: plan.pass.excerpted });

      const stream = engine.summarize(
        {
          article: { ...article, text: plan.text },
          // The answer pass ignores the format (and a preset's instructions).
          format: resolveFormat(settings).format,
          maxWords: settings.maxWords,
          maxOutputTokens: plan.outputTokens,
          pass: plan.pass,
        },
        signal,
      );
      // Once stopped, the stream may still yield (an engine that ignores the
      // signal); write and post are no-ops by then, so nothing reaches the thread.
      let sawContent = false;
      for await (const chunk of stream) {
        // Whitespace alone is no summary or answer (a thinking model can end with just newlines).
        sawContent ||= chunk.trim().length > 0;
        write(
          (target) => {
            target.answer += chunk;
          },
          { urgent: false },
        );
        post({ type: "answer-chunk", text: chunk });
      }
      if (!sawContent) {
        fail("empty-summary", "The model finished without writing an answer.");
        return;
      }
      write((target) => {
        target.status = "done";
      });
      post({ type: "answer-done" });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      if (error instanceof EngineError) {
        fail(error.code, error.message);
      } else {
        fail("engine-error", String(error));
      }
    }
  }

  /** Empties a tab's thread, stopping an answer in progress; the summary stays. */
  async function clearChat(tabId: number): Promise<void> {
    await ready;
    if (activeRun?.tabId === tabId && activeRun.kind === "answer") {
      stopActiveRun();
    }
    const entry = tabStates.get(tabId);
    if (!entry) {
      return;
    }
    entry.chat = [];
    persistNow();
    broadcast(tabId, { type: "chat-cleared" });
  }
}

/** A turn whose answer is no longer being written: done, or failed. */
function finished(turn: ChatTurn): boolean {
  return turn.status === "done" || turn.status === "error";
}
