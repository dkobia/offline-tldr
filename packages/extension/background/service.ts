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
import { MAX_QUESTION_CHARS, pageKey, planAnswer, planSummary, runSummary } from "@offline-tldr/core";
import {
  SUMMARIZE_PORT,
  type BackgroundRequest,
  type ChatTurn,
  type ExtractArticleResponse,
  type GetActivePageResponse,
  type GetPageUrlResponse,
  type GetSettingsResponse,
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
import { defaultSettings, normalizeSettings, resolveFormat } from "../lib/settings";
import { EngineError, type EngineClient } from "./engines";

const SETTINGS_KEY = "settings";
const TAB_STATE_KEY = "tab-state";
/** Finished entries that a running re-summarize of the same page replaced, so a stop or a restart can put them back. */
const REPLACED_STATE_KEY = "tab-state-replaced";
/** Streaming chunks arrive fast; batch their session-storage writes. */
const PERSIST_THROTTLE_MS = 300;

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
}

export function startBackground({ platform, createEngine, keepAliveMs = KEEP_ALIVE_MS }: BackgroundDeps): void {
  platform.initPanelBehavior();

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
    abort: AbortController;
  } | null = null;
  /**
   * Per tab, the finished entry a running re-summarize of the same page
   * replaced. A stop puts it back, and so does a restart: the running entry
   * would otherwise go, and the summary and the thread with it.
   */
  const replacedStates = new Map<number, TabSummaryState>();
  const ready = restore();

  platform.onTabRemoved((tabId) => {
    void ready.then(() => dropTabState(tabId));
  });

  platform.onMessage((message) => {
    const request = message as BackgroundRequest;
    switch (request?.type) {
      case "get-settings":
        return loadSettings().then((settings): GetSettingsResponse => ({ settings }));
      case "save-settings":
        return writeSettings(async () => normalizeSettings(request.settings, defaults));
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
          return normalizeSettings({ ...stored, ...changes }, defaults);
        });
      case "probe-engine":
        return probeEngine(normalizeSettings(request.settings, defaults));
      case "get-active-page":
        return getActivePage();
      case "get-tab-state":
        return readTabState(request.tabId, request.url).then((state): GetTabStateResponse => ({ state }));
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
          void startRun(command.tabId, command.auto);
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
  }

  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  let persistChain: Promise<void> = Promise.resolve();

  function persistNow(): void {
    clearTimeout(persistTimer);
    persistTimer = undefined;
    const snapshot = Object.fromEntries([...tabStates].map(([tabId, state]) => [String(tabId), state]));
    const replaced = Object.fromEntries([...replacedStates].map(([tabId, state]) => [String(tabId), state]));
    // Chained so a slow earlier write can never land after a newer snapshot;
    // the restore path trusts the last write. The replaced entries go first:
    // a running entry is never stored without the one it would give way to.
    persistChain = persistChain
      .then(() => platform.setSessionValue(REPLACED_STATE_KEY, replaced))
      .then(() => platform.setSessionValue(TAB_STATE_KEY, snapshot))
      .catch(() => {});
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
        tabStates.set(tabId, replaced);
        resync(tabId, replaced);
      } else {
        tabStates.delete(tabId);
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

  function broadcast(tabId: number, event: SummarizeEvent): void {
    const message: SummarizePortEvent = { type: "tab-event", tabId, event };
    for (const [port, watched] of watchers) {
      if (watched.tabId !== tabId) {
        continue;
      }
      try {
        port.postMessage(message);
      } catch {
        watchers.delete(port);
      }
    }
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
    try {
      port.postMessage(message);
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

  async function extractFromTab(tabId: number): Promise<ExtractArticleResponse> {
    return (await askTab(tabId, { type: "extract-article" })) as ExtractArticleResponse;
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

  async function startRun(tabId: number, auto: boolean): Promise<void> {
    await ready;
    stopActiveRun();
    await holdRunSlot(tabId, "summary", (signal) => runSummarize(tabId, auto, signal));
  }

  /**
   * Runs `work` as the one in-flight run. Each heartbeat writes the tab
   * store: an extension API call, which keeps the worker (and with it the
   * run) alive, and leaves the stored state current. The caller has already
   * stopped whatever ran before.
   */
  async function holdRunSlot(tabId: number, kind: "summary" | "answer", work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const abort = new AbortController();
    const run = { tabId, kind, abort };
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

  async function runSummarize(tabId: number, auto: boolean, signal: AbortSignal): Promise<void> {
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
      post({ type: "error", code, message });
    };

    try {
      const settings = await loadSettings();

      let url: string;
      try {
        url = ((await askTab(tabId, { type: "get-page-url" })) as GetPageUrlResponse).url;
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
      const chat = samePage ? (previous.chat ?? []).filter((turn) => turn.status === "done") : [];
      if (samePage && previous.status.kind === "done") {
        // Stopping this run, or a restart during it, puts the finished summary and its thread back.
        replacedStates.set(tabId, { ...previous, chat });
      } else {
        replacedStates.delete(tabId);
      }
      state = { url, status: { kind: "running", phase: "extracting" }, title: "", truncated: false, markdown: "", auto, chat };
      tabStates.set(tabId, state);
      persistNow();
      if (previous && !samePage) {
        // The panel keeps a thread across a re-summarize; another page's thread must go.
        post({ type: "chat-cleared" });
      }
      post({ type: "phase", phase: "extracting", auto });

      let extracted: ExtractArticleResponse;
      try {
        extracted = await extractFromTab(tabId);
      } catch {
        fail("page-unsupported", "This page cannot be read.");
        return;
      }
      if (!extracted?.ok) {
        fail("no-content", "No readable article text found on this page.");
        return;
      }

      const article = extracted.article;
      const engine = createEngine(settings);
      // Summarizing starts before the budget is known: asking the runtime for
      // its context can load the model, which belongs to this phase.
      write((entry) => {
        entry.title = article.title;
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
      const style = resolveFormat(settings);
      const plan = planSummary({
        text: article.text,
        contextTokens,
        maxWords: settings.maxWords,
        reasoning: engine.reasoning,
        ...(style.instructions === undefined ? {} : { instructions: style.instructions }),
      });
      write((entry) => {
        entry.truncated = plan.truncated;
      });
      post({ type: "article", title: article.title, truncated: plan.truncated });

      const stream = runSummary(
        engine,
        {
          article,
          ...style,
          maxWords: settings.maxWords,
          plan,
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
      write((entry) => {
        entry.status = { kind: "done" };
      });
      post({ type: "done" });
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
   * stays small and an answer is grounded in what the page shows now.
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
      let extracted: ExtractArticleResponse;
      try {
        extracted = await extractFromTab(tabId);
      } catch {
        fail("page-unsupported", "This page cannot be read.");
        return;
      }
      if (signal.aborted) {
        return;
      }
      if (!extracted?.ok) {
        fail("no-content", "No readable article text found on this page.");
        return;
      }
      const article = extracted.article;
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
        summary: entry.markdown,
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
