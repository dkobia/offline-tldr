// The Platform interface is the only seam through which browser-specific APIs
// are reached. chrome.* / browser.* never appear outside platform/.

import type { PdfContent } from "@offline-tldr/core";

/** A long-lived message channel (chrome.runtime.Port / browser.runtime.Port). */
export interface PlatformPort {
  readonly name: string;
  postMessage(message: unknown): void;
  onMessage(callback: (message: unknown) => void): void;
  onDisconnect(callback: () => void): void;
  disconnect(): void;
}

/**
 * One-shot message handler. Return a promise to answer the message, or
 * undefined to leave it for another handler.
 */
export type MessageHandler = (message: unknown, senderTabId: number | undefined) => Promise<unknown> | undefined;

/**
 * The tab the user is looking at in the last focused window. Deliberately
 * carries no URL: without the "tabs" permission the tabs API scrubs it
 * (content-script match patterns don't lift that), so the URL must be asked
 * of the tab's content script instead.
 */
export interface ActiveTab {
  id: number;
  /** True once the tab has finished loading. */
  complete: boolean;
  /**
   * The tab's address, when the browser shows it to the extension (the
   * tab the reader opened the panel on, through activeTab). Used only to
   * word a page the extension cannot reach, never sent anywhere.
   */
  url?: string;
}

/** One item of the extension's right-click menu. */
export interface ContextMenuItem {
  id: string;
  title: string;
  /** Where it shows: on the page itself, or on selected text. */
  contexts: readonly ("page" | "selection")[];
}

/** A click on one of the extension's menu items. */
export interface ContextMenuClick {
  menuItemId: string;
  /** The tab clicked in; undefined outside a tab. */
  tabId: number | undefined;
  windowId: number | undefined;
  /** The frame clicked in (0 is the top frame). */
  frameId: number | undefined;
  /** The selected text as the browser reports it (its line breaks may be gone), on a selection item. */
  selectionText: string | undefined;
}

/** A press of one of the extension's keyboard shortcuts (the manifest's `commands`). */
export interface CommandInvocation {
  /** The command's name in the manifest. */
  name: string;
  /**
   * The tab it was pressed in; undefined outside a tab, or where the
   * browser does not say (Firefox before 126 passes no tab).
   */
  tabId: number | undefined;
  windowId: number | undefined;
}

/** Whether the browser's built-in model can be used right now, as the Prompt API reports it. */
export type BuiltInAvailability = "unavailable" | "downloadable" | "downloading" | "available";

/** One conversation with the built-in model: a system prompt, then one streamed answer. */
export interface BuiltInSession {
  /** The session's whole context in tokens (the system prompt included), or null when the browser does not say. */
  readonly contextWindow: number | null;
  /** The model's answer to `input`, as text deltas. */
  stream(input: string, signal?: AbortSignal): AsyncIterable<string>;
  /** Frees the session; a pending stream errors. */
  destroy(): void;
}

/** What a session is asked to write. */
export interface BuiltInOutputOptions {
  /**
   * The language the answer is expected in (a BCP 47 code), declared to the
   * browser; absent means English, as every prompt is written. The browser
   * supports only a few, so check availability with it before creating.
   */
  outputLanguage?: string;
}

export interface BuiltInSessionOptions extends BuiltInOutputOptions {
  /** The system prompt, sent once ahead of the conversation. */
  system?: string;
  signal?: AbortSignal;
  /**
   * Download progress, 0 to 1, when creating the session first has to fetch
   * the model. Chrome does that only from a page the user just interacted
   * with, so the panel starts the download; the background only uses a model
   * that is already there.
   */
  onProgress?: (fraction: number) => void;
}

/**
 * The browser's own on-device model (Chrome's Gemini Nano, through the Prompt
 * API). Inference runs inside the browser; nothing is sent anywhere. The
 * model is the browser's: one download, shared by every site and extension
 * that uses it.
 */
export interface BuiltInModel {
  /** Whether a session can be used now; with an output language, whether one that writes it can (anything but "available" means not here and now). */
  availability(options?: BuiltInOutputOptions): Promise<BuiltInAvailability>;
  /** Creates a session, downloading the model first when it is not there yet (see BuiltInSessionOptions.onProgress). */
  create(options?: BuiltInSessionOptions): Promise<BuiltInSession>;
}

/** A PDF read, or why it could not be: it needs a password, or pdf.js cannot open it. */
export type PdfReadResult = { ok: true; content: PdfContent } | { ok: false; reason: "password" | "unreadable" };

/**
 * Reads a PDF's text in an extension document, never in the page that
 * showed it: Chrome's offscreen document runs pdf.js and its worker (a
 * service worker cannot). Only text is read; nothing in the PDF is rendered
 * or run, and nothing is fetched.
 */
export interface PdfReader {
  /**
   * The PDF's text (its first `maxPages` pages, as lines) and metadata
   * title, from its bytes in base64 (as extension messaging carries them).
   * Rejects when the signal aborts or the reader stops.
   */
  read(data: string, options: { maxPages: number; signal?: AbortSignal }): Promise<PdfReadResult>;
}

export interface Platform {
  /** Which build this is; used for target-specific styling, never for logic branches. */
  readonly name: "chrome" | "firefox";

  /** The extension's manifest version (for example, "0.5.0"). */
  readonly version: string;

  /**
   * The browser store's reviews page for this build, when listed.
   * Chrome: Chrome Web Store reviews page. Firefox: undefined until listed.
   */
  readonly storeReviewUrl: string | undefined;

  /**
   * The browser's built-in model, when the browser has one. Chrome: always
   * present (its availability says whether this Chrome and this device can
   * run it). Firefox: none.
   */
  readonly builtInModel: BuiltInModel | undefined;

  /**
   * Reads PDFs the reader asked to summarize. Chrome: an offscreen document
   * with pdf.js. Firefox: none, since its own PDF viewer runs no content
   * scripts, so no PDF tab ever hands the extension its bytes.
   */
  readonly pdfReader: PdfReader | undefined;

  /**
   * Whether the reader allowed the extension on file:// pages (Chrome's
   * "Allow access to file URLs"); undefined where the browser has no such
   * switch. Without it a local PDF or page cannot be read at all.
   */
  fileSchemeAccess(): Promise<boolean | undefined>;

  getSetting<T>(key: string, fallback: T): Promise<T>;
  setSetting<T>(key: string, value: T): Promise<void>;

  /**
   * Session-scoped storage (storage.session): survives background restarts
   * within a browser session, cleared when the browser exits. Holds the
   * per-tab summary store, which must not outlive the tabs it describes.
   */
  getSessionValue<T>(key: string, fallback: T): Promise<T>;
  setSessionValue<T>(key: string, value: T): Promise<void>;
  /** Removes a session value, so a dropped one takes no room at all. */
  removeSessionValue(key: string): Promise<void>;

  /** Sends a one-shot message to the background and awaits the response. */
  sendMessage(message: unknown): Promise<unknown>;
  /**
   * Sends a one-shot message to the content script of a tab: of one frame
   * when `frameId` is given (0 is the top frame), otherwise of the frames
   * that listen. Rejects when there is no listener.
   */
  sendTabMessage(tabId: number, message: unknown, frameId?: number): Promise<unknown>;
  onMessage(handler: MessageHandler): void;

  /** Opens a long-lived port to the background. */
  connect(name: string): PlatformPort;
  onConnect(callback: (port: PlatformPort) => void): void;

  /** The tab the user is looking at in the last focused window. */
  getActiveTab(): Promise<ActiveTab | undefined>;

  /**
   * Notifies when the active page may have changed: tab switch, a page load
   * finishing, or an in-page (SPA) URL change on the active tab. Callers
   * re-query getActiveTab and decide; the events carry no payload.
   */
  onActiveTabChanged(listener: () => void): void;

  /** Notifies when a tab is closed; the background drops that tab's summary state. */
  onTabRemoved(listener: (tabId: number) => void): void;

  /**
   * Injects the content script into a tab. Needed for tabs that were already
   * open when the extension was installed or reloaded: declared content
   * scripts are only added to pages loaded afterwards.
   */
  injectContentScript(tabId: number): Promise<void>;

  /** Chrome: make the toolbar button open the side panel. Firefox: no-op (popup). */
  initPanelBehavior(): void;

  /**
   * Replaces the extension's right-click menu items with these (removing
   * every item first, so it is safe to call at each background start).
   * Resolves once they are created.
   */
  createContextMenus(items: readonly ContextMenuItem[]): Promise<void>;

  /** Notifies of a click on one of the extension's menu items. Register at background load. */
  onContextMenuClick(listener: (click: ContextMenuClick) => void): void;

  /**
   * Opens the panel for a tab: Chrome's side panel, Firefox's popup (over
   * the focused window, so a tab is not needed there). The browser allows it
   * only during a user gesture, so call it synchronously in the gesture's
   * handler (a menu click, a shortcut), before any await. Best effort: a
   * refusal is swallowed, and whatever runs still shows when the panel opens.
   */
  openPanel(tabId: number | undefined, windowId: number | undefined): void;

  /**
   * Notifies of a press of one of the extension's keyboard shortcuts; the
   * press is a user gesture, like a menu click. Register at background load.
   */
  onCommand(listener: (invocation: CommandInvocation) => void): void;

  /**
   * The shortcut the browser has set for a command, as the browser writes it
   * ("Alt+Shift+S", or "⌃⇧S" on a Mac), or "" when none is set: the reader
   * removed it, or the browser or another extension already had the keys.
   */
  commandShortcut(name: string): Promise<string>;
}
