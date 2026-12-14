import { describe, expect, it, vi } from "vitest";
import { MAX_PARTS, outputTokenCap, timestampPromptChars, type SummaryRequest } from "@offline-tldr/core";
import type {
  ChatTurn,
  EngineStatus,
  ExtractedText,
  GetExtractedTextResponse,
  GetReviewPromptResponse,
  ReviewPromptChangedNotice,
  Settings,
  SummarizeEvent,
  SummarizePortEvent,
  TabSummaryState,
} from "@offline-tldr/shared";
import type {
  ActiveTab,
  BuiltInModel,
  CommandInvocation,
  ContextMenuClick,
  ContextMenuItem,
  MessageHandler,
  PdfReader,
  Platform,
  PlatformPort,
} from "../platform/types";
import { DEFAULT_SETTINGS } from "../lib/settings";
import type { EngineClient } from "./engines";
import { EngineError } from "./engines";
import { startBackground } from "./service";
import { MAX_EXTRACTED_CHARS } from "./extracted-store";
import { REVIEW_MIN_SUCCESSES, REVIEW_PROMPT_KEY } from "../lib/review-prompt";

// ---- Fakes --------------------------------------------------------------------------

class FakePort implements PlatformPort {
  readonly name = "summarize";
  readonly received: SummarizePortEvent[] = [];
  private messageCallbacks: ((message: unknown) => void)[] = [];
  private disconnectCallbacks: (() => void)[] = [];

  postMessage(message: unknown): void {
    this.received.push(message as SummarizePortEvent);
  }
  onMessage(callback: (message: unknown) => void): void {
    this.messageCallbacks.push(callback);
  }
  onDisconnect(callback: () => void): void {
    this.disconnectCallbacks.push(callback);
  }
  disconnect(): void {
    for (const callback of this.disconnectCallbacks) {
      callback();
    }
  }
  /** Simulates the panel sending a command into the background. */
  send(message: unknown): void {
    for (const callback of this.messageCallbacks) {
      callback(message);
    }
  }
  /** The run events streamed to this port, unwrapped. */
  runEvents(): SummarizeEvent[] {
    return this.received.flatMap((event) => (event.type === "tab-event" ? [event.event] : []));
  }
  /** The state snapshots answering this port's watches. */
  snapshots(): (TabSummaryState | null)[] {
    return this.received.flatMap((event) => (event.type === "tab-state" ? [event.state] : []));
  }
}

interface FakePlatformOptions {
  activeTabId?: number | undefined;
  /** Responses for consecutive sendTabMessage calls; an Error entry rejects. */
  tabResponses?: (unknown | Error)[];
  /** Pre-seeded storage.session contents (simulates a background restart). */
  session?: Record<string, unknown>;
  /** Hold session writes open until releaseSessionWrites() (simulates slow storage). */
  gateSessionWrites?: boolean;
  /** The browser's built-in model, when this fake browser has one; the fake engine still answers the calls. */
  builtInModel?: BuiltInModel;
  /** Answers tab messages by content instead of from the queue (an Error rejects). */
  respond?: (message: { type?: string }, frameId: number | undefined, tabId: number) => unknown;
  /** The browser's PDF reader, when this fake browser has one. */
  pdfReader?: PdfReader;
  /** Holds each settings write open until it resolves (simulates slow storage.local). */
  settingWriteGate?: () => Promise<void>;
  /** Store reviews URL for this fake build (defaults to Chrome Web Store; pass undefined for Firefox). */
  storeReviewUrl?: string | undefined;
}

const TEST_STORE_REVIEW_URL =
  "https://chromewebstore.google.com/detail/offline-tldr-private-ai-s/cgibooiickogggdkhpbmflgookgjpbnl/reviews";

class FakePlatform implements Platform {
  readonly name = "chrome";
  readonly version = "0.5.0";
  readonly storeReviewUrl: string | undefined;
  readonly builtInModel: BuiltInModel | undefined;
  readonly pdfReader: PdfReader | undefined;
  readonly storage = new Map<string, unknown>();
  readonly session = new Map<string, unknown>();
  readonly injectedTabs: number[] = [];
  readonly tabMessages: unknown[] = [];
  readonly tabMessageTargets: number[] = [];
  /** The frame each tab message was sent to; undefined means every frame that listens. */
  readonly tabMessageFrames: (number | undefined)[] = [];
  /** Every set of menu items created, in order. */
  readonly menus: ContextMenuItem[][] = [];
  /** Every request to open the panel, in order. */
  readonly openedPanels: { tabId: number | undefined; windowId: number | undefined }[] = [];
  private menuListener: ((click: ContextMenuClick) => void) | undefined;
  private commandListener: ((invocation: CommandInvocation) => void) | undefined;
  /** How many times the active tab was asked for. */
  activeTabLookups = 0;
  private readonly respond: FakePlatformOptions["respond"];
  private readonly settingWriteGate: FakePlatformOptions["settingWriteGate"];
  private messageHandler: MessageHandler | undefined;
  private connectCallback: ((port: PlatformPort) => void) | undefined;
  private tabRemovedListener: ((tabId: number) => void) | undefined;
  private readonly tabResponses: (unknown | Error)[];
  private readonly activeTabId: number | undefined;
  private sessionGateOpen: boolean;
  private pendingSessionWrites: (() => void)[] = [];
  private inFlightSessionWrites = 0;
  /** High-water mark of concurrent session writes; 1 means writes are serialized. */
  maxInFlightSessionWrites = 0;

  constructor(options: FakePlatformOptions = {}) {
    this.activeTabId = "activeTabId" in options ? options.activeTabId : 1;
    this.storeReviewUrl = "storeReviewUrl" in options ? options.storeReviewUrl : TEST_STORE_REVIEW_URL;
    this.builtInModel = options.builtInModel;
    this.pdfReader = options.pdfReader;
    this.tabResponses = options.tabResponses ?? [];
    this.respond = options.respond;
    this.settingWriteGate = options.settingWriteGate;
    this.sessionGateOpen = !options.gateSessionWrites;
    for (const [key, value] of Object.entries(options.session ?? {})) {
      this.session.set(key, value);
    }
  }

  async fileSchemeAccess(): Promise<boolean | undefined> {
    return true;
  }
  async getSetting<T>(key: string, fallback: T): Promise<T> {
    return (this.storage.get(key) as T | undefined) ?? fallback;
  }
  /** Every storage.local write issued, so capped writes are observable. */
  settingWrites = 0;
  async setSetting<T>(key: string, value: T): Promise<void> {
    await this.settingWriteGate?.();
    this.settingWrites += 1;
    this.storage.set(key, value);
  }
  /** Every storage.session write issued, so a heartbeat is observable. */
  sessionWrites = 0;
  async getSessionValue<T>(key: string, fallback: T): Promise<T> {
    return (this.session.get(key) as T | undefined) ?? fallback;
  }
  async setSessionValue<T>(key: string, value: T): Promise<void> {
    this.sessionWrites += 1;
    this.inFlightSessionWrites += 1;
    this.maxInFlightSessionWrites = Math.max(this.maxInFlightSessionWrites, this.inFlightSessionWrites);
    if (!this.sessionGateOpen) {
      await new Promise<void>((resolve) => this.pendingSessionWrites.push(resolve));
    }
    // storage.session structured-clones; mirror that so later mutations of
    // live objects cannot mask missing writes.
    this.session.set(key, structuredClone(value));
    this.inFlightSessionWrites -= 1;
  }
  async removeSessionValue(key: string): Promise<void> {
    this.sessionWrites += 1;
    this.inFlightSessionWrites += 1;
    this.maxInFlightSessionWrites = Math.max(this.maxInFlightSessionWrites, this.inFlightSessionWrites);
    if (!this.sessionGateOpen) {
      await new Promise<void>((resolve) => this.pendingSessionWrites.push(resolve));
    }
    this.session.delete(key);
    this.inFlightSessionWrites -= 1;
  }
  /** Opens the write gate and completes writes as they are issued. */
  releaseSessionWrites(): void {
    this.sessionGateOpen = true;
    this.pendingSessionWrites.splice(0).forEach((resolve) => resolve());
  }
  /** Notices the background broadcast to the extension's pages (the panels). */
  readonly broadcasts: unknown[] = [];
  async sendMessage(message: unknown): Promise<unknown> {
    this.broadcasts.push(message);
    return undefined;
  }
  async sendTabMessage(tabId: number, message: unknown, frameId?: number): Promise<unknown> {
    this.tabMessageTargets.push(tabId);
    this.tabMessages.push(message);
    this.tabMessageFrames.push(frameId);
    const next = this.respond ? this.respond(message as { type?: string }, frameId, tabId) : this.tabResponses.shift();
    if (next instanceof Error) {
      throw next;
    }
    return next;
  }
  onMessage(handler: MessageHandler): void {
    this.messageHandler = handler;
  }
  connect(): PlatformPort {
    throw new Error("not used by the background");
  }
  onConnect(callback: (port: PlatformPort) => void): void {
    this.connectCallback = callback;
  }
  async getActiveTab(): Promise<ActiveTab | undefined> {
    this.activeTabLookups += 1;
    return this.activeTabId === undefined ? undefined : { id: this.activeTabId, complete: true };
  }
  onActiveTabChanged(): void {}
  onTabRemoved(listener: (tabId: number) => void): void {
    this.tabRemovedListener = listener;
  }
  async injectContentScript(tabId: number): Promise<void> {
    this.injectedTabs.push(tabId);
  }
  initPanelBehavior(): void {}
  async createContextMenus(items: readonly ContextMenuItem[]): Promise<void> {
    this.menus.push([...items]);
  }
  onContextMenuClick(listener: (click: ContextMenuClick) => void): void {
    this.menuListener = listener;
  }
  openPanel(tabId: number | undefined, windowId: number | undefined): void {
    this.openedPanels.push({ tabId, windowId });
  }
  onCommand(listener: (invocation: CommandInvocation) => void): void {
    this.commandListener = listener;
  }
  async commandShortcut(): Promise<string> {
    return "Alt+Shift+S";
  }
  /** Simulates a press of one of the extension's shortcuts. */
  pressShortcut(invocation: Partial<CommandInvocation> & { name: string }): void {
    if (!this.commandListener) {
      throw new Error("no command listener registered");
    }
    this.commandListener({ tabId: 1, windowId: 7, ...invocation });
  }
  /** Simulates a click on one of the extension's menu items. */
  clickMenu(click: Partial<ContextMenuClick> & { menuItemId: string }): void {
    if (!this.menuListener) {
      throw new Error("no menu click listener registered");
    }
    this.menuListener({ tabId: 1, windowId: 7, frameId: 0, selectionText: undefined, ...click });
  }

  /** Simulates a one-shot message from the panel; undefined = unhandled. */
  dispatch(message: unknown): Promise<unknown> | undefined {
    if (!this.messageHandler) {
      throw new Error("no message handler registered");
    }
    return this.messageHandler(message, undefined);
  }
  /** Simulates the panel opening a port. */
  openPort(): FakePort {
    if (!this.connectCallback) {
      throw new Error("no connect callback registered");
    }
    const port = new FakePort();
    this.connectCallback(port);
    return port;
  }
  /** Simulates a tab closing. */
  removeTab(tabId: number): void {
    this.tabRemovedListener?.(tabId);
  }
  /** The per-tab store as last mirrored to storage.session. */
  persistedStates(): Record<string, TabSummaryState> {
    return (this.session.get("tab-state") as Record<string, TabSummaryState> | undefined) ?? {};
  }
}

class FakeEngine implements EngineClient {
  readonly name = "fake";
  /** Whether the budget reserves thinking headroom; the servers' default. */
  reasoning = true;
  requests: SummaryRequest[] = [];
  signals: (AbortSignal | undefined)[] = [];
  /** What contextLength() reports; null mimics a runtime that cannot say. */
  contextTokens: number | null = null;

  constructor(
    private readonly chunks: string[] = [],
    private readonly failure?: Error,
    private readonly probeStatus: EngineStatus = { state: "ok", models: ["m"] },
    /** Resolved between chunks so tests can interleave (e.g. cancel mid-stream). */
    private readonly gate: () => Promise<void> = async () => {},
  ) {}

  get signal(): AbortSignal | undefined {
    return this.signals.at(-1);
  }

  async probe(): Promise<EngineStatus> {
    return this.probeStatus;
  }

  async contextLength(): Promise<number | null> {
    return this.contextTokens;
  }

  async *summarize(request: SummaryRequest, signal?: AbortSignal): AsyncIterable<string> {
    this.requests.push(request);
    this.signals.push(signal);
    if (this.failure) {
      throw this.failure;
    }
    for (const chunk of this.chunks) {
      await this.gate();
      if (signal?.aborted) {
        return;
      }
      yield chunk;
    }
  }
}

const PAGE_URL = "https://example.com/article";
const URL_RESPONSE = { url: PAGE_URL };
const ARTICLE = { ok: true, article: { title: "T", text: "Body. ".repeat(50).trim() } };

function start(
  platform: FakePlatform,
  engine: EngineClient,
  keepAliveMs?: number,
  fetchFile?: (url: string, init: { signal?: AbortSignal }) => Promise<Response>,
): { engineSettings: Settings[] } {
  const engineSettings: Settings[] = [];
  startBackground({
    ...(keepAliveMs === undefined ? {} : { keepAliveMs }),
    ...(fetchFile === undefined ? {} : { fetchFile }),
    platform,
    createEngine: (settings) => {
      engineSettings.push(settings);
      return engine;
    },
  });
  return { engineSettings };
}

/** Opens a port, watches the tab, starts a run, and waits for it to settle. */
async function summarizeAndWait(platform: FakePlatform, tabId = 1): Promise<FakePort> {
  const port = platform.openPort();
  port.send({ type: "watch", tabId, url: PAGE_URL, watchId: 1 });
  port.send({ type: "start", tabId, auto: false });
  await waitForSettled(port);
  return port;
}

async function waitForSettled(port: FakePort): Promise<void> {
  await waitFor(() => port.runEvents().some((event) => event.type === "done" || event.type === "error"));
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !predicate(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (!predicate()) {
    throw new Error("condition never became true");
  }
}

// ---- Tests --------------------------------------------------------------------------

describe("messages", () => {
  it("returns normalized default settings when storage is empty", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    expect(await platform.dispatch({ type: "get-settings" })).toEqual({ settings: DEFAULT_SETTINGS });
  });

  it("normalizes an update and persists", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    const saved = (await platform.dispatch({
      type: "update-settings",
      changes: { ...DEFAULT_SETTINGS, endpoint: "http://evil.example.com", maxWords: 5 },
    })) as { settings: Settings };
    expect(saved.settings.endpoint).toBe("http://localhost:11434");
    expect(saved.settings.maxWords).toBe(30);
    expect(await platform.dispatch({ type: "get-settings" })).toEqual({ settings: saved.settings });
  });

  it("updates only the fields given, over the settings as stored", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    const presets = [{ id: "p1", name: "Simply", instructions: "Explain it simply." }];
    await platform.dispatch({ type: "update-settings", changes: { ...DEFAULT_SETTINGS, presets } });
    // A panel whose copy predates the presets changes only the format.
    const updated = (await platform.dispatch({ type: "update-settings", changes: { format: "preset:p1" } })) as { settings: Settings };
    expect(updated.settings.presets).toEqual(presets);
    expect(updated.settings.format).toBe("preset:p1");
    expect(await platform.dispatch({ type: "get-settings" })).toEqual({ settings: updated.settings });
  });

  it("lands concurrent updates of different fields one after the other", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    await Promise.all([
      platform.dispatch({ type: "update-settings", changes: { format: "one-liner" } }),
      platform.dispatch({ type: "update-settings", changes: { autoSummarize: true } }),
    ]);
    const { settings } = (await platform.dispatch({ type: "get-settings" })) as { settings: Settings };
    expect(settings.format).toBe("one-liner");
    expect(settings.autoSummarize).toBe(true);
  });

  it("lands a summary language changed in one panel beside another panel's format change, and drops an unknown one", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    await Promise.all([
      platform.dispatch({ type: "update-settings", changes: { summaryLanguage: "de" } }),
      platform.dispatch({ type: "update-settings", changes: { format: "one-liner" } }),
    ]);
    const { settings } = (await platform.dispatch({ type: "get-settings" })) as { settings: Settings };
    expect(settings.summaryLanguage).toBe("de");
    expect(settings.format).toBe("one-liner");
    const unknown = (await platform.dispatch({ type: "update-settings", changes: { summaryLanguage: "xx" } })) as { settings: Settings };
    expect(unknown.settings.summaryLanguage).toBe("");
  });

  it("tells every open panel after a settings write", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    await platform.dispatch({ type: "update-settings", changes: { autoSummarize: false } });
    await platform.dispatch({ type: "update-settings", changes: DEFAULT_SETTINGS });
    expect(platform.broadcasts).toEqual([{ type: "settings-changed" }, { type: "settings-changed" }]);
  });

  it("drops a conditional update whose condition no longer holds, and writes nothing", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    await platform.dispatch({ type: "update-settings", changes: { ...DEFAULT_SETTINGS, engine: "ollama", model: "llama3.2" } });
    const broadcastsBefore = platform.broadcasts.length;
    // A panel still on LM Studio adopts that server's first model.
    const stale = (await platform.dispatch({
      type: "update-settings",
      changes: { model: "google/gemma-4-e4b" },
      when: { engine: "lmstudio", endpoint: "http://localhost:1234" },
    })) as { settings: Settings };
    expect(stale.settings.model).toBe("llama3.2");
    expect(platform.broadcasts.length).toBe(broadcastsBefore);
    const current = (await platform.dispatch({
      type: "update-settings",
      changes: { model: "qwen3" },
      when: { engine: "ollama", endpoint: "http://localhost:11434" },
    })) as { settings: Settings };
    expect(current.settings.model).toBe("qwen3");
  });

  it("keeps a model chosen in another window over a first-run pick", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    await platform.dispatch({ type: "update-settings", changes: { ...DEFAULT_SETTINGS, model: "qwen3" } });
    const picked = (await platform.dispatch({
      type: "update-settings",
      changes: { model: "llama3.2" },
      when: { engine: DEFAULT_SETTINGS.engine, endpoint: DEFAULT_SETTINGS.endpoint, model: "" },
    })) as { settings: Settings };
    expect(picked.settings.model).toBe("qwen3");
  });

  it("normalizes an update like a save", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    const updated = (await platform.dispatch({ type: "update-settings", changes: { endpoint: "http://evil.example.com", format: "preset:gone" } })) as { settings: Settings };
    expect(updated.settings.endpoint).toBe("http://localhost:11434");
    expect(updated.settings.format).toBe("bullets");
  });

  it("probes with normalized settings and returns the engine status", async () => {
    const platform = new FakePlatform();
    const { engineSettings } = start(platform, new FakeEngine([], undefined, { state: "forbidden" }));
    const response = await platform.dispatch({
      type: "probe-engine",
      settings: { ...DEFAULT_SETTINGS, endpoint: "http://localhost:11434/" },
    });
    expect(response).toEqual({ status: { state: "forbidden" } });
    expect(engineSettings[0]?.endpoint).toBe("http://localhost:11434");
  });

  it("defaults to the browser's built-in model where there is one, and keeps a saved engine", async () => {
    const builtInModel: BuiltInModel = { availability: async () => "available", create: () => Promise.reject(new Error("unused")) };
    const platform = new FakePlatform({ builtInModel });
    const { engineSettings } = start(platform, new FakeEngine());
    expect(await platform.dispatch({ type: "get-settings" })).toEqual({ settings: { ...DEFAULT_SETTINGS, engine: "builtin" } });
    // Garbage in storage falls back to the same default.
    await platform.dispatch({ type: "update-settings", changes: { engine: "cloud" } });
    expect(await platform.dispatch({ type: "get-settings" })).toEqual({ settings: { ...DEFAULT_SETTINGS, engine: "builtin" } });
    // A saved server stays.
    await platform.dispatch({ type: "update-settings", changes: { ...DEFAULT_SETTINGS, model: "llama3.2" } });
    expect(await platform.dispatch({ type: "get-settings" })).toEqual({ settings: { ...DEFAULT_SETTINGS, model: "llama3.2" } });
    await platform.dispatch({ type: "probe-engine", settings: {} });
    expect(engineSettings.at(-1)?.engine).toBe("builtin");

    // A browser without one keeps Ollama.
    const plain = new FakePlatform();
    start(plain, new FakeEngine());
    expect(await plain.dispatch({ type: "get-settings" })).toEqual({ settings: DEFAULT_SETTINGS });
  });

  it("leaves unknown messages unhandled", () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    expect(platform.dispatch({ type: "mystery" })).toBeUndefined();
  });
});

describe("get-active-page", () => {
  it("returns the active tab with the URL its content script reports", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE] });
    start(platform, new FakeEngine());
    expect(await platform.dispatch({ type: "get-active-page" })).toEqual({
      page: { tabId: 1, url: PAGE_URL, complete: true },
    });
    expect(platform.tabMessages).toEqual([{ type: "get-page-url" }]);
  });

  it("injects the content script and retries when the tab has no listener", async () => {
    const platform = new FakePlatform({
      tabResponses: [new Error("no listener"), { url: "https://example.com/late" }],
    });
    start(platform, new FakeEngine());
    expect(await platform.dispatch({ type: "get-active-page" })).toEqual({
      page: { tabId: 1, url: "https://example.com/late", complete: true },
    });
    expect(platform.injectedTabs).toEqual([1]);
  });

  it("returns a null page when there is no active tab or the content script stays unreachable", async () => {
    const noTab = new FakePlatform({ activeTabId: undefined });
    start(noTab, new FakeEngine());
    expect(await noTab.dispatch({ type: "get-active-page" })).toEqual({ page: null });

    const unreachable = new FakePlatform({
      tabResponses: [new Error("no listener"), new Error("still no listener")],
    });
    start(unreachable, new FakeEngine());
    expect(await unreachable.dispatch({ type: "get-active-page" })).toEqual({ page: null });
  });
});

describe("input budget", () => {
  const LONG_ARTICLE = { ok: true, article: { title: "T", text: "x".repeat(30_000) } };

  it("summarizes a long article in parts when the runtime reports no context", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG_ARTICLE] });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    expect(port.runEvents()).toContainEqual(expect.objectContaining({ type: "article", title: "T", truncated: false }));
    expect(engine.requests.map((request) => request.pass?.kind)).toEqual(["notes", "notes", "combine"]);
    expect(engine.requests.slice(0, 2).map((request) => request.article.text.length)).toEqual([20_000, 10_000]);
    expect(platform.persistedStates()["1"]?.truncated).toBe(false);
  });

  it("plans a long transcript's parts with room for the line asking its notes to keep their times", async () => {
    const partsOf = async (article: { title: string; text: string; timestamped?: boolean }) => {
      const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, { ok: true, article }] });
      const engine = new FakeEngine(["ok"]);
      start(platform, engine);
      await summarizeAndWait(platform);
      return engine.requests.filter((request) => request.pass?.kind === "notes").map((request) => request.article.text.length);
    };
    const page = await partsOf({ title: "T", text: "x".repeat(30_000) });
    const transcript = await partsOf({ title: "T", text: "x".repeat(30_000), timestamped: true });
    expect(transcript[0]).toBe((page[0] ?? 0) - timestampPromptChars());
  });

  it("sends the whole article when the loaded model's context has room for it", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG_ARTICLE] });
    const engine = new FakeEngine(["ok"]);
    engine.contextTokens = 32_768;
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    expect(port.runEvents()).toContainEqual(expect.objectContaining({ type: "article", title: "T", truncated: false }));
    expect(engine.requests[0]?.article.text).toHaveLength(30_000);
  });

  it("keeps every pass inside a small loaded context", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG_ARTICLE] });
    const engine = new FakeEngine(["ok"]);
    engine.contextTokens = 4096;
    start(platform, engine);
    await summarizeAndWait(platform);
    expect(engine.requests.length).toBeGreaterThan(2);
    for (const request of engine.requests) {
      expect(request.maxOutputTokens).toBeLessThan(outputTokenCap(DEFAULT_SETTINGS.maxWords));
      expect(Math.ceil(request.article.text.length / 4) + request.maxOutputTokens!).toBeLessThan(4096);
    }
  });

  it("reserves no thinking headroom for an engine that does not reason", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG_ARTICLE] });
    const engine = new FakeEngine(["ok"]);
    engine.reasoning = false;
    engine.contextTokens = 6144;
    start(platform, engine);
    await summarizeAndWait(platform);
    const combine = engine.requests.at(-1)!;
    expect(combine.pass?.kind).toBe("combine");
    expect(combine.maxOutputTokens).toBe(DEFAULT_SETTINGS.maxWords * 4);
    for (const notes of engine.requests.slice(0, -1)) {
      expect(notes.maxOutputTokens).toBe(250 * 4);
      expect(notes.article.text.length).toBeLessThanOrEqual((6144 - 250 * 4 - 256) * 4);
    }
  });

  it("sends an article that fits the built-in model's window in one pass", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, { ok: true, article: { title: "T", text: "x".repeat(20_000) } }] });
    const engine = new FakeEngine(["ok"]);
    engine.reasoning = false;
    engine.contextTokens = 6144;
    start(platform, engine);
    await summarizeAndWait(platform);
    expect(engine.requests).toHaveLength(1);
    expect(engine.requests[0]?.pass).toBeUndefined();
    expect(engine.requests[0]?.maxOutputTokens).toBe(DEFAULT_SETTINGS.maxWords * 4);
  });

  it("requests the full output cap when the context has room", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["ok"]);
    engine.contextTokens = 32_768;
    start(platform, engine);
    await summarizeAndWait(platform);
    expect(engine.requests[0]?.maxOutputTokens).toBe(outputTokenCap(DEFAULT_SETTINGS.maxWords));
  });
});

describe("long pages in parts", () => {
  const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}. ${"word ".repeat(150).trim()}.`);
  const LONG = { ok: true, article: { title: "T", text: paragraphs.join("\n\n") } };

  it("posts each part's progress, then combining, and streams only the final pass", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG] });
    const engine = new FakeEngine(["ok"]);
    engine.contextTokens = 8192;
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    const parts = engine.requests.length - 1;
    expect(parts).toBeGreaterThan(1);
    const progress = port.runEvents().filter((event) => event.type === "phase" && event.phase === "summarizing" && event.progress);
    expect(progress).toEqual([
      ...Array.from({ length: parts }, (_, i) => ({ type: "phase", phase: "summarizing", progress: { kind: "part", part: i + 1, parts } })),
      { type: "phase", phase: "summarizing", progress: { kind: "combine", parts } },
    ]);
    expect(port.runEvents().filter((event) => event.type === "chunk")).toEqual([{ type: "chunk", text: "ok" }]);
    expect(platform.persistedStates()["1"]?.markdown).toBe("ok");
  });

  it("drops only the text past the most parts a run takes, and says so", async () => {
    const huge = { ok: true, article: { title: "T", text: Array.from({ length: 60 }, () => paragraphs[0]).join("\n\n") } };
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, huge] });
    const engine = new FakeEngine(["ok"]);
    engine.contextTokens = 4096;
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    expect(engine.requests).toHaveLength(MAX_PARTS + 1);
    expect(port.runEvents()).toContainEqual(expect.objectContaining({ type: "article", title: "T", truncated: true }));
  });

  it("shows a re-attaching watcher the part the run is on", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG] });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const engine = new FakeEngine(["notes"], undefined, { state: "ok", models: [] }, gate);
    engine.contextTokens = 8192;
    start(platform, engine);

    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    releases[0]?.();
    await waitFor(() => releases.length === 2);

    const later = platform.openPort();
    later.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 7 });
    await waitFor(() => later.snapshots().length === 1);
    const status = later.snapshots()[0]?.status;
    expect(status).toMatchObject({ kind: "running", phase: "summarizing", progress: { kind: "part", part: 2 } });
    port.send({ type: "cancel", tabId: 1 });
  });

  it("touches extension storage while a silent pass runs, and stops once the run ends", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG] });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const engine = new FakeEngine(["notes"], undefined, { state: "ok", models: [] }, gate);
    engine.contextTokens = 8192;
    start(platform, engine, 2);

    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    const before = platform.sessionWrites;
    // Waited for, not slept on: a loaded machine fires the 2 ms heartbeat late, never not at all.
    await waitFor(() => platform.sessionWrites > before + 2);

    port.send({ type: "cancel", tabId: 1 });
    releases[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const after = platform.sessionWrites;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(platform.sessionWrites).toBe(after);
  });

  it("cancel during a part stops the run with no further passes and no error", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, LONG] });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const engine = new FakeEngine(["notes"], undefined, { state: "ok", models: [] }, gate);
    engine.contextTokens = 8192;
    start(platform, engine);

    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    port.send({ type: "cancel", tabId: 1 });
    await waitFor(() => engine.signal?.aborted === true);
    releases[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(engine.requests).toHaveLength(1);
    expect(port.runEvents().some((event) => event.type === "error" || event.type === "done")).toBe(false);
    expect(platform.persistedStates()).toEqual({});
  });
});

describe("summarize runs", () => {
  it("streams phases, article, chunks, and done in order", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["Hello ", "world"]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    expect(port.snapshots()).toEqual([null]);
    expect(port.runEvents()).toEqual([
      { type: "phase", phase: "extracting", auto: false },
      { type: "phase", phase: "summarizing" },
      { type: "article", title: "T", truncated: false, url: PAGE_URL, meta: { sourceWords: 50, format: "Bullet points", model: "Ollama" } },
      { type: "chunk", text: "Hello " },
      { type: "chunk", text: "world" },
      { type: "done" },
    ]);
    expect(engine.requests[0]?.article.title).toBe("T");
  });

  it("asks for a built-in format with no instructions", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    platform.storage.set("settings", { ...DEFAULT_SETTINGS, format: "executive" });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    await summarizeAndWait(platform);
    expect(engine.requests).toHaveLength(1);
    expect(engine.requests[0]?.format).toBe("executive");
    expect(engine.requests[0]).not.toHaveProperty("instructions");
  });

  it("summarizes with the chosen preset's instructions as a custom format", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    const presets = [
      { id: "a", name: "Simple", instructions: "Explain it simply." },
      { id: "b", name: "Slack", instructions: "Exactly 3 bullets." },
    ];
    platform.storage.set("settings", { ...DEFAULT_SETTINGS, presets, format: "preset:b" });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    await summarizeAndWait(platform);
    expect(engine.requests[0]).toMatchObject({ format: "custom", instructions: "Exactly 3 bullets." });
  });

  it("carries a preset's instructions into the combining pass of a long page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, { ok: true, article: { title: "T", text: "x".repeat(30_000) } }] });
    platform.storage.set("settings", { ...DEFAULT_SETTINGS, presets: [{ id: "a", name: "Simple", instructions: "Explain it simply." }], format: "preset:a" });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    await summarizeAndWait(platform);
    const combine = engine.requests.at(-1);
    expect(combine?.pass?.kind).toBe("combine");
    expect(combine).toMatchObject({ format: "custom", instructions: "Explain it simply." });
  });

  it("asks for the chosen summary language, and sends none for the page's own", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    platform.storage.set("settings", { ...DEFAULT_SETTINGS, summaryLanguage: "es" });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    expect(engine.requests[0]).toMatchObject({ format: "bullets", language: "es" });

    await platform.dispatch({ type: "update-settings", changes: { summaryLanguage: "" } });
    const before = port.runEvents().length;
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().slice(before).some((event) => event.type === "done"));
    expect(engine.requests).toHaveLength(2);
    expect(engine.requests[1]).not.toHaveProperty("language");
  });

  it("carries the summary language into the combining pass of a long page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, { ok: true, article: { title: "T", text: "x".repeat(30_000) } }] });
    platform.storage.set("settings", { ...DEFAULT_SETTINGS, summaryLanguage: "ja" });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    await summarizeAndWait(platform);
    const combine = engine.requests.at(-1);
    expect(combine?.pass?.kind).toBe("combine");
    expect(combine?.language).toBe("ja");
  });

  it("falls back to bullet points once the chosen preset is deleted", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const preset = { id: "a", name: "Simple", instructions: "Explain it simply." };
    await platform.dispatch({ type: "update-settings", changes: { ...DEFAULT_SETTINGS, presets: [preset], format: "preset:a" } });
    const saved = (await platform.dispatch({ type: "update-settings", changes: { ...DEFAULT_SETTINGS, presets: [], format: "preset:a" } })) as { settings: Settings };
    expect(saved.settings.format).toBe("bullets");
    await summarizeAndWait(platform);
    expect(engine.requests[0]?.format).toBe("bullets");
    expect(engine.requests[0]).not.toHaveProperty("instructions");
  });

  it("serializes session writes so a slow write cannot land after a newer snapshot", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE], gateSessionWrites: true });
    start(platform, new FakeEngine(["S1"]));
    const port = await summarizeAndWait(platform);
    expect(port.runEvents().at(-1)).toEqual({ type: "done" });

    // The first write is still held open, so nothing may have landed and no
    // later snapshot may have been written around it.
    expect(platform.persistedStates()).toEqual({});
    expect(platform.maxInFlightSessionWrites).toBe(1);

    platform.releaseSessionWrites();
    await waitFor(() => platform.persistedStates()["1"]?.status.kind === "done");
    expect(platform.maxInFlightSessionWrites).toBe(1);
    expect(platform.persistedStates()["1"]?.markdown).toBe("S1");
  });

  it("stores the finished summary and mirrors it to session storage", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hello ", "world"]));
    await summarizeAndWait(platform);
    expect(platform.persistedStates()["1"]).toEqual({
      url: PAGE_URL,
      status: { kind: "done" },
      title: "T",
      truncated: false,
      markdown: "Hello world",
      auto: false,
      chat: [],
      sourceWords: 50,
      format: "Bullet points",
      model: "Ollama",
    });
  });

  it("answers a later watch of the same page with the stored summary", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hi"]));
    await summarizeAndWait(platform);

    const revisit = platform.openPort();
    revisit.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 5 });
    await waitFor(() => revisit.received.length > 0);
    expect(revisit.received[0]).toEqual({
      type: "tab-state",
      watchId: 5,
      tabId: 1,
      state: expect.objectContaining({ status: { kind: "done" }, markdown: "Hi" }),
    });
  });

  it("ignores the fragment when validating the stored URL", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hi"]));
    await summarizeAndWait(platform);

    const state = (await platform.dispatch({ type: "get-tab-state", tabId: 1, url: `${PAGE_URL}#section-2` })) as {
      state: TabSummaryState | null;
    };
    expect(state.state?.markdown).toBe("Hi");
  });

  it("drops the entry when the tab shows a different page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hi"]));
    await summarizeAndWait(platform);

    const revisit = platform.openPort();
    revisit.send({ type: "watch", tabId: 1, url: "https://example.com/elsewhere", watchId: 2 });
    await waitFor(() => revisit.received.length > 0);
    expect(revisit.snapshots()).toEqual([null]);
    expect(platform.persistedStates()).toEqual({});
  });

  it("drops the entry when the tab closes", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hi"]));
    await summarizeAndWait(platform);
    platform.removeTab(1);
    await waitFor(() => Object.keys(platform.persistedStates()).length === 0);
  });

  it("snapshots an in-flight run for a re-attaching watcher and keeps streaming to it", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    start(platform, new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate));

    const first = platform.openPort();
    first.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    first.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    releases[0]?.();
    await waitFor(() => first.runEvents().some((event) => event.type === "chunk"));
    first.disconnect();

    // The panel reopens mid-run: the snapshot carries what streamed so far.
    const second = platform.openPort();
    second.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    await waitFor(() => second.received.length > 0);
    expect(second.snapshots()[0]).toEqual(
      expect.objectContaining({ status: { kind: "running", phase: "summarizing" }, markdown: "one" }),
    );

    await waitFor(() => releases.length === 2);
    releases[1]?.();
    await waitForSettled(second);
    expect(second.runEvents()).toEqual([
      { type: "chunk", text: "two" },
      { type: "done" },
    ]);
  });

  it("orders the reset event after a snapshot taken during a re-run's setup", async () => {
    let releaseUrl!: (value: unknown) => void;
    const delayedUrl = new Promise((resolve) => (releaseUrl = resolve));
    const platform = new FakePlatform({
      tabResponses: [URL_RESPONSE, ARTICLE, delayedUrl, ARTICLE],
    });
    start(platform, new FakeEngine(["S1"]));
    const port = await summarizeAndWait(platform);

    // Re-run the same tab; while its URL lookup is pending, a panel attaches
    // and receives the old finished snapshot.
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => platform.tabMessages.length === 3);
    const reattached = platform.openPort();
    reattached.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    await waitFor(() => reattached.snapshots().length === 1);
    expect(reattached.snapshots()[0]).toEqual(expect.objectContaining({ status: { kind: "done" }, markdown: "S1" }));

    releaseUrl(URL_RESPONSE);
    await waitForSettled(reattached);
    // The reset ("extracting") reaches the watcher after its snapshot; were
    // it broadcast before the entry replacement, the watcher would append the
    // new chunks to the old summary.
    expect(reattached.runEvents()).toEqual([
      { type: "phase", phase: "extracting", auto: false },
      { type: "phase", phase: "summarizing" },
      expect.objectContaining({ type: "article", title: "T", truncated: false }),
      { type: "chunk", text: "S1" },
      { type: "done" },
    ]);
  });

  it("keeps a run going when the panel disconnects", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const engine = new FakeEngine(["one"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);

    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    port.disconnect();
    expect(engine.signal?.aborted).toBe(false);

    releases[0]?.();
    await waitFor(() => platform.persistedStates()["1"]?.status.kind === "done");
  });

  it("cancel aborts the run and forgets the unfinished entry", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const engine = new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);

    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    port.send({ type: "cancel", tabId: 1 });
    await waitFor(() => engine.signal?.aborted === true);
    expect(platform.persistedStates()).toEqual({});

    const before = port.runEvents().length;
    releases[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(port.runEvents()).toHaveLength(before);
  });

  it("starting a run supersedes the in-flight one and forgets its entry", async () => {
    const platform = new FakePlatform({
      tabResponses: [URL_RESPONSE, ARTICLE, { url: "https://example.com/other" }, ARTICLE],
    });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const engine = new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);

    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);

    port.send({ type: "start", tabId: 2, auto: true });
    await waitFor(() => engine.signals[0]?.aborted === true);
    // Let both the aborted and the superseding run proceed to their ends.
    const pump = setInterval(() => releases.splice(0).forEach((release) => release()), 1);
    try {
      await waitFor(() => platform.persistedStates()["2"]?.status.kind === "done");
    } finally {
      clearInterval(pump);
    }
    expect(platform.persistedStates()["1"]).toBeUndefined();
    expect(platform.persistedStates()["2"]?.auto).toBe(true);
  });

  it("streams a tab's events only to ports watching that tab", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hi"]));
    const other = platform.openPort();
    other.send({ type: "watch", tabId: 9, url: PAGE_URL, watchId: 1 });
    await waitFor(() => other.received.length > 0);

    await summarizeAndWait(platform);
    expect(other.runEvents()).toEqual([]);
  });

  it("injects the content script and retries when the tab has no listener", async () => {
    const platform = new FakePlatform({
      tabResponses: [new Error("Could not establish connection"), URL_RESPONSE, ARTICLE],
    });
    start(platform, new FakeEngine(["ok"]));
    const port = await summarizeAndWait(platform);
    expect(platform.injectedTabs).toEqual([1]);
    expect(port.runEvents().at(-1)).toEqual({ type: "done" });
  });

  it("reports page-unsupported, storing nothing, when the page stays unreadable", async () => {
    const platform = new FakePlatform({
      tabResponses: [new Error("no listener"), new Error("still no listener")],
    });
    start(platform, new FakeEngine(["never"]));
    const port = await summarizeAndWait(platform);
    expect(port.runEvents().at(-1)).toMatchObject({ type: "error", code: "page-unsupported" });
    expect(platform.persistedStates()).toEqual({});
  });

  it("stores no-content errors so auto mode does not retry the page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, { ok: false, error: "no-content" }] });
    start(platform, new FakeEngine(["never"]));
    const port = await summarizeAndWait(platform);
    expect(port.runEvents().at(-1)).toMatchObject({ type: "error", code: "no-content" });
    expect(platform.persistedStates()["1"]?.status).toMatchObject({ kind: "error", code: "no-content" });
  });

  it("reports empty-summary when the stream ends without any content", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine([]));
    const port = await summarizeAndWait(platform);
    expect(port.runEvents().at(-1)).toMatchObject({ type: "error", code: "empty-summary" });
    expect(port.runEvents().some((event) => event.type === "done")).toBe(false);
  });

  it("forwards EngineError codes to the panel and stores them", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine([], new EngineError("origin-forbidden", "403")));
    const port = await summarizeAndWait(platform);
    expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "origin-forbidden", message: "403" });
    expect(platform.persistedStates()["1"]?.status).toMatchObject({ kind: "error", code: "origin-forbidden" });
  });
});

describe("restart restore", () => {
  const doneState: TabSummaryState = {
    url: PAGE_URL,
    status: { kind: "done" },
    title: "T",
    truncated: false,
    markdown: "Kept",
    auto: false,
  };
  const runningState: TabSummaryState = {
    url: "https://example.com/other",
    status: { kind: "running", phase: "summarizing" },
    title: "",
    truncated: false,
    markdown: "half",
    auto: true,
  };

  it("restores finished entries and drops orphaned running ones", async () => {
    const platform = new FakePlatform({
      session: { "tab-state": { "1": doneState, "2": runningState } },
    });
    start(platform, new FakeEngine());

    const kept = (await platform.dispatch({ type: "get-tab-state", tabId: 1, url: PAGE_URL })) as {
      state: TabSummaryState | null;
    };
    expect(kept.state).toEqual(doneState);

    const orphaned = (await platform.dispatch({
      type: "get-tab-state",
      tabId: 2,
      url: "https://example.com/other",
    })) as { state: TabSummaryState | null };
    expect(orphaned.state).toBeNull();
  });
});

describe("questions about the page", () => {
  /** Summarizes the page, then asks; resolves once the answer settles. */
  async function askAndWait(port: FakePort, question: string, tabId = 1): Promise<void> {
    const before = port.runEvents().length;
    port.send({ type: "ask", tabId, question });
    await waitFor(() => port.runEvents().slice(before).some((event) => event.type === "answer-done" || event.type === "answer-error"));
  }

  function answerEvents(port: FakePort): SummarizeEvent[] {
    const events = port.runEvents();
    return events.slice(events.findIndex((event) => event.type === "ask"));
  }

  it("answers from the page: opens a turn, streams the answer, stores it beside the summary", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["Lit ", "in 1871."]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "  When was it lit?  ");

    expect(answerEvents(port)).toEqual([
      { type: "ask", question: "When was it lit?" },
      { type: "answer-start", excerpted: false },
      { type: "answer-chunk", text: "Lit " },
      { type: "answer-chunk", text: "in 1871." },
      { type: "answer-done" },
    ]);
    const request = engine.requests.at(-1);
    expect(request?.pass).toEqual({ kind: "answer", question: "When was it lit?", history: [], excerpted: false });
    expect(request?.article.text).toBe(ARTICLE.article.text);
    // The page was read again for the question, after its URL was checked. A question is the reader's own request: a video or PDF may be fetched for it.
    expect(platform.tabMessages.slice(2)).toEqual([{ type: "get-page-url" }, { type: "extract-article", reader: true }]);
    const stored = platform.persistedStates()["1"];
    expect(stored?.markdown).toBe("Lit in 1871.");
    expect(stored?.status).toEqual({ kind: "done" });
    expect(stored?.chat).toEqual([{ question: "When was it lit?", answer: "Lit in 1871.", status: "done", excerpted: false }]);
  });

  it("answers in the question's language whatever summary language is chosen", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    platform.storage.set("settings", { ...DEFAULT_SETTINGS, summaryLanguage: "fr" });
    const engine = new FakeEngine(["Answer."]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    expect(engine.requests[0]?.language).toBe("fr");
    await askAndWait(port, "When was it lit?");
    const request = engine.requests.at(-1);
    expect(request?.pass?.kind).toBe("answer");
    expect(request).not.toHaveProperty("language");
  });

  it("sends earlier answered turns as history, oldest first, and the summary only for an excerpted page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["Answer."]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "First?");
    await askAndWait(port, "Second?");
    const pass = engine.requests.at(-1)?.pass;
    expect(pass).toEqual({ kind: "answer", question: "Second?", history: [{ question: "First?", answer: "Answer." }], excerpted: false });
  });

  it("leaves failed turns out of the history", async () => {
    const platform = new FakePlatform({
      tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, { ok: false, error: "no-content" }, URL_RESPONSE, ARTICLE],
    });
    const engine = new FakeEngine(["Answer."]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "Failed?");
    await askAndWait(port, "Second?");
    expect(engine.requests.at(-1)?.pass).toMatchObject({ question: "Second?", history: [] });
    expect(platform.persistedStates()["1"]?.chat?.map((turn) => turn.status)).toEqual(["error", "done"]);
  });

  it("writes nothing from a stopped answer, even when the engine keeps streaming", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["Summary"]);
    // An engine that ignores the abort signal and streams on.
    engine.summarize = async function* (request: SummaryRequest) {
      engine.requests.push(request);
      if (!gated) {
        yield "Summary";
        return;
      }
      for (const chunk of ["one", "two", "three"]) {
        await new Promise<void>((resolve) => releases.push(resolve));
        yield chunk;
      }
    };
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    gated = true;
    port.send({ type: "ask", tabId: 1, question: "When?" });
    await waitFor(() => releases.length === 1);
    releases.splice(0).forEach((release) => release());
    await waitFor(() => releases.length === 1);
    port.send({ type: "cancel", tabId: 1 });
    await waitFor(() => port.runEvents().at(-1)?.type === "answer-stopped");
    const pump = setInterval(() => releases.splice(0).forEach((release) => release()), 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    clearInterval(pump);
    expect(port.runEvents().at(-1)).toEqual({ type: "answer-stopped" });
    expect(port.runEvents().filter((event) => event.type === "answer-chunk")).toEqual([{ type: "answer-chunk", text: "one" }]);
    expect(platform.persistedStates()["1"]?.chat).toEqual([]);
  });

  it("answers a long page from the summary and the passages that match the question", async () => {
    const filler = Array.from({ length: 80 }, (_, i) => `Routine paragraph ${i} ${"word ".repeat(60).trim()}.`);
    const text = [...filler.slice(0, 40), "The fish pass would cost 400,000 pounds.", ...filler.slice(40)].join("\n\n");
    const long = { ok: true, article: { title: "T", text } };
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, long, URL_RESPONSE, long] });
    const engine = new FakeEngine(["About 400,000 pounds."]);
    engine.contextTokens = 8192;
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "What would the fish pass cost?");
    const request = engine.requests.at(-1);
    expect(request?.pass).toMatchObject({ kind: "answer", excerpted: true, summary: "About 400,000 pounds." });
    expect(request?.article.text).toContain("The fish pass would cost 400,000 pounds.");
    expect(request?.article.text.length).toBeLessThan(text.length);
    expect(answerEvents(port)).toContainEqual({ type: "answer-start", excerpted: true });
    expect(platform.persistedStates()["1"]?.chat?.[0]?.excerpted).toBe(true);
  });

  it("ignores a question without a finished summary, an empty one, or one past the limit", async () => {
    // Enough page answers that only the missing summary can stop the questions.
    const platform = new FakePlatform({
      tabResponses: [URL_RESPONSE, { ok: false, error: "no-content" }, URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE],
    });
    const engine = new FakeEngine(["never"]);
    start(platform, engine);
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    // No entry at all.
    port.send({ type: "ask", tabId: 1, question: "When?" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // A failed summary.
    port.send({ type: "start", tabId: 1, auto: false });
    await waitForSettled(port);
    port.send({ type: "ask", tabId: 1, question: "When?" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(port.runEvents().some((event) => event.type === "ask")).toBe(false);

    const done = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const doneEngine = new FakeEngine(["ok"]);
    start(done, doneEngine);
    const donePort = await summarizeAndWait(done);
    donePort.send({ type: "ask", tabId: 1, question: "   " });
    donePort.send({ type: "ask", tabId: 1, question: "x".repeat(1_001) });
    donePort.send({ type: "ask", tabId: 1, question: 42 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(donePort.runEvents().some((event) => event.type === "ask")).toBe(false);
    expect(doneEngine.requests).toHaveLength(1);
    expect(engine.requests).toHaveLength(0);
  });

  it("ignores a question about a page the tab no longer shows, and drops the stale entry", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, { url: "https://example.com/elsewhere" }] });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    port.send({ type: "ask", tabId: 1, question: "When?" });
    await waitFor(() => Object.keys(platform.persistedStates()).length === 0);
    expect(port.runEvents().some((event) => event.type === "ask")).toBe(false);
    expect(engine.requests).toHaveLength(1);
  });

  it("turns an unreadable page into a failed turn, keeping the summary", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, new Error("gone"), new Error("still gone")] });
    start(platform, new FakeEngine(["Summary"]));
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    expect(answerEvents(port)).toEqual([
      { type: "ask", question: "When?" },
      { type: "answer-error", code: "page-unsupported", message: "This page cannot be read." },
    ]);
    const stored = platform.persistedStates()["1"];
    expect(stored?.markdown).toBe("Summary");
    expect(stored?.chat).toEqual([
      { question: "When?", answer: "", status: "error", excerpted: false, error: { code: "page-unsupported", message: "This page cannot be read." } },
    ]);
  });

  it("turns a page with no text into a failed turn", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, { ok: false, error: "no-content" }] });
    start(platform, new FakeEngine(["Summary"]));
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    expect(answerEvents(port).at(-1)).toMatchObject({ type: "answer-error", code: "no-content" });
  });

  it("turns an answer of only whitespace into a failed turn", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    /** Summarizes, then answers with nothing but whitespace. */
    class BlankAnswers extends FakeEngine {
      override async *summarize(request: SummaryRequest, signal?: AbortSignal): AsyncIterable<string> {
        if (request.pass?.kind === "answer") {
          this.requests.push(request);
          yield* ["\n", "  \n"];
          return;
        }
        yield* super.summarize(request, signal);
      }
    }
    start(platform, new BlankAnswers(["Summary."]));
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    expect(answerEvents(port).at(-1)?.type).toBe("answer-error");
    expect(platform.persistedStates()["1"]?.chat?.[0]?.status).toBe("error");
  });

  it("turns an empty answer and an engine error into failed turns", async () => {
    // The summary streams; the answer comes back empty.
    let calls = 0;
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["Summary"]);
    const summarize = engine.summarize.bind(engine);
    engine.summarize = (request, signal) => (calls++ === 0 ? summarize(request, signal) : (async function* () {})());
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    expect(answerEvents(port).at(-1)).toEqual({ type: "answer-error", code: "empty-summary", message: "The model finished without writing an answer." });
    expect(platform.persistedStates()["1"]?.chat?.[0]?.status).toBe("error");

    const failing = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const failingEngine = new FakeEngine(["Summary"]);
    const summarizeOnce = failingEngine.summarize.bind(failingEngine);
    let failingCalls = 0;
    failingEngine.summarize = (request, signal) => {
      if (failingCalls++ === 0) {
        return summarizeOnce(request, signal);
      }
      throw new EngineError("model-missing", "no such model");
    };
    start(failing, failingEngine);
    const failingPort = await summarizeAndWait(failing);
    await askAndWait(failingPort, "When?");
    expect(answerEvents(failingPort).at(-1)).toEqual({ type: "answer-error", code: "model-missing", message: "no such model" });
  });

  describe("stopping an answer", () => {
    /** A summarized tab whose next answer waits on the gate between chunks. */
    async function answering(extraResponses: unknown[] = []): Promise<{ platform: FakePlatform; engine: FakeEngine; port: FakePort; releases: (() => void)[] }> {
      const releases: (() => void)[] = [];
      let gated = false;
      const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
      const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, ...extraResponses] });
      const engine = new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate);
      start(platform, engine);
      const port = await summarizeAndWait(platform);
      await askAndWait(port, "Earlier?");
      gated = true;
      port.send({ type: "ask", tabId: 1, question: "Now?" });
      await waitFor(() => releases.length === 1);
      releases.splice(0).forEach((release) => release());
      await waitFor(() => releases.length === 1 && port.runEvents().some((event) => event.type === "answer-chunk" && event.text === "one" && port.runEvents().filter((e) => e.type === "ask").length === 2));
      return { platform, engine, port, releases };
    }

    const earlier: ChatTurn = { question: "Earlier?", answer: "onetwo", status: "done", excerpted: false };

    it("cancel removes the unfinished turn, keeps the summary and earlier turns, and tells watchers", async () => {
      const { platform, engine, port, releases } = await answering();
      expect(platform.persistedStates()["1"]?.chat?.at(-1)?.status).toBe("answering");
      port.send({ type: "cancel", tabId: 1 });
      await waitFor(() => engine.signal?.aborted === true);
      expect(port.runEvents().at(-1)).toEqual({ type: "answer-stopped" });
      const before = port.runEvents().length;
      releases.splice(0).forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 5));
      // The aborted run writes and posts nothing more.
      expect(port.runEvents()).toHaveLength(before);
      const stored = platform.persistedStates()["1"];
      expect(stored?.chat).toEqual([earlier]);
      expect(stored?.markdown).toBe("onetwo");
      expect(stored?.status).toEqual({ kind: "done" });
    });

    it("clear-chat stops the answer and empties the thread, keeping the summary", async () => {
      const { platform, engine, port, releases } = await answering();
      port.send({ type: "clear-chat", tabId: 1 });
      await waitFor(() => port.runEvents().at(-1)?.type === "chat-cleared");
      expect(engine.signal?.aborted).toBe(true);
      releases.splice(0).forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(platform.persistedStates()["1"]?.chat).toEqual([]);
      expect(platform.persistedStates()["1"]?.markdown).toBe("onetwo");
    });

    it("a new question supersedes the unfinished one", async () => {
      const { platform, port, releases } = await answering([URL_RESPONSE, ARTICLE]);
      port.send({ type: "ask", tabId: 1, question: "Instead?" });
      const pump = setInterval(() => releases.splice(0).forEach((release) => release()), 1);
      try {
        await waitFor(() => platform.persistedStates()["1"]?.chat?.at(-1)?.status === "done" && platform.persistedStates()["1"]?.chat?.length === 2);
      } finally {
        clearInterval(pump);
      }
      expect(platform.persistedStates()["1"]?.chat?.map((turn) => turn.question)).toEqual(["Earlier?", "Instead?"]);
    });

    it("a summary run supersedes the answer and carries the answered turns over on the same page", async () => {
      const { platform, port, releases } = await answering([URL_RESPONSE, ARTICLE]);
      port.send({ type: "start", tabId: 1, auto: false });
      const pump = setInterval(() => releases.splice(0).forEach((release) => release()), 1);
      try {
        await waitFor(() => port.runEvents().filter((event) => event.type === "done").length === 2);
      } finally {
        clearInterval(pump);
      }
      const stored = platform.persistedStates()["1"];
      expect(stored?.status).toEqual({ kind: "done" });
      expect(stored?.chat).toEqual([earlier]);
    });
  });

  it("an answer supersedes a summary running on another tab", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["one"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    gated = true;
    port.send({ type: "start", tabId: 2, auto: true });
    await waitFor(() => releases.length === 1);
    gated = false;
    await askAndWait(port, "When?");
    expect(engine.signals[1]?.aborted).toBe(true);
    expect(platform.persistedStates()["2"]).toBeUndefined();
    expect(platform.persistedStates()["1"]?.chat?.[0]?.status).toBe("done");
  });

  it("puts the finished summary and its thread back when a re-summarize of the same page is stopped", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    const before = platform.persistedStates()["1"];
    expect(before?.chat?.[0]?.status).toBe("done");

    gated = true;
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    expect(platform.persistedStates()["1"]?.status.kind).toBe("running");
    const sent = port.received.length;
    port.send({ type: "cancel", tabId: 1 });
    await waitFor(() => platform.persistedStates()["1"]?.status.kind === "done");
    releases.splice(0).forEach((release) => release());
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(platform.persistedStates()["1"]).toEqual(before);
    // The panel watching the tab gets the restored entry as a snapshot for its current watch.
    expect(port.received.slice(sent)).toContainEqual({ type: "tab-state", watchId: 1, tabId: 1, state: before });
  });

  it("persists the entry a re-summarize replaced, and a restart mid-run puts it back", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate));
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    const before = platform.persistedStates()["1"];
    gated = true;
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    await waitFor(() => (platform.session.get("tab-state-replaced") as Record<string, TabSummaryState> | undefined)?.["1"] !== undefined);
    expect(platform.persistedStates()["1"]?.status.kind).toBe("running");

    // The worker restarts mid-run: a new background over the same session storage.
    const restarted = new FakePlatform({ session: Object.fromEntries(platform.session) });
    start(restarted, new FakeEngine());
    const restored = (await restarted.dispatch({ type: "get-tab-state", tabId: 1, url: PAGE_URL })) as { state: TabSummaryState | null };
    expect(restored.state).toEqual(before);
    releases.splice(0).forEach((release) => release());
  });

  it("forgets the replaced entry once the re-summarize finishes", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["ok"]));
    const port = await summarizeAndWait(platform);
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().filter((event) => event.type === "done").length === 2);
    await waitFor(() => JSON.stringify(platform.session.get("tab-state-replaced")) === "{}");
  });

  it("gives a panel its summary back when a re-summarize is stopped before it replaced the entry", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["ok"]));
    const port = await summarizeAndWait(platform);
    const before = platform.persistedStates()["1"];
    const sent = port.received.length;
    // Cancelled while the run still loads its settings, before it replaced the entry.
    port.send({ type: "start", tabId: 1, auto: false });
    port.send({ type: "cancel", tabId: 1 });
    await waitFor(() => port.received.length > sent);
    expect(port.received.slice(sent)).toContainEqual({ type: "tab-state", watchId: 1, tabId: 1, state: before });
    expect(platform.persistedStates()["1"]).toEqual(before);
  });

  it("tells the panel to drop the thread when a summary run starts on another page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, { url: "https://example.com/next" }, ARTICLE] });
    start(platform, new FakeEngine(["ok"]));
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    const sent = port.runEvents().length;
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().filter((event) => event.type === "done").length === 2);
    expect(port.runEvents().slice(sent, sent + 2)).toEqual([{ type: "chat-cleared" }, { type: "phase", phase: "extracting", auto: false }]);
  });

  it("tells the panel when a question finds the tab on another page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, { url: "https://example.com/next" }] });
    start(platform, new FakeEngine(["ok"]));
    const port = await summarizeAndWait(platform);
    const sent = port.received.length;
    port.send({ type: "ask", tabId: 1, question: "When?" });
    await waitFor(() => platform.persistedStates()["1"] === undefined);
    await waitFor(() => port.received.length > sent);
    expect(port.received.slice(sent)).toEqual([{ type: "tab-state", watchId: 1, tabId: 1, state: null }]);
  });

  it("forgets a stopped first summary, with nothing to put back", async () => {
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["one"], undefined, { state: "ok", models: [] }, gate));
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    port.send({ type: "cancel", tabId: 1 });
    await waitFor(() => platform.persistedStates()["1"] === undefined);
    expect(port.received.filter((message) => message.type === "tab-state")).toHaveLength(1);
  });

  it("drops the thread when the same tab is summarized on another page", async () => {
    const platform = new FakePlatform({
      tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE, { url: "https://example.com/next" }, ARTICLE],
    });
    start(platform, new FakeEngine(["ok"]));
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    expect(platform.persistedStates()["1"]?.chat).toHaveLength(1);
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().filter((event) => event.type === "done").length === 2);
    expect(platform.persistedStates()["1"]?.url).toBe("https://example.com/next");
    expect(platform.persistedStates()["1"]?.chat).toEqual([]);
  });

  it("drops the thread with the entry when the tab navigates", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["ok"]));
    const port = await summarizeAndWait(platform);
    await askAndWait(port, "When?");
    const revisit = platform.openPort();
    revisit.send({ type: "watch", tabId: 1, url: "https://example.com/elsewhere", watchId: 2 });
    await waitFor(() => revisit.snapshots().length === 1);
    expect(revisit.snapshots()).toEqual([null]);
    expect(platform.persistedStates()).toEqual({});
  });

  it("restores answered and failed turns after a restart and drops one still being answered", async () => {
    const done: ChatTurn = { question: "Q1?", answer: "A1.", status: "done", excerpted: false };
    const failed: ChatTurn = { question: "Q2?", answer: "", status: "error", excerpted: false, error: { code: "engine-error", message: "x" } };
    const open: ChatTurn = { question: "Q3?", answer: "half", status: "answering", excerpted: true };
    const stored: TabSummaryState = { url: PAGE_URL, status: { kind: "done" }, title: "T", truncated: false, markdown: "S", auto: false, chat: [done, failed, open] };
    const legacy: TabSummaryState = { url: PAGE_URL, status: { kind: "done" }, title: "T", truncated: false, markdown: "Old", auto: false };
    const platform = new FakePlatform({ session: { "tab-state": { "1": stored, "2": legacy } } });
    start(platform, new FakeEngine());
    const restored = (await platform.dispatch({ type: "get-tab-state", tabId: 1, url: PAGE_URL })) as { state: TabSummaryState | null };
    expect(restored.state?.chat).toEqual([done, failed]);
    const older = (await platform.dispatch({ type: "get-tab-state", tabId: 2, url: PAGE_URL })) as { state: TabSummaryState | null };
    expect(older.state).toEqual(legacy);
  });

  it("keeps the heartbeat going while an answer runs, and stops it after", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    const engine = new FakeEngine(["one"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine, 2);
    const port = await summarizeAndWait(platform);
    gated = true;
    port.send({ type: "ask", tabId: 1, question: "When?" });
    await waitFor(() => releases.length === 1);
    const before = platform.sessionWrites;
    // Waited for, not slept on: a loaded machine fires the 2 ms heartbeat late, never not at all.
    await waitFor(() => platform.sessionWrites > before + 2);
    releases.splice(0).forEach((release) => release());
    await waitFor(() => port.runEvents().some((event) => event.type === "answer-done"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const after = platform.sessionWrites;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(platform.sessionWrites).toBe(after);
  });
});

describe("selection summaries and the right-click menu", () => {
  const SELECTED = "  The weir at Carrick blocks migrating salmon.\n\n  Removing it would cost   1.2 million pounds and reopen 40 km of river.  ";
  const PAGE_INFO = { title: "River survey", lang: "en" };

  /** A tab showing PAGE_URL whose content script answers by message type. */
  function tab(
    overrides: { selection?: (frameId: number | undefined) => unknown; article?: unknown; url?: () => unknown } = {},
  ): NonNullable<FakePlatformOptions["respond"]> {
    return (message, frameId) => {
      switch (message.type) {
        case "get-page-url":
          return overrides.url ? overrides.url() : URL_RESPONSE;
        case "extract-article":
          return overrides.article ?? ARTICLE;
        case "get-selection":
          return overrides.selection ? overrides.selection(frameId) : { text: SELECTED, ...PAGE_INFO };
        case "get-selection-length":
          return { chars: 97 };
        default:
          return new Error(`unexpected ${message.type}`);
      }
    };
  }

  function watch(platform: FakePlatform, tabId = 1): FakePort {
    const port = platform.openPort();
    port.send({ type: "watch", tabId, url: PAGE_URL, watchId: 1 });
    return port;
  }

  it("creates the two menu items when the background starts", () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    expect(platform.menus).toEqual([
      [
        { id: "summarize-selection", title: "Summarize selection with Offline TL;DR", contexts: ["selection"] },
        // On selected text too: a right-click on macOS selects the word under the cursor.
        { id: "summarize-page", title: "Summarize page with Offline TL;DR", contexts: ["page", "selection"] },
      ],
    ]);
  });

  it("opens the panel in the click itself, before the page is asked anything, then summarizes the page", async () => {
    const platform = new FakePlatform({ respond: tab() });
    const engine = new FakeEngine(["Page summary."]);
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-page" });
    // Synchronously, while the click's user gesture lasts.
    expect(platform.openedPanels).toEqual([{ tabId: 1, windowId: 7 }]);
    expect(platform.tabMessages).toEqual([]);
    await waitForSettled(port);
    expect(platform.tabMessages).toEqual([{ type: "get-page-url" }, { type: "extract-article", reader: true }]);
    expect(engine.requests[0]).not.toHaveProperty("source");
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, markdown: "Page summary.", auto: false });
    expect(platform.persistedStates()["1"]).not.toHaveProperty("source");
  });

  it("summarizes the selection from the frame clicked in, as a passage under the page's title", async () => {
    const platform = new FakePlatform({ respond: tab() });
    const engine = new FakeEngine(["Selection ", "summary."]);
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection", selectionText: "menu copy" });
    expect(platform.openedPanels).toEqual([{ tabId: 1, windowId: 7 }]);
    await waitForSettled(port);

    expect(platform.tabMessages).toEqual([{ type: "get-page-url" }, { type: "get-selection" }]);
    expect(engine.requests).toHaveLength(1);
    expect(engine.requests[0]).toMatchObject({
      source: "selection",
      article: {
        title: "River survey",
        lang: "en",
        text: "The weir at Carrick blocks migrating salmon.\n\nRemoving it would cost 1.2 million pounds and reopen 40 km of river.",
      },
    });
    expect(port.runEvents()[0]).toEqual({ type: "phase", phase: "extracting", auto: false, source: "selection" });
    expect(port.runEvents()).toContainEqual(expect.objectContaining({ type: "article", title: "River survey", truncated: false }));
    expect(platform.persistedStates()["1"]).toMatchObject({ source: "selection", title: "River survey", markdown: "Selection summary.", status: { kind: "done" } });
  });

  it("uses the menu's text for a selection in a frame without the content script, under the top page's title", async () => {
    const platform = new FakePlatform({
      respond: tab({ selection: (frameId) => (frameId === 3 ? new Error("no receiver") : { text: "", ...PAGE_INFO }) }),
    });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = watch(platform);
    const framed = "A passage in an embedded frame, long enough to be worth a summary of its own, about eighty characters.";
    platform.clickMenu({ menuItemId: "summarize-selection", frameId: 3, selectionText: framed });
    await waitForSettled(port);
    expect(platform.tabMessageFrames.slice(1)).toEqual([3, undefined]);
    // The frame is asked once and never injected into; the top frame gives the page's title.
    expect(platform.injectedTabs).toEqual([]);
    expect(engine.requests[0]?.article).toEqual({ title: "River survey", lang: "en", text: framed });
  });

  it("falls back to the menu's text when the content script finds no selection", async () => {
    const platform = new FakePlatform({ respond: tab({ selection: () => ({ text: "", title: "River survey" }) }) });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection", selectionText: SELECTED });
    await waitForSettled(port);
    expect(engine.requests[0]?.article.text).toBe(
      "The weir at Carrick blocks migrating salmon.\n\nRemoving it would cost 1.2 million pounds and reopen 40 km of river.",
    );
    expect(engine.requests[0]?.article).not.toHaveProperty("lang");
  });

  it("never stands the menu's text in for a selection the page refused to read (a password field)", async () => {
    const platform = new FakePlatform({ respond: tab({ selection: () => ({ text: "", ...PAGE_INFO, blocked: true }) }) });
    const engine = new FakeEngine(["never"]);
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection", selectionText: SELECTED });
    await waitForSettled(port);
    expect(engine.requests).toEqual([]);
    expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "selection-too-short", message: "Select a longer passage to summarize." });
  });

  it("keeps the tab's summary and its thread when a selection is too short to summarize", async () => {
    const turn: ChatTurn = { question: "Q?", answer: "A.", status: "done", excerpted: false };
    const stored: TabSummaryState = { url: PAGE_URL, status: { kind: "done" }, title: "T", truncated: false, markdown: "Page summary.", auto: false, chat: [turn] };
    const platform = new FakePlatform({
      respond: tab({ selection: () => ({ text: "word", ...PAGE_INFO }) }),
      session: { "tab-state": { "1": stored } },
    });
    const engine = new FakeEngine(["never"]);
    start(platform, engine);
    const port = watch(platform);
    await waitFor(() => port.snapshots().length === 1);
    platform.clickMenu({ menuItemId: "summarize-selection", selectionText: "word" });
    await waitForSettled(port);
    expect(engine.requests).toEqual([]);
    expect(platform.persistedStates()["1"]).toEqual(stored);
    // The panel, which cleared its view for the run, gets the summary back before the reason.
    expect(port.snapshots().at(-1)).toEqual(stored);
    expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "selection-too-short", message: "Select a longer passage to summarize." });
  });

  it("drops another page's entry when a selection on this one is too short", async () => {
    const elsewhere: TabSummaryState = { url: "https://example.com/elsewhere", status: { kind: "done" }, title: "T", truncated: false, markdown: "Other page.", auto: false, chat: [] };
    const platform = new FakePlatform({
      respond: tab({ selection: () => ({ text: "word", ...PAGE_INFO }) }),
      session: { "tab-state": { "1": elsewhere } },
    });
    const engine = new FakeEngine(["never"]);
    start(platform, engine);
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: "https://example.com/elsewhere", watchId: 1 });
    await waitFor(() => port.snapshots().length === 1);
    platform.clickMenu({ menuItemId: "summarize-selection", selectionText: "word" });
    await waitForSettled(port);
    expect(platform.persistedStates()["1"]).toBeUndefined();
    expect(port.snapshots().at(-1)).toBeNull();
    expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "selection-too-short", message: "Select a longer passage to summarize." });
  });

  it("leaves a running page summary running when a selection from the menu is too short", async () => {
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const platform = new FakePlatform({ respond: tab({ selection: () => ({ text: "word", ...PAGE_INFO }) }) });
    const engine = new FakeEngine(["Page ", "summary."], undefined, undefined, gate);
    start(platform, engine);
    const port = watch(platform);
    await waitFor(() => port.snapshots().length === 1);
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    platform.clickMenu({ menuItemId: "summarize-selection", selectionText: "word" });
    await waitFor(() => port.runEvents().some((event) => event.type === "error"));
    expect(engine.signal?.aborted).toBe(false);
    while (!port.runEvents().some((event) => event.type === "done")) {
      releases.splice(0).forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, markdown: "Page summary." });
    // No notice is left to replay under the finished summary.
    const later = watch(platform);
    await waitFor(() => later.snapshots().length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(later.runEvents()).toEqual([]);
  });

  it("tells a panel that starts watching later why, and keeps auto mode off the page until the reader runs", async () => {
    const platform = new FakePlatform({ respond: tab({ selection: () => ({ text: "word", ...PAGE_INFO }) }) });
    const engine = new FakeEngine(["Auto summary."]);
    start(platform, engine);
    // The menu click opens the panel, which is not watching yet.
    platform.clickMenu({ menuItemId: "summarize-selection", selectionText: "word" });
    await waitFor(() => platform.tabMessages.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const port = watch(platform);
    await waitFor(() => port.runEvents().length === 1);
    expect(port.snapshots()).toEqual([null]);
    expect(port.runEvents()).toEqual([{ type: "error", code: "selection-too-short", message: "Select a longer passage to summarize." }]);
    // Told once: a later visit shows the tab as it is.
    const revisit = watch(platform);
    await waitFor(() => revisit.snapshots().length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(revisit.runEvents()).toEqual([]);
    revisit.disconnect();
    // The panel's auto mode, finding nothing stored, asks for the page: not now.
    port.send({ type: "start", tabId: 1, auto: true });
    await waitFor(() => port.runEvents().length === 2);
    expect(engine.requests).toEqual([]);
    // A later visit's auto run is held off as quietly: no old reason again.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 6_000);
    try {
      const snapshots = port.snapshots().length;
      port.send({ type: "start", tabId: 1, auto: true });
      await waitFor(() => port.snapshots().length === snapshots + 1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(port.runEvents()).toHaveLength(2);
      expect(engine.requests).toEqual([]);
    } finally {
      clock.mockRestore();
    }
    // The reader's own Summarize runs, and clears the notice.
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().some((event) => event.type === "done"));
    expect(engine.requests).toHaveLength(1);
    const later = watch(platform);
    await waitFor(() => later.snapshots().length === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(later.runEvents()).toEqual([]);
  });

  it("asks for a longer passage when the selection is short or gone, and asks the model nothing", async () => {
    for (const text of ["Too short to summarize.", ""]) {
      const platform = new FakePlatform({ respond: tab({ selection: () => ({ text, ...PAGE_INFO }) }) });
      const engine = new FakeEngine(["never"]);
      start(platform, engine);
      const port = watch(platform);
      platform.clickMenu({ menuItemId: "summarize-selection" });
      await waitForSettled(port);
      expect(engine.requests).toEqual([]);
      expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "selection-too-short", message: "Select a longer passage to summarize." });
      // Nothing was summarized, so the tab holds nothing new.
      expect(platform.persistedStates()["1"]).toBeUndefined();
    }
  });

  it("summarizes the selection when the panel's button asks, reading the top frame", async () => {
    const platform = new FakePlatform({ respond: tab() });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = watch(platform);
    port.send({ type: "start", tabId: 1, auto: false, source: "selection" });
    await waitForSettled(port);
    expect(platform.openedPanels).toEqual([]);
    expect(platform.tabMessages[1]).toEqual({ type: "get-selection" });
    expect(platform.tabMessageFrames[1]).toBeUndefined();
    expect(engine.requests[0]?.source).toBe("selection");
  });

  it("never summarizes a selection in an auto run", async () => {
    const platform = new FakePlatform({ respond: tab() });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = watch(platform);
    port.send({ type: "start", tabId: 1, auto: true, source: "selection" });
    await waitForSettled(port);
    expect(platform.tabMessages).toEqual([{ type: "get-page-url" }, { type: "extract-article", reader: false }]);
    expect(engine.requests[0]).not.toHaveProperty("source");
  });

  it("lets no auto run replace a selection run the menu started, while it runs", async () => {
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const platform = new FakePlatform({ respond: tab() });
    const engine = new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection" });
    // The panel the click opened decides to auto-summarize before the selection run has an entry.
    port.send({ type: "start", tabId: 1, auto: true });
    await waitFor(() => releases.length === 1);
    expect(port.snapshots().length).toBe(2);
    while (!port.runEvents().some((event) => event.type === "done")) {
      releases.splice(0).forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(engine.requests).toHaveLength(1);
    expect(engine.requests[0]?.source).toBe("selection");
    expect(platform.tabMessages.filter((message) => (message as { type: string }).type === "extract-article")).toEqual([]);
    expect(platform.persistedStates()["1"]).toMatchObject({ source: "selection", markdown: "onetwo", status: { kind: "done" } });
  });

  it("lets no auto run replace a finished selection summary of the same page", async () => {
    const platform = new FakePlatform({ respond: tab() });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection" });
    await waitForSettled(port);
    const before = platform.persistedStates()["1"];
    const sent = port.received.length;
    port.send({ type: "start", tabId: 1, auto: true });
    await waitFor(() => port.received.length > sent);
    expect(port.received.slice(sent)).toEqual([{ type: "tab-state", watchId: 1, tabId: 1, state: before }]);
    expect(engine.requests).toHaveLength(1);
    expect(platform.persistedStates()["1"]).toEqual(before);
  });

  it("summarizes the whole page on Summarize after a selection summary, keeping the thread", async () => {
    const platform = new FakePlatform({ respond: tab() });
    const engine = new FakeEngine(["ok"]);
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection" });
    await waitForSettled(port);
    port.send({ type: "ask", tabId: 1, question: "When?" });
    await waitFor(() => port.runEvents().some((event) => event.type === "answer-done"));
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().filter((event) => event.type === "done").length === 2);
    expect(engine.requests.at(-1)).not.toHaveProperty("source");
    const stored = platform.persistedStates()["1"];
    expect(stored).not.toHaveProperty("source");
    expect(stored?.chat?.map((turn) => turn.question)).toEqual(["When?"]);
  });

  it("puts the selection summary back when a page re-summarize of it is stopped, and the page summary back when a selection one is", async () => {
    for (const [first, second] of [
      ["selection", "page"],
      ["page", "selection"],
    ] as const) {
      const releases: (() => void)[] = [];
      let gated = false;
      const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
      const platform = new FakePlatform({ respond: tab() });
      const engine = new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate);
      start(platform, engine);
      const port = watch(platform);
      port.send(first === "selection" ? { type: "start", tabId: 1, auto: false, source: "selection" } : { type: "start", tabId: 1, auto: false });
      await waitForSettled(port);
      const before = platform.persistedStates()["1"];
      expect(before?.source).toBe(first === "selection" ? "selection" : undefined);

      gated = true;
      port.send(second === "selection" ? { type: "start", tabId: 1, auto: false, source: "selection" } : { type: "start", tabId: 1, auto: false });
      await waitFor(() => releases.length === 1);
      expect(platform.persistedStates()["1"]?.status.kind).toBe("running");
      port.send({ type: "cancel", tabId: 1 });
      await waitFor(() => platform.persistedStates()["1"]?.status.kind === "done");
      releases.splice(0).forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(platform.persistedStates()["1"]).toEqual(before);
    }
  });

  it("answers a question under a selection summary from the whole page, without calling the selection's summary the page's", async () => {
    const filler = Array.from({ length: 80 }, (_, i) => `Routine paragraph ${i} ${"word ".repeat(60).trim()}.`);
    const text = [...filler.slice(0, 40), "The fish pass would cost 400,000 pounds.", ...filler.slice(40)].join("\n\n");
    const platform = new FakePlatform({ respond: tab({ article: { ok: true, article: { title: "T", text } } }) });
    const engine = new FakeEngine(["About 400,000 pounds."]);
    engine.contextTokens = 8192;
    start(platform, engine);
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection" });
    await waitForSettled(port);
    port.send({ type: "ask", tabId: 1, question: "What would the fish pass cost?" });
    await waitFor(() => port.runEvents().some((event) => event.type === "answer-done"));
    const request = engine.requests.at(-1);
    expect(request?.pass).toMatchObject({ kind: "answer", excerpted: true });
    expect(request?.pass).not.toHaveProperty("summary");
    expect(request?.article.text).toContain("The fish pass would cost 400,000 pounds.");
    expect(request).not.toHaveProperty("source");
  });

  it("restores a selection summary after a restart, marked as one", async () => {
    const platform = new FakePlatform({ respond: tab() });
    start(platform, new FakeEngine(["ok"]));
    const port = watch(platform);
    platform.clickMenu({ menuItemId: "summarize-selection" });
    await waitForSettled(port);
    const restarted = new FakePlatform({ respond: tab(), session: Object.fromEntries(platform.session) });
    start(restarted, new FakeEngine());
    const again = watch(restarted);
    await waitFor(() => again.snapshots().length === 1);
    expect(again.snapshots()[0]).toMatchObject({ source: "selection", markdown: "ok" });
  });

  it("tells the panel the selection's length, never its text, and 0 when the tab cannot say", async () => {
    const platform = new FakePlatform({ respond: tab() });
    start(platform, new FakeEngine());
    expect(await platform.dispatch({ type: "get-selection-length", tabId: 1 })).toEqual({ chars: 97 });
    expect(platform.tabMessages).toEqual([{ type: "get-selection-length" }]);
    const unreachable = new FakePlatform({ respond: () => new Error("no receiver") });
    start(unreachable, new FakeEngine());
    expect(await unreachable.dispatch({ type: "get-selection-length", tabId: 1 })).toEqual({ chars: 0 });
    expect(unreachable.injectedTabs).toEqual([]);
  });

  it("does nothing for a click outside a tab or on another item", () => {
    const platform = new FakePlatform({ respond: tab() });
    start(platform, new FakeEngine());
    platform.clickMenu({ menuItemId: "summarize-page", tabId: undefined });
    platform.clickMenu({ menuItemId: "something-else" });
    expect(platform.openedPanels).toEqual([]);
  });
});

describe("auto sites and the keyboard shortcut", () => {
  const NEWS_URL = "https://news.example/today";
  const MAIL_URL = "https://mail.example.com/inbox";

  /** Tabs by id, each showing its own page; tab 1 shows PAGE_URL unless told otherwise. */
  function tabs(urls: Record<number, string> = {}): NonNullable<FakePlatformOptions["respond"]> {
    return (message, _frameId, tabId) => {
      switch (message.type) {
        case "get-page-url":
          return { url: urls[tabId] ?? PAGE_URL };
        case "extract-article":
          return ARTICLE;
        default:
          return new Error(`unexpected ${message.type}`);
      }
    };
  }

  function watch(platform: FakePlatform, tabId: number, url: string): FakePort {
    const port = platform.openPort();
    port.send({ type: "watch", tabId, url, watchId: 1 });
    return port;
  }

  const editSites = (platform: FakePlatform, edit: unknown) => platform.dispatch({ type: "update-settings", changes: {}, autoSites: edit }) as Promise<{ settings: Settings }>;

  it("opens the panel in the press itself, before the page is asked anything, then reads the page as the reader's own run", async () => {
    const platform = new FakePlatform({ respond: tabs() });
    const engine = new FakeEngine(["Page summary."]);
    start(platform, engine);
    const port = watch(platform, 1, PAGE_URL);
    platform.pressShortcut({ name: "summarize-page" });
    // Synchronously, while the press's user gesture lasts.
    expect(platform.openedPanels).toEqual([{ tabId: 1, windowId: 7 }]);
    expect(platform.tabMessages).toEqual([]);
    await waitForSettled(port);
    // reader: true, as for Summarize and the menu: a video's transcript or a PDF may be read.
    expect(platform.tabMessages).toEqual([{ type: "get-page-url" }, { type: "extract-article", reader: true }]);
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, markdown: "Page summary.", auto: false });
  });

  it("summarizes the active tab when the browser does not say which tab, opening the panel first", async () => {
    const platform = new FakePlatform({ respond: tabs(), activeTabId: 3 });
    start(platform, new FakeEngine(["Page summary."]));
    const port = watch(platform, 3, PAGE_URL);
    platform.pressShortcut({ name: "summarize-page", tabId: undefined, windowId: undefined });
    expect(platform.openedPanels).toEqual([{ tabId: undefined, windowId: undefined }]);
    await waitForSettled(port);
    expect(platform.activeTabLookups).toBe(1);
    expect(new Set(platform.tabMessageTargets)).toEqual(new Set([3]));
    expect(platform.persistedStates()["3"]).toMatchObject({ status: { kind: "done" }, auto: false });
  });

  it("opens the panel and runs nothing when there is no tab to summarize, or the command is not ours", async () => {
    const platform = new FakePlatform({ respond: tabs(), activeTabId: undefined });
    start(platform, new FakeEngine(["Page summary."]));
    platform.pressShortcut({ name: "summarize-page", tabId: undefined, windowId: undefined });
    platform.pressShortcut({ name: "summarize-page", tabId: -1 });
    platform.pressShortcut({ name: "something-else" });
    await waitFor(() => platform.activeTabLookups === 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(platform.openedPanels).toEqual([{ tabId: undefined, windowId: undefined }]);
    expect(platform.tabMessages).toEqual([]);
  });

  it("summarizes a site auto mode leaves alone: the shortcut, like the menu, is the reader's", async () => {
    const platform = new FakePlatform({ respond: tabs({ 1: MAIL_URL }) });
    start(platform, new FakeEngine(["Inbox summary."]));
    await platform.dispatch({ type: "update-settings", changes: { autoSummarize: true } });
    await editSites(platform, { kind: "add", list: "except", site: "example.com" });
    const port = watch(platform, 1, MAIL_URL);
    platform.pressShortcut({ name: "summarize-page" });
    await waitForSettled(port);
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, markdown: "Inbox summary." });
  });

  it("edits the stored site lists, so edits from two panels both land, and each mode keeps its own", async () => {
    const platform = new FakePlatform();
    start(platform, new FakeEngine());
    await Promise.all([
      editSites(platform, { kind: "add", list: "except", site: "https://www.Example.com/x" }),
      editSites(platform, { kind: "add", list: "except", site: "news.example" }),
      editSites(platform, { kind: "add", list: "only", site: "docs.example" }),
    ]);
    let { settings } = (await platform.dispatch({ type: "get-settings" })) as { settings: Settings };
    expect(settings.autoSites).toEqual({ mode: "except", except: ["example.com", "news.example"], only: ["docs.example"] });
    // A panel's copy of the whole lists, sent as a change, never overwrites them.
    await platform.dispatch({ type: "update-settings", changes: { ...DEFAULT_SETTINGS, autoSites: { mode: "only", except: [], only: [] } } });
    ({ settings } = (await platform.dispatch({ type: "get-settings" })) as { settings: Settings });
    expect(settings.autoSites).toEqual({ mode: "except", except: ["example.com", "news.example"], only: ["docs.example"] });
    // Switching modes never makes the sites kept off the only ones auto mode runs on.
    await editSites(platform, { kind: "mode", mode: "only" });
    await editSites(platform, { kind: "allow", host: "api.docs.example", allow: false });
    ({ settings } = (await platform.dispatch({ type: "get-settings" })) as { settings: Settings });
    expect(settings.autoSites).toEqual({ mode: "only", except: ["example.com", "news.example"], only: [] });
    expect(platform.broadcasts.filter((message) => (message as { type?: string }).type === "settings-changed")).toHaveLength(6);
  });

  it("refuses an auto run on a site the stored rules rule out, gives the panel the tab back, and leaves another tab's run alone", async () => {
    const platform = new FakePlatform({ respond: tabs({ 1: MAIL_URL, 2: NEWS_URL }) });
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const engine = new FakeEngine(["one", "two"], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);
    // Another window's panel ruled the site out; this panel's copy has not caught up.
    await editSites(platform, { kind: "add", list: "except", site: "example.com" });
    const other = watch(platform, 2, NEWS_URL);
    other.send({ type: "start", tabId: 2, auto: false });
    await waitFor(() => releases.length === 1);
    const port = watch(platform, 1, MAIL_URL);
    port.send({ type: "start", tabId: 1, auto: true });
    await waitFor(() => port.snapshots().length === 2);
    expect(port.snapshots()).toEqual([null, null]);
    expect(engine.signal?.aborted).toBe(false);
    expect(platform.tabMessages.filter((message) => (message as { type?: string }).type === "extract-article")).toHaveLength(1);
    releases.splice(0).forEach((release) => release());
    await waitFor(() => releases.length === 1);
    releases.splice(0).forEach((release) => release());
    await waitForSettled(other);
    expect(other.runEvents().at(-1)).toEqual({ type: "done" });
  });

  it("runs auto mode where the stored rules allow it, asking the page's address once", async () => {
    const platform = new FakePlatform({ respond: tabs({ 1: NEWS_URL }) });
    start(platform, new FakeEngine(["News."]));
    await editSites(platform, { kind: "mode", mode: "only" });
    await editSites(platform, { kind: "add", list: "only", site: "news.example" });
    const port = watch(platform, 1, NEWS_URL);
    port.send({ type: "start", tabId: 1, auto: true });
    await waitForSettled(port);
    expect(platform.tabMessages).toEqual([{ type: "get-page-url" }, { type: "extract-article", reader: false }]);
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, auto: true });
  });

  it("reads the rules for an auto run only once a site edit sent before it is stored", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const platform = new FakePlatform({
      respond: tabs({ 1: MAIL_URL }),
      settingWriteGate: () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve()),
    });
    start(platform, new FakeEngine(["Inbox."]));
    await editSites(platform, { kind: "add", list: "except", site: "example.com" });
    // The quick switch turns the site back on; its write is slow, and the auto run it lets start comes right behind.
    gated = true;
    const edited = editSites(platform, { kind: "allow", host: "mail.example.com", allow: true });
    const port = watch(platform, 1, MAIL_URL);
    port.send({ type: "start", tabId: 1, auto: true });
    await waitFor(() => releases.length === 1);
    await waitFor(() => platform.tabMessages.length === 1);
    releases.splice(0).forEach((release) => release());
    await edited;
    await waitForSettled(port);
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, markdown: "Inbox.", auto: true });
  });

  it("lets a second press on the same page go on with the run it started, instead of starting over", async () => {
    const releases: (() => void)[] = [];
    let gated = true;
    const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
    const platform = new FakePlatform({ respond: tabs() });
    const engine = new FakeEngine(["Part one. ", "Part two."], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);
    const port = watch(platform, 1, PAGE_URL);
    platform.pressShortcut({ name: "summarize-page" });
    await waitFor(() => releases.length === 1);
    // Pressed again, and picked from the menu: the panel opens (or comes forward) each time; the run goes on.
    platform.pressShortcut({ name: "summarize-page" });
    platform.clickMenu({ menuItemId: "summarize-page" });
    await waitFor(() => platform.tabMessages.filter((message) => (message as { type?: string }).type === "get-page-url").length === 3);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(platform.openedPanels).toHaveLength(3);
    expect(engine.requests).toHaveLength(1);
    expect(engine.signal?.aborted).toBe(false);
    gated = false;
    releases.splice(0).forEach((release) => release());
    await waitForSettled(port);
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, markdown: "Part one. Part two." });
    expect(engine.requests).toHaveLength(1);
  });

  it("starts over when the press is on another page or another tab", async () => {
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    let url = PAGE_URL;
    const platform = new FakePlatform({
      respond: (message, _frameId, tabId) => {
        switch (message.type) {
          case "get-page-url":
            return { url: tabId === 2 ? NEWS_URL : url };
          case "extract-article":
            return ARTICLE;
          default:
            return new Error(`unexpected ${message.type}`);
        }
      },
    });
    const engine = new FakeEngine(["Part one. ", "Part two."], undefined, { state: "ok", models: [] }, gate);
    start(platform, engine);
    watch(platform, 1, PAGE_URL);
    platform.pressShortcut({ name: "summarize-page" });
    await waitFor(() => engine.requests.length === 1);
    // The tab moved on to another page: the press summarizes that one.
    url = NEWS_URL;
    platform.pressShortcut({ name: "summarize-page" });
    await waitFor(() => engine.requests.length === 2);
    expect(engine.signals[0]?.aborted).toBe(true);
    // Another tab: a new run there.
    platform.pressShortcut({ name: "summarize-page", tabId: 2 });
    await waitFor(() => engine.requests.length === 3);
    expect(engine.signals[1]?.aborted).toBe(true);
    releases.splice(0).forEach((release) => release());
  });

  it("refusing an auto run never drops the tab's entry or stops the reader's run starting on the tab", async () => {
    const OLD_URL = "https://example.org/earlier";
    let url = OLD_URL;
    let releaseAddress: (() => void) | null = null;
    let holding = false;
    const platform = new FakePlatform({
      respond: (message) => {
        switch (message.type) {
          case "get-page-url":
            if (holding) {
              // The reader's run is still starting: it holds the run slot, and is asking the page's address.
              holding = false;
              return new Promise((resolve) => (releaseAddress = () => resolve({ url })));
            }
            return { url };
          case "extract-article":
            return ARTICLE;
          default:
            return new Error(`unexpected ${message.type}`);
        }
      },
    });
    const engine = new FakeEngine(["Summary."]);
    start(platform, engine);
    await editSites(platform, { kind: "add", list: "except", site: "example.com" });
    // The tab's entry is an earlier page's summary.
    const port = watch(platform, 1, OLD_URL);
    port.send({ type: "start", tabId: 1, auto: false });
    await waitForSettled(port);
    expect(platform.persistedStates()["1"]).toMatchObject({ url: OLD_URL, status: { kind: "done" } });
    // The tab moves on to the inbox; the reader presses the shortcut there, and a stale panel's auto start comes while that run starts.
    url = MAIL_URL;
    holding = true;
    platform.pressShortcut({ name: "summarize-page" });
    await waitFor(() => releaseAddress !== null);
    const asked = platform.tabMessages.length;
    port.send({ type: "start", tabId: 1, auto: true });
    // The auto start asks the page's address, reads the rules, and is refused.
    await waitFor(() => platform.tabMessages.length === asked + 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(engine.signals.filter((signal) => signal?.aborted)).toEqual([]);
    (releaseAddress as (() => void) | null)?.();
    await waitFor(() => platform.persistedStates()["1"]?.url === MAIL_URL && platform.persistedStates()["1"]?.status.kind === "done");
    expect(platform.persistedStates()["1"]).toMatchObject({ auto: false, markdown: "Summary." });
    expect(engine.signals.filter((signal) => signal?.aborted)).toEqual([]);
  });
});

describe("videos and PDFs", () => {
  const PDF_URL = "https://example.org/files/notice.pdf";
  const PDF_CONTENT = {
    pages: [[{ text: "Hoses may be used before nine in the morning or after seven in the evening.", x: 72, end: 500, y: 700, size: 10 }]],
    numPages: 412,
    title: "Water rules",
  };

  /** A tab showing a PDF in the viewer: it hands over bytes only when the reader asked, and says which click is needed otherwise. */
  function pdfTab(): NonNullable<FakePlatformOptions["respond"]> {
    return (message) => {
      switch (message.type) {
        case "get-page-url":
          return { url: PDF_URL };
        case "extract-article":
          return (message as { reader?: boolean }).reader === true ? { ok: true, pdf: { data: "JVBERi0xLjQK" } } : { ok: false, error: "needs-reader", media: "pdf" };
        default:
          return new Error(`unexpected ${message.type}`);
      }
    };
  }

  function fakeReader(read: PdfReader["read"] = async () => ({ ok: true, content: PDF_CONTENT })): PdfReader & { reads: string[] } {
    const reads: string[] = [];
    return {
      reads,
      read: (data, options) => {
        reads.push(data);
        return read(data, options);
      },
    };
  }

  function extractRequests(platform: FakePlatform): unknown[] {
    return platform.tabMessages.filter((message) => (message as { type?: string }).type === "extract-article");
  }

  it("never fetches for an auto run: it stores a quiet note asking for a click, so auto mode does not try again", async () => {
    const reader = fakeReader();
    const platform = new FakePlatform({ respond: pdfTab(), pdfReader: reader });
    const engine = new FakeEngine(["never"]);
    start(platform, engine);
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PDF_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: true });
    await waitForSettled(port);
    expect(extractRequests(platform)).toEqual([{ type: "extract-article", reader: false }]);
    expect(reader.reads).toEqual([]);
    expect(engine.requests).toEqual([]);
    expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "needs-click", message: "Click Summarize to read this PDF." });
    const stored = platform.persistedStates()["1"];
    expect(stored?.auto).toBe(true);
    expect(stored?.status).toEqual({ kind: "error", code: "needs-click", message: "Click Summarize to read this PDF." });
    // The panel's auto mode asks whether the page is settled before it runs: it is.
    expect(await platform.dispatch({ type: "get-tab-state", tabId: 1, url: PDF_URL })).toMatchObject({ state: { status: { kind: "error", code: "needs-click" } } });
    // The PDF viewer's later load events watch the same page again: the note comes back with it.
    port.send({ type: "watch", tabId: 1, url: PDF_URL, watchId: 2 });
    await waitFor(() => port.snapshots().length === 2);
    expect(port.snapshots()[1]?.status).toEqual({ kind: "error", code: "needs-click", message: "Click Summarize to read this PDF." });
  });

  it("loads a PDF open from this computer itself, on the reader's click, since the page may not", async () => {
    const FILE_URL = "file:///Users/someone/water.pdf";
    const reader = fakeReader();
    const platform = new FakePlatform({
      respond: (message) => {
        switch (message.type) {
          case "get-page-url":
            return { url: FILE_URL };
          case "extract-article":
            return (message as { reader?: boolean }).reader === true ? { ok: true, localPdf: { url: FILE_URL } } : { ok: false, error: "needs-reader", media: "pdf" };
          default:
            return new Error(`unexpected ${message.type}`);
        }
      },
      pdfReader: reader,
    });
    const loaded: string[] = [];
    start(platform, new FakeEngine(["Hoses before nine."]), undefined, async (url) => {
      loaded.push(url);
      return new Response(new TextEncoder().encode("%PDF-1.4\n"));
    });
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: FILE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: true });
    await waitForSettled(port);
    expect(loaded).toEqual([]);
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().some((event) => event.type === "done"));
    expect(loaded).toEqual([FILE_URL]);
    expect(reader.reads).toEqual(["JVBERi0xLjQK"]);
  });

  it("reads a PDF on the reader's click through the platform's reader, noting the pages it covers", async () => {
    const reader = fakeReader();
    const platform = new FakePlatform({ respond: pdfTab(), pdfReader: reader });
    const engine = new FakeEngine(["Hoses before nine."]);
    start(platform, engine);
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PDF_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitForSettled(port);
    expect(extractRequests(platform)).toEqual([{ type: "extract-article", reader: true }]);
    expect(reader.reads).toEqual(["JVBERi0xLjQK"]);
    expect(engine.requests[0]?.article).toEqual({ title: "Water rules", text: "Hoses may be used before nine in the morning or after seven in the evening." });
    const note = "This PDF has 412 pages; only the first 1 were read.";
    expect(port.runEvents()).toContainEqual(expect.objectContaining({ type: "article", title: "Water rules", truncated: false, note }));
    expect(platform.persistedStates()["1"]).toMatchObject({ status: { kind: "done" }, note, markdown: "Hoses before nine." });
  });

  it("answers questions from the PDF the summary read, without fetching it again; after a restart it is read again", async () => {
    const reader = fakeReader();
    const platform = new FakePlatform({ respond: pdfTab(), pdfReader: reader });
    const engine = new FakeEngine(["Before nine."]);
    start(platform, engine);
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PDF_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitForSettled(port);
    port.send({ type: "ask", tabId: 1, question: "When can hoses be used?" });
    await waitFor(() => port.runEvents().some((event) => event.type === "answer-done"));
    port.send({ type: "ask", tabId: 1, question: "And watering cans?" });
    await waitFor(() => port.runEvents().filter((event) => event.type === "answer-done").length === 2);
    expect(extractRequests(platform)).toHaveLength(1);
    expect(reader.reads).toHaveLength(1);
    expect(engine.requests[1]?.article.text).toBe("Hoses may be used before nine in the morning or after seven in the evening.");

    // A restart forgets the fetched text; the reader's next question reads the PDF again.
    const restarted = new FakePlatform({ respond: pdfTab(), pdfReader: reader, session: Object.fromEntries(platform.session) });
    const after = new FakeEngine(["Any time."]);
    start(restarted, after);
    const again = restarted.openPort();
    again.send({ type: "watch", tabId: 1, url: PDF_URL, watchId: 1 });
    again.send({ type: "ask", tabId: 1, question: "And watering cans?" });
    await waitFor(() => again.runEvents().some((event) => event.type === "answer-done"));
    expect(extractRequests(restarted)).toEqual([{ type: "extract-article", reader: true }]);
    expect(reader.reads).toHaveLength(2);
  });

  /**
   * Summarizes the PDF on each tab in turn (each keeps its fetched text, at
   * most three tabs' worth), then lets `between` close or move a tab, then
   * summarizes on tab 5 and asks a question on tab 3: the question reuses
   * tab 3's text only if a slot was freed for tab 5 without pushing tab 3's out.
   */
  async function questionAfter(between: (platform: FakePlatform, setUrl: (url: string) => void) => Promise<void>): Promise<number[]> {
    let url = PDF_URL;
    const reader = fakeReader();
    const platform = new FakePlatform({
      respond: (message, frameId, tabId) => (message.type === "get-page-url" ? { url } : pdfTab()(message, frameId, tabId)),
      pdfReader: reader,
    });
    start(platform, new FakeEngine(["Ok."]));
    const summarize = async (tabId: number) => {
      const port = platform.openPort();
      port.send({ type: "watch", tabId, url: PDF_URL, watchId: tabId });
      port.send({ type: "start", tabId, auto: false });
      await waitForSettled(port);
      return port;
    };
    for (const tabId of [2, 3, 4, 1]) {
      await summarize(tabId);
    }
    await between(platform, (next) => {
      url = next;
    });
    url = PDF_URL;
    await summarize(5);
    const asked = platform.tabMessageTargets.length;
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 3, url: PDF_URL, watchId: 9 });
    port.send({ type: "ask", tabId: 3, question: "When can hoses be used?" });
    await waitFor(() => port.runEvents().some((event) => event.type === "answer-done" || event.type === "answer-error"));
    return platform.tabMessages
      .map((message, i) => ({ message, tab: platform.tabMessageTargets[i] }))
      .slice(asked)
      .filter(({ message }) => (message as { type?: string }).type === "extract-article")
      .map(({ tab }) => tab ?? -1);
  }

  it("frees a closed tab's fetched text, so it never pushes out an open tab's", async () => {
    const extracts = await questionAfter(async (platform) => {
      platform.removeTab(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(extracts).toEqual([]);
  });

  it("frees the fetched text of a tab found showing another page", async () => {
    const extracts = await questionAfter(async (platform, setUrl) => {
      setUrl("https://example.org/elsewhere");
      const port = platform.openPort();
      port.send({ type: "watch", tabId: 1, url: "https://example.org/elsewhere", watchId: 7 });
      await waitFor(() => platform.persistedStates()["1"] === undefined);
    });
    expect(extracts).toEqual([]);
  });

  it("reads a tab's PDF again for a question once its text was pushed out by three other tabs'", async () => {
    // The control for the two above: with no slot freed, tab 3's text goes when tab 5's comes.
    const extracts = await questionAfter(async () => {});
    expect(extracts).toEqual([3]);
  });

  it("reports a PDF it cannot read in plain words, and a stopped read not at all", async () => {
    const scanned = fakeReader(async () => ({ ok: true, content: { pages: [[], []], numPages: 2 } }));
    const platform = new FakePlatform({ respond: pdfTab(), pdfReader: scanned });
    const engine = new FakeEngine(["never"]);
    start(platform, engine);
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PDF_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitForSettled(port);
    expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "pdf-unreadable", message: "This PDF has no text to read (it may be scanned images)." });
    expect(engine.requests).toEqual([]);

    let release: (() => void) | undefined;
    const slow = fakeReader(
      (_data, { signal }) =>
        new Promise((_resolve, reject) => {
          release = () => reject(signal?.reason ?? new Error("aborted"));
          signal?.addEventListener("abort", () => release?.());
        }),
    );
    const stopping = new FakePlatform({ respond: pdfTab(), pdfReader: slow });
    start(stopping, new FakeEngine(["never"]));
    const watcher = stopping.openPort();
    watcher.send({ type: "watch", tabId: 1, url: PDF_URL, watchId: 1 });
    watcher.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => slow.reads.length === 1);
    watcher.send({ type: "cancel", tabId: 1 });
    await waitFor(() => stopping.persistedStates()["1"] === undefined);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(watcher.runEvents().some((event) => event.type === "error")).toBe(false);
  });

  it("asks for a click on a video in auto mode, and fetches its transcript when the reader asks", async () => {
    const VIDEO = "https://www.youtube.com/watch?v=Orchard0001";
    const transcript = { title: "Pruning", text: "A video by Hedgerow Orchard Club.\n\nTranscript\n\n[0:02] This tree has not been pruned." };
    const platform = new FakePlatform({
      respond: (message) => {
        switch (message.type) {
          case "get-page-url":
            return { url: VIDEO };
          case "extract-article":
            return (message as { reader?: boolean }).reader === true ? { ok: true, article: transcript, media: "video" } : { ok: false, error: "needs-reader", media: "video" };
          default:
            return new Error(`unexpected ${message.type}`);
        }
      },
    });
    const engine = new FakeEngine(["Pruned at last."]);
    start(platform, engine);
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: VIDEO, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: true });
    await waitForSettled(port);
    expect(port.runEvents().at(-1)).toEqual({ type: "error", code: "needs-click", message: "Click Summarize to read this video’s transcript." });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().some((event) => event.type === "done"));
    expect(engine.requests[0]?.article).toEqual(transcript);
    port.send({ type: "ask", tabId: 1, question: "How old is the tree?" });
    await waitFor(() => port.runEvents().some((event) => event.type === "answer-done"));
    expect(extractRequests(platform)).toEqual([
      { type: "extract-article", reader: false },
      { type: "extract-article", reader: true },
    ]);
  });
});

describe("the extracted text", () => {
  async function extractedOf(platform: FakePlatform, tabId = 1): Promise<ExtractedText | null> {
    return ((await platform.dispatch({ type: "get-extracted-text", tabId })) as GetExtractedTextResponse).extracted;
  }

  /** Paragraphs of about 500 characters, numbered. */
  function longArticle(paragraphs: number): { ok: true; article: { title: string; text: string } } {
    const text = Array.from({ length: paragraphs }, (_, i) => `Paragraph ${i + 1}. ${"word ".repeat(96).trim()}.`).join("\n\n");
    return { ok: true, article: { title: "Long", text } };
  }

  const BODY = ARTICLE.article.text;

  it("keeps the text a finished summary was made from, outside the tab state and every event", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hello ", "world"]));
    const port = await summarizeAndWait(platform);
    const extracted = await extractedOf(platform);
    expect(extracted).toEqual({ url: PAGE_URL, title: "T", text: BODY, totalChars: BODY.length, readChars: BODY.length, words: 50, readWords: 50 });
    // A page read whole has no read count on its entry.
    expect(platform.persistedStates()["1"]?.readWords).toBeUndefined();
    expect(platform.session.get("extracted:1")).toEqual(extracted);
    // The text is never broadcast: not in the stored tab state, not in a snapshot or an event.
    expect(JSON.stringify(platform.persistedStates())).not.toContain("Body.");
    expect(JSON.stringify(port.received)).not.toContain("Body.");
  });

  it("says where a single pass cut to fit stops reading", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, longArticle(40)] });
    const engine = new FakeEngine(["Short."]);
    // Too small a context for parts: the opening goes in one pass.
    engine.contextTokens = 700;
    start(platform, engine);
    const port = await summarizeAndWait(platform);
    // The panel watching the run learns the read count from the article event.
    const article = port.runEvents().find((event) => event.type === "article");
    expect(article?.type === "article" ? article.meta?.readWords : undefined).toBe(98);
    expect(engine.requests).toHaveLength(1);
    const extracted = await extractedOf(platform);
    if (!extracted) throw new Error("no text kept");
    expect(extracted.readChars).toBeLessThan(extracted.totalChars);
    expect(extracted.text.slice(0, extracted.readChars)).toBe(engine.requests[0]?.article.text);
    expect(extracted.readWords).toBeLessThan(extracted.words);
    expect(extracted.readWords).toBe(98);
    // The entry's quiet line counts the words read, so its saving covers only them.
    const entry = platform.persistedStates()["1"];
    expect(entry?.readWords).toBe(98);
    expect(entry?.sourceWords).toBe(extracted.words);
  });

  it("says where the last part kept stops reading when a page runs past MAX_PARTS", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, longArticle(400)] });
    const engine = new FakeEngine(["Notes."]);
    engine.contextTokens = 8192;
    start(platform, engine);
    await summarizeAndWait(platform);
    const notes = engine.requests.filter((request) => request.pass?.kind === "notes");
    expect(notes).toHaveLength(MAX_PARTS);
    const extracted = await extractedOf(platform);
    if (!extracted) throw new Error("no text kept");
    expect(extracted.readChars).toBeLessThan(extracted.totalChars);
    expect(extracted.text.slice(0, extracted.readChars).endsWith(notes.at(-1)?.article.text ?? "-")).toBe(true);
    expect(extracted.text.slice(extracted.readChars).startsWith("\n\nParagraph ")).toBe(true);
  });

  it("keeps at most MAX_EXTRACTED_CHARS of a long text, and how long it was", async () => {
    const text = "word ".repeat(120_000).trim();
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, { ok: true, article: { title: "Huge", text } }] });
    start(platform, new FakeEngine(["Short."]));
    await summarizeAndWait(platform);
    const extracted = await extractedOf(platform);
    expect(extracted?.text).toHaveLength(MAX_EXTRACTED_CHARS);
    expect(extracted?.totalChars).toBe(text.length);
    expect(extracted?.words).toBe(120_000);
  });

  it("keeps a selection summary's text as the selection", async () => {
    const selected = "The weir at Carrick blocks migrating salmon. Removing it would cost 1.2 million pounds and reopen 40 km of river.";
    const platform = new FakePlatform({
      respond: (message) => {
        switch (message.type) {
          case "get-page-url":
            return URL_RESPONSE;
          case "get-selection":
            return { text: selected, title: "River survey", lang: "en" };
          default:
            return new Error(`unexpected ${message.type}`);
        }
      },
    });
    start(platform, new FakeEngine(["Selection summary."]));
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, url: PAGE_URL, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false, source: "selection" });
    await waitForSettled(port);
    expect(await extractedOf(platform)).toMatchObject({ source: "selection", title: "River survey", text: selected, readChars: selected.length });
  });

  it("drops the text when the tab closes", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hi"]));
    await summarizeAndWait(platform);
    await waitFor(() => platform.session.has("extracted:1"));
    platform.removeTab(1);
    await waitFor(() => !platform.session.has("extracted:1"));
    expect(await extractedOf(platform)).toBeNull();
    expect(platform.session.get("extracted-index")).toEqual([]);
  });

  it("drops the text when the tab is found showing another page", async () => {
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    start(platform, new FakeEngine(["Hi"]));
    await summarizeAndWait(platform);
    await waitFor(() => platform.session.has("extracted:1"));
    const revisit = platform.openPort();
    revisit.send({ type: "watch", tabId: 1, url: "https://example.com/elsewhere", watchId: 2 });
    await waitFor(() => revisit.received.length > 0);
    await waitFor(() => !platform.session.has("extracted:1"));
    expect(await extractedOf(platform)).toBeNull();
  });

  it("drops the text as a run starts on another page, and gives none while a summary runs", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, { url: "https://example.com/next" }, ARTICLE] });
    start(platform, new FakeEngine(["one"], undefined, { state: "ok", models: [] }, gate));
    const port = await summarizeAndWait(platform);
    await waitFor(() => platform.session.has("extracted:1"));
    gated = true;
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releases.length === 1);
    await waitFor(() => !platform.session.has("extracted:1"));
    expect(await extractedOf(platform)).toBeNull();
    releases.splice(0).forEach((release) => release());
  });

  it("puts the text back with the finished summary when a re-summarize of the same page is stopped, or the background restarts", async () => {
    const releases: (() => void)[] = [];
    let gated = false;
    const gate = () => (gated ? new Promise<void>((resolve) => releases.push(resolve)) : Promise.resolve());
    const selection = { text: "A selected passage about the weir at Carrick, long enough to be summarized on its own by the model.", title: "T" };
    const platform = new FakePlatform({
      respond: (message) => (message.type === "get-page-url" ? URL_RESPONSE : message.type === "extract-article" ? ARTICLE : message.type === "get-selection" ? selection : new Error("unexpected")),
    });
    start(platform, new FakeEngine(["one"], undefined, { state: "ok", models: [] }, gate));
    const port = await summarizeAndWait(platform);
    const before = await extractedOf(platform);
    expect(before?.text).toBe(BODY);

    // A selection summary of the same page starts, then the worker restarts mid-run.
    gated = true;
    port.send({ type: "start", tabId: 1, auto: false, source: "selection" });
    await waitFor(() => releases.length === 1);
    await waitFor(() => (platform.session.get("tab-state-replaced") as Record<string, TabSummaryState> | undefined)?.["1"] !== undefined);
    const restarted = new FakePlatform({ session: Object.fromEntries(platform.session) });
    start(restarted, new FakeEngine());
    expect(await extractedOf(restarted)).toEqual(before);

    // Or the reader stops it: the page summary comes back, and its text with it.
    port.send({ type: "cancel", tabId: 1 });
    await waitFor(() => platform.persistedStates()["1"]?.status.kind === "done");
    releases.splice(0).forEach((release) => release());
    expect(await extractedOf(platform)).toEqual(before);
  });

  it("replaces the text when a re-summarize of the same page finishes", async () => {
    const selection = { text: "A selected passage about the weir at Carrick, long enough to be summarized on its own by the model.", title: "T" };
    const platform = new FakePlatform({
      respond: (message) => (message.type === "get-page-url" ? URL_RESPONSE : message.type === "extract-article" ? ARTICLE : message.type === "get-selection" ? selection : new Error("unexpected")),
    });
    start(platform, new FakeEngine(["one"]));
    const port = await summarizeAndWait(platform);
    port.send({ type: "start", tabId: 1, auto: false, source: "selection" });
    await waitFor(() => port.runEvents().filter((event) => event.type === "done").length === 2);
    expect(await extractedOf(platform)).toMatchObject({ source: "selection", text: selection.text });
  });

  it("drops the text of the summary a failed re-summarize replaced", async () => {
    let calls = 0;
    class FailingAgain extends FakeEngine {
      override async *summarize(request: SummaryRequest, signal?: AbortSignal): AsyncIterable<string> {
        calls += 1;
        if (calls > 1) {
          throw new EngineError("engine-unreachable", "Start the server.");
        }
        yield* super.summarize(request, signal);
      }
    }
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE, URL_RESPONSE, ARTICLE] });
    start(platform, new FailingAgain(["one"]));
    const port = await summarizeAndWait(platform);
    expect(await extractedOf(platform)).not.toBeNull();
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().some((event) => event.type === "error"));
    await waitFor(() => !platform.session.has("extracted:1"));
    expect(await extractedOf(platform)).toBeNull();
  });

  describe("after a restart", () => {
    const done: TabSummaryState = { url: PAGE_URL, status: { kind: "done" }, title: "T", truncated: false, markdown: "Kept", auto: false };
    const text: ExtractedText = { url: PAGE_URL, title: "T", text: "The page.", totalChars: 9, readChars: 9, words: 2, readWords: 2 };

    it("restores the text with its entry, and drops one whose entry did not come back", async () => {
      const platform = new FakePlatform({
        session: {
          "tab-state": { "1": done },
          "extracted:1": text,
          "extracted:2": { ...text, url: "https://example.com/gone" },
          "extracted-index": [
            [1, 9],
            [2, 9],
          ],
        },
      });
      start(platform, new FakeEngine());
      expect(await extractedOf(platform)).toEqual(text);
      await waitFor(() => !platform.session.has("extracted:2"));
      expect(platform.session.get("extracted-index")).toEqual([[1, 9]]);
    });

    it("loads an entry from an older version, without metadata or a text, and gives no text for it", async () => {
      const platform = new FakePlatform({ session: { "tab-state": { "1": done } } });
      start(platform, new FakeEngine());
      const restored = (await platform.dispatch({ type: "get-tab-state", tabId: 1, url: PAGE_URL })) as { state: TabSummaryState | null };
      expect(restored.state).toEqual(done);
      expect(await extractedOf(platform)).toBeNull();
    });

    it("gives no text that is not the entry's own: another page's, or another source's", async () => {
      const selectionEntry: TabSummaryState = { ...done, source: "selection" };
      const platform = new FakePlatform({
        session: {
          "tab-state": { "1": selectionEntry, "2": done },
          "extracted:1": text,
          "extracted:2": { ...text, url: "https://example.com/other" },
          "extracted-index": [
            [1, 9],
            [2, 9],
          ],
        },
      });
      start(platform, new FakeEngine());
      expect(await extractedOf(platform, 1)).toBeNull();
      expect(await extractedOf(platform, 2)).toBeNull();
    });
  });
});

describe("store review prompt state", () => {
  const PAGE_URL = "https://example.com/article";
  const URL_RESPONSE = { url: PAGE_URL };
  const ARTICLE = { ok: true as const, article: { title: "Title", text: "Body words.", byline: null, excerpt: null, lang: "en" } };
  const NOW = 1_700_000_000_000;

  it("initializes firstSeenAt once on get-review-prompt without rewriting on later reads", async () => {
    const platform = new FakePlatform();
    startBackground({ platform, createEngine: () => new FakeEngine(), now: () => NOW });

    const first = (await platform.dispatch({ type: "get-review-prompt" })) as GetReviewPromptResponse;
    expect(first.state).toEqual({ firstSeenAt: NOW, successes: 0, dismissed: false });
    expect(platform.settingWrites).toBe(1);

    const second = (await platform.dispatch({ type: "get-review-prompt" })) as GetReviewPromptResponse;
    expect(second.state).toEqual(first.state);
    expect(platform.settingWrites).toBe(1);
  });

  it("counts completed summaries up to REVIEW_MIN_SUCCESSES, broadcasts updates, and stops writing at the cap", async () => {
    const platform = new FakePlatform({
      respond: (msg) => (msg.type === "get-page-url" ? URL_RESPONSE : ARTICLE),
    });
    startBackground({ platform, createEngine: () => new FakeEngine(["Summary."]), now: () => NOW });
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, watchId: 1 });

    for (let i = 1; i <= REVIEW_MIN_SUCCESSES + 2; i++) {
      const doneBefore = port.runEvents().filter((e) => e.type === "done").length;
      port.send({ type: "start", tabId: 1, auto: false });
      await waitFor(() => port.runEvents().filter((e) => e.type === "done").length > doneBefore);
      // Wait for the serialized review write to settle.
      await platform.dispatch({ type: "get-review-prompt" });
    }

    const stored = (await platform.dispatch({ type: "get-review-prompt" })) as GetReviewPromptResponse;
    expect(stored.state).toEqual({ firstSeenAt: NOW, successes: REVIEW_MIN_SUCCESSES, dismissed: false });
    expect(platform.settingWrites).toBe(REVIEW_MIN_SUCCESSES);

    const reviewNotices = platform.broadcasts.filter(
      (m): m is ReviewPromptChangedNotice => typeof m === "object" && m !== null && (m as { type?: string }).type === "review-prompt-changed",
    );
    expect(reviewNotices.map((n) => n.state.successes)).toEqual([1, 2, 3, 4, 5]);
  });

  it("does not count failed or stopped summaries", async () => {
    class FailingEngine extends FakeEngine {
      override async *summarize(): AsyncIterable<string> {
        throw new EngineError("engine-unreachable", "Offline.");
      }
    }
    const platform = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    startBackground({ platform, createEngine: () => new FailingEngine(), now: () => NOW });
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().some((e) => e.type === "error"));

    const res = (await platform.dispatch({ type: "get-review-prompt" })) as GetReviewPromptResponse;
    expect(res.state.successes).toBe(0);

    // Stopped mid-stream: never counts as a completed summary.
    let started: (() => void) | undefined;
    class SlowEngine extends FakeEngine {
      override async *summarize(_req: SummaryRequest, signal?: AbortSignal): AsyncIterable<string> {
        yield "Partial";
        await new Promise<void>((resolve) => {
          started = resolve;
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      }
    }
    const platform2 = new FakePlatform({ tabResponses: [URL_RESPONSE, ARTICLE] });
    startBackground({ platform: platform2, createEngine: () => new SlowEngine(), now: () => NOW });
    const port2 = platform2.openPort();
    port2.send({ type: "watch", tabId: 1, watchId: 1 });
    port2.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => started !== undefined);
    port2.send({ type: "cancel", tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    const res2 = (await platform2.dispatch({ type: "get-review-prompt" })) as GetReviewPromptResponse;
    expect(res2.state.successes).toBe(0);
  });

  it("persists dismissal permanently and serializes it against a slow completion write", async () => {
    let releaseFirstWrite: (() => void) | undefined;
    let writes = 0;
    const platform = new FakePlatform({
      respond: (msg) => (msg.type === "get-page-url" ? URL_RESPONSE : ARTICLE),
      settingWriteGate: () => {
        writes += 1;
        if (writes === 1) {
          return new Promise<void>((resolve) => {
            releaseFirstWrite = resolve;
          });
        }
        return Promise.resolve();
      },
    });
    startBackground({ platform, createEngine: () => new FakeEngine(["Summary."]), now: () => NOW });
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => releaseFirstWrite !== undefined);

    // Dismiss while the completion's storage write is still in flight.
    const dismissPromise = platform.dispatch({ type: "dismiss-review-prompt" }) as Promise<GetReviewPromptResponse>;
    releaseFirstWrite?.();
    const dismissed = await dismissPromise;
    expect(dismissed.state).toEqual({ firstSeenAt: NOW, successes: 1, dismissed: true });

    // A later summary completion neither overwrites dismissed nor writes again.
    const writesAfterDismiss = platform.settingWrites;
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().filter((e) => e.type === "done").length === 2);
    const after = (await platform.dispatch({ type: "get-review-prompt" })) as GetReviewPromptResponse;
    expect(after.state.dismissed).toBe(true);
    expect(platform.settingWrites).toBe(writesAfterDismiss);
  });

  it("does not write review-prompt state on builds without a store listing", async () => {
    const platform = new FakePlatform({
      storeReviewUrl: undefined,
      respond: (msg) => (msg.type === "get-page-url" ? URL_RESPONSE : ARTICLE),
    });
    startBackground({ platform, createEngine: () => new FakeEngine(["Summary."]), now: () => NOW });
    const port = platform.openPort();
    port.send({ type: "watch", tabId: 1, watchId: 1 });
    port.send({ type: "start", tabId: 1, auto: false });
    await waitFor(() => port.runEvents().some((e) => e.type === "done"));

    const getRes = (await platform.dispatch({ type: "get-review-prompt" })) as GetReviewPromptResponse;
    expect(getRes.state.dismissed).toBe(true);
    const dismissRes = (await platform.dispatch({ type: "dismiss-review-prompt" })) as GetReviewPromptResponse;
    expect(dismissRes.state.dismissed).toBe(true);

    expect(platform.storage.has(REVIEW_PROMPT_KEY)).toBe(false);
    expect(platform.settingWrites).toBe(0);
  });
});
