// Protocol types shared between the extension surfaces (background, content, panel).
// Type-only imports from core are allowed; runtime imports are not.

import type { ExtractedArticle, SummaryFormat, SummaryProgress } from "@offline-tldr/core";

export type { ExtractedArticle, SummaryFormat, SummaryRequest } from "@offline-tldr/core";

/** Where a long page's run is: notes on part 2 of 4, or combining the parts. */
export type SummarizeProgress = SummaryProgress;

/**
 * Which on-device model the extension talks to: the browser's own built-in
 * model (Chrome's Gemini Nano, through the Prompt API) or a local server.
 */
export type EngineKind = "builtin" | "ollama" | "lmstudio" | "llamacpp" | "omlx" | "custom";

export interface Settings {
  engine: EngineKind;
  /** Base URL of the local server, e.g. "http://localhost:11434". Localhost only. Unused by the built-in model. */
  endpoint: string;
  /** Model identifier as the server knows it, e.g. "llama3.2" or "phi3". Unused by the built-in model. */
  model: string;
  /**
   * Bearer token for an OpenAI-compatible server that requires one (oMLX
   * always does; llama.cpp and LM Studio can). Empty for none. A credential:
   * stored only in the extension's local storage, sent only to the endpoint.
   */
  apiKey: string;
  format: SummaryFormat;
  /** Soft cap on summary length, in words. */
  maxWords: number;
  /** Summarize automatically while the panel is open and the active page changes. */
  autoSummarize: boolean;
}

/** Result of probing the configured engine: a local server's endpoint, or the browser's built-in model. */
export type EngineStatus =
  | { state: "ok"; models: string[] }
  | { state: "unreachable"; detail?: string }
  /** Reachable but the server rejects browser-extension origins (Ollama without OLLAMA_ORIGINS). */
  | { state: "forbidden" }
  /** Reachable but the server wants an API key (HTTP 401): none was sent, or it was rejected. */
  | { state: "unauthorized"; detail?: string }
  /** The browser can run its built-in model but has not downloaded it yet; a user gesture in the panel starts that. */
  | { state: "downloadable" }
  /** The browser is downloading its built-in model; `progress` (0 to 1) is known only to the panel that started it. */
  | { state: "downloading"; progress?: number }
  /** The browser has no built-in model, or this device falls below its requirements. */
  | { state: "unsupported" }
  | { state: "error"; detail: string };

// ---- Panel/content -> background one-shot messages ----------------------------------

export type BackgroundRequest =
  | { type: "get-settings" }
  | { type: "save-settings"; settings: Settings }
  | { type: "probe-engine"; settings: Settings }
  | { type: "get-active-page" }
  | { type: "get-tab-state"; tabId: number; url: string };

export interface GetSettingsResponse {
  settings: Settings;
}

export interface ProbeEngineResponse {
  status: EngineStatus;
}

/**
 * The page the user is looking at. The URL comes from the tab's content
 * script (location.href), not from the tabs API: without the "tabs"
 * permission Chrome scrubs tabs.Tab.url, and content-script match patterns
 * deliberately do not lift that (scriptable hosts are not explicit hosts).
 */
export interface ActivePage {
  tabId: number;
  url: string;
  /** True once the tab has finished loading. */
  complete: boolean;
}

/** Null when there is no active tab or its content script is unreachable (browser-internal pages). */
export interface GetActivePageResponse {
  page: ActivePage | null;
}

// ---- Background -> content ----------------------------------------------------------

export interface ExtractArticleRequest {
  type: "extract-article";
}

export type ExtractArticleResponse =
  | { ok: true; article: ExtractedArticle }
  | { ok: false; error: "no-content" };

export interface GetPageUrlRequest {
  type: "get-page-url";
}

export interface GetPageUrlResponse {
  url: string;
}

// ---- Content -> extension pages -----------------------------------------------------

/**
 * Broadcast by the content script on same-document (SPA) navigations, which
 * never reach tabs.onUpdated as a load. Nobody needs to answer it; the open
 * panel reacts, the background ignores it.
 */
export interface PageChangedNotice {
  type: "page-changed";
}

// ---- Per-tab summary state ----------------------------------------------------------

/**
 * One question about the page and its answer. The thread lives in the tab's
 * entry, beside the summary, and goes wherever the entry goes: kept across
 * tab switches and restarts, dropped when the tab navigates or closes.
 */
export interface ChatTurn {
  question: string;
  /** The answer's Markdown so far (complete once status is done). */
  answer: string;
  /** reading: extracting the page and sizing the request; answering: the request is out; done; error. */
  status: "reading" | "answering" | "done" | "error";
  /** Answered from passages of a long page, not the whole page. */
  excerpted: boolean;
  error?: { code: SummarizeErrorCode; message: string };
}

/**
 * Everything the background remembers about one tab: its summary, and the
 * questions asked about the page since. The panel's source of truth when it
 * activates a tab.
 */
export interface TabSummaryState {
  /** URL the run was started for; a tab showing a different page invalidates the entry. */
  url: string;
  status:
    | { kind: "running"; phase: "extracting" }
    /** progress is set while a long page runs in parts. */
    | { kind: "running"; phase: "summarizing"; progress?: SummarizeProgress }
    | { kind: "done" }
    | { kind: "error"; code: SummarizeErrorCode; message: string };
  title: string;
  truncated: boolean;
  /** Summary markdown accumulated so far (complete once status is done). */
  markdown: string;
  /** Whether an auto run produced it; auto runs render expected errors quietly. */
  auto: boolean;
  /** Questions about the page, oldest first. Absent in entries stored by an older version, which means none. */
  chat?: ChatTurn[];
}

export interface GetTabStateResponse {
  state: TabSummaryState | null;
}

// ---- Summarize stream (panel <-> background over a long-lived port) -----------------

export const SUMMARIZE_PORT = "summarize";

/**
 * Commands the panel sends over the port. `watch` subscribes the port to one
 * tab's run events and answers with a `tab-state` snapshot; the panel's
 * `watchId` is echoed back so a snapshot from a superseded watch is
 * discardable. `url` is the page the panel believes the tab shows; when the
 * panel cannot see one (browser-internal pages) the background asks the tab
 * itself. Runs are keyed to tabs, not ports: disconnecting only unsubscribes,
 * and `cancel` is how a run is actually stopped, a summary or an answer.
 * `ask` asks a question about the tab's page once its summary is done;
 * `clear-chat` empties the tab's thread, stopping an answer in progress.
 */
export type SummarizeCommand =
  | { type: "watch"; tabId: number; url?: string; watchId: number }
  | { type: "start"; tabId: number; auto: boolean }
  | { type: "cancel"; tabId: number }
  | { type: "ask"; tabId: number; question: string }
  | { type: "clear-chat"; tabId: number };

/** Events the background posts to a port: the snapshot answering a watch, then per-tab run deltas. */
export type SummarizePortEvent =
  | { type: "tab-state"; watchId: number; tabId: number; state: TabSummaryState | null }
  | { type: "tab-event"; tabId: number; event: SummarizeEvent };

export type SummarizeErrorCode =
  | "page-unsupported"
  | "no-content"
  | "engine-unreachable"
  | "origin-forbidden"
  /** The server requires an API key and none was configured, or it rejected the one sent. */
  | "unauthorized"
  | "model-missing"
  /** The browser's built-in model is not downloaded, still downloading, or not supported on this device. */
  | "model-unavailable"
  | "empty-summary"
  | "engine-error";

export type SummarizeEvent =
  /** "extracting" opens a run; it carries the run's mode so a watcher synced to an older snapshot adopts it. */
  | { type: "phase"; phase: "extracting"; auto: boolean }
  /** Repeated with progress for each pass of a long page: each part's notes, then combining them. */
  | { type: "phase"; phase: "summarizing"; progress?: SummarizeProgress }
  | { type: "article"; title: string; truncated: boolean }
  | { type: "chunk"; text: string }
  | { type: "done" }
  | { type: "error"; code: SummarizeErrorCode; message: string }
  /** A question opens a turn (status reading). */
  | { type: "ask"; question: string }
  /** The answer's request is out (status answering). */
  | { type: "answer-start"; excerpted: boolean }
  | { type: "answer-chunk"; text: string }
  | { type: "answer-done" }
  | { type: "answer-error"; code: SummarizeErrorCode; message: string }
  /** An unfinished answer was stopped (cancelled or superseded); its turn is gone. */
  | { type: "answer-stopped" }
  | { type: "chat-cleared" };
