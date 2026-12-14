// Panel entry point: summary view (with questions about the page) + settings view.
// The panel owns no summary state (issue #7): the background keeps one entry
// per tab, and the panel is a view over the active tab's entry. On every
// activation (open, tab switch, navigation) it watches that tab over the
// summarize port, renders the snapshot it gets back, and applies the run
// events that follow. Settings and probing stay one-shot messages.

import { platform } from "@platform";
import {
  SUMMARIZE_PORT,
  type AutoSitesEdit,
  type AutoSitesMode,
  type EngineKind,
  type EngineStatus,
  type GetActivePageResponse,
  type GetExtractedTextResponse,
  type GetReviewPromptResponse,
  type GetSettingsResponse,
  type GetTabStateResponse,
  type ProbeEngineResponse,
  type ReviewPromptChangedNotice,
  type ReviewPromptState,
  type SelectionChangedNotice,
  type SelectionLengthResponse,
  type Settings,
  type SummarizeCommand,
  type SummarizeErrorCode,
  type SummarizeEvent,
  type SummarizePortEvent,
  type ChatTurn,
  type TabSummaryState,
} from "@offline-tldr/shared";
import {
  DEFAULT_ENDPOINTS,
  ENGINE_LABELS,
  acceptsApiKey,
  activeSites,
  autoAllowedOn,
  availableEngines,
  editAutoSites,
  defaultSettings,
  isLocalEndpoint,
  isServerEngine,
  normalizeSettings,
  summaryLanguageOptions,
  formChanges,
} from "../lib/settings";
import { countWords, pageKey } from "@offline-tldr/core";
import { createAutoRun } from "./auto";
import { applyRunEvent, awaitingSummary, createTabStream, emptyView, runStatusText, settled, viewFromState, type RunView } from "./tab-stream";
import {
  EXCERPTED_NOTE,
  MAX_QUESTION_CHARS,
  STARTER_PROMPTS,
  answering,
  canAsk,
  chatVisible,
  questionToSend,
  reprobesEngine,
  startersVisible,
  submitsOnKey,
  turnErrorText,
  turnStatusText,
  asksEnabled,
  questionAfterStop,
  atChatEnd,
  switchDraft,
  type Draft,
  type DraftPlace,
} from "./chat-view";
import { describeStatusShort, effectiveStatus, statusView, type DownloadState } from "./status-view";
import { runErrorView } from "./run-error-view";
import { SELECTION_LABEL, createSelectionTracker, selectionOffered, truncatedNote } from "./selection-view";
import {
  EXAMPLE_PRESETS,
  MAX_PRESET_INSTRUCTIONS,
  MAX_PRESET_NAME,
  PRESET_LIMIT_HINT,
  PRESETS_GROUP_LABEL,
  PRESETS_INVALID_MESSAGE,
  addPreset,
  canAddPreset,
  canMove,
  deletePreset,
  examplesVisible,
  firstInvalidField,
  focusAfterDelete,
  focusAfterMove,
  formatMenu,
  hasPresetErrors,
  movePreset,
  presetErrors,
  presetLabels,
  presetsToSave,
  type MoveDirection,
  type PresetDraft,
} from "./presets-view";
import { emptyCard, repaintGuidance } from "./empty-card";
import { renderMarkdown } from "./markdown";
import { summaryDocument, summaryFileName, summaryMarkdown, type SummarySource } from "./summary-export";
import { metaLine } from "./summary-meta-view";
import { EXTRACTED_TOGGLE, extractedView, renderExtracted } from "./extracted-view";
import { COPIED, COPIED_MS, createCopyButton, setCopied } from "./copy-button";
import {
  AUTO_SITES_MODE_LABELS,
  QUICK_SWITCH_FULL,
  applySiteEdit,
  canAddSite,
  displaySite,
  emptySitesText,
  fitFromStart,
  focusAfterAdd,
  keptSiteError,
  newSite,
  pausedNote,
  quickSwitch,
  quickSwitchEdit,
  quickSwitchShown,
  removeSiteLabel,
  shownSites,
  siteErrorLine,
  siteTitle,
  type SiteError,
} from "./auto-sites-view";
import { shortcutView } from "./shortcut-view";
import { ISSUES_URL } from "../lib/review-prompt";
import {
  REVIEW_ACTION_LABEL,
  REVIEW_COPY,
  REVIEW_DISMISS_LABEL,
  REVIEW_ISSUE_LABEL,
  reviewBannerVisible,
  settingsFooterModel,
} from "./review-view";
import { COMMAND_SUMMARIZE_PAGE } from "../background/commands";
import type { PlatformPort } from "../platform/types";

const el = {
  statusDot: byId<HTMLSpanElement>("status-dot"),
  statusText: byId<HTMLSpanElement>("status-text"),
  settingsToggle: byId<HTMLButtonElement>("settings-toggle"),
  summaryView: byId<HTMLElement>("summary-view"),
  settingsView: byId<HTMLElement>("settings-view"),
  statusBanner: byId<HTMLDivElement>("status-banner"),
  statusNote: byId<HTMLParagraphElement>("status-note"),
  // The note again, inside the header's status region, which is rendered in
  // both views: a screen reader hears it when it appears, settings open or not.
  statusNoteAnnounce: byId<HTMLSpanElement>("status-note-announce"),
  formatSelect: byId<HTMLSelectElement>("format-select"),
  summarizeButton: byId<HTMLButtonElement>("summarize-button"),
  selectionButton: byId<HTMLButtonElement>("selection-button"),
  autoSite: byId<HTMLLabelElement>("auto-site"),
  autoSiteInput: byId<HTMLInputElement>("auto-site-input"),
  autoSiteName: byId<HTMLSpanElement>("auto-site-name"),
  autoSiteFull: byId<HTMLSpanElement>("auto-site-full"),
  runStatus: byId<HTMLParagraphElement>("run-status"),
  summaryOutput: byId<HTMLElement>("summary-output"),
  chat: byId<HTMLElement>("chat"),
  chatClear: byId<HTMLButtonElement>("chat-clear"),
  chatThread: byId<HTMLOListElement>("chat-thread"),
  chatStarters: byId<HTMLDivElement>("chat-starters"),
  chatForm: byId<HTMLFormElement>("chat-form"),
  chatInput: byId<HTMLTextAreaElement>("chat-input"),
  chatAsk: byId<HTMLButtonElement>("chat-ask"),
  engineSelect: byId<HTMLSelectElement>("engine-select"),
  engineHint: byId<HTMLSpanElement>("engine-hint"),
  serverSettings: byId<HTMLDivElement>("server-settings"),
  endpointInput: byId<HTMLInputElement>("endpoint-input"),
  modelInput: byId<HTMLInputElement>("model-input"),
  modelOptions: byId<HTMLDataListElement>("model-options"),
  apiKeyField: byId<HTMLLabelElement>("api-key-field"),
  apiKeyInput: byId<HTMLInputElement>("api-key-input"),
  apiKeyHint: byId<HTMLSpanElement>("api-key-hint"),
  maxWordsInput: byId<HTMLInputElement>("max-words-input"),
  summaryLanguageSelect: byId<HTMLSelectElement>("summary-language-select"),
  presetExamples: byId<HTMLDivElement>("preset-examples"),
  presetExampleChips: byId<HTMLDivElement>("preset-example-chips"),
  presetList: byId<HTMLOListElement>("preset-list"),
  addPresetButton: byId<HTMLButtonElement>("add-preset-button"),
  presetLimitHint: byId<HTMLSpanElement>("preset-limit-hint"),
  autoSummarizeInput: byId<HTMLInputElement>("auto-summarize-input"),
  autoSites: byId<HTMLDivElement>("auto-sites"),
  autoSitesMode: byId<HTMLSelectElement>("auto-sites-mode"),
  autoSitesEmpty: byId<HTMLParagraphElement>("auto-sites-empty"),
  autoSitesList: byId<HTMLUListElement>("auto-sites-list"),
  autoSiteNew: byId<HTMLInputElement>("auto-site-new"),
  addSiteButton: byId<HTMLButtonElement>("add-site-button"),
  autoSiteError: byId<HTMLSpanElement>("auto-site-error"),
  shortcutKeys: byId<HTMLElement>("shortcut-keys"),
  shortcutNone: byId<HTMLSpanElement>("shortcut-none"),
  shortcutHint: byId<HTMLSpanElement>("shortcut-hint"),
  testConnectionButton: byId<HTMLButtonElement>("test-connection-button"),
  saveSettingsButton: byId<HTMLButtonElement>("save-settings-button"),
  settingsStatus: byId<HTMLParagraphElement>("settings-status"),
  settingsFooter: byId<HTMLElement>("settings-footer"),
  reviewFooter: byId<HTMLElement>("review-footer"),
  reviewCopy: byId<HTMLParagraphElement>("review-copy"),
  reviewLink: byId<HTMLAnchorElement>("review-link"),
  reviewIssueLink: byId<HTMLAnchorElement>("review-issue-link"),
  reviewDismiss: byId<HTMLButtonElement>("review-dismiss"),
};

/** Whether this browser has a built-in model: decides the default engine and whether settings offer it. */
const hasBuiltIn = platform.builtInModel !== undefined;
let settings: Settings;
let status: EngineStatus | null = null;
/** Whether the engine can run, as the last probe said; it gates questions exactly as it gates Summarize. Off until the first probe, like the Summarize button. */
let engineReady = false;
/** A download the browser is running on its own is watched by asking again now and then. */
const DOWNLOAD_POLL_MS = 5_000;
let downloadPoll: ReturnType<typeof setTimeout> | undefined;
/** The download of the built-in model this panel is running, if any; effectiveStatus says when it shows. */
let download: DownloadState | null = null;
/** Counts probes, so a slow answer for earlier settings is dropped, never painted over a newer one. */
let probeSeq = 0;
/** Counts saves, so a slow answer to an earlier save never overwrites a newer one (the user's over a probe's model adoption). */
let settingsSeq = 0;
/** Local review-prompt state, loaded on init and kept current via broadcasts. */
let reviewState: ReviewPromptState | null = null;
/** Monotonic latch: once dismissed in this panel, an earlier in-flight reply or broadcast can never un-dismiss it. */
let reviewDismissed = false;
/** Counts review-prompt reads/updates so an older reply never overwrites a newer dismissal. */
let reviewSeq = 0;
/**
 * Counts changes of the probed engine (its kind, endpoint, or API key), so a
 * probe's answer for an earlier one is dropped and never read as the new
 * one's readiness. The model name does not change what a probe asks.
 */
let engineSeq = 0;

// ---- The watched tab ----------------------------------------------------------------

// Which port events apply and how they fold into the view is pure policy in
// tab-stream.ts; this module only paints.
let port: PlatformPort | null = null;
const stream = createTabStream();
/** Discards activations that resolve after a newer one began. */
let activationSeq = 0;
let view: RunView = emptyView();
/** The watched tab's selection length, which decides whether "Summarize selection" shows. */
const selection = createSelectionTracker();
/** Per tab, the question typed but not yet asked while another tab was on screen. */
const drafts = new Map<number, Draft>();
/** The tab and page the question box's draft belongs to. */
let draftPlace: DraftPlace | null = null;

/**
 * The question of the answer this panel asked to stop, until the background
 * confirms the stop ("answer-stopped"). The turn goes only then: a Stop that
 * crosses a finished answer stops nothing, and the answer stays.
 */
let stopRequested: string | null = null;

/**
 * Whether file:// pages may be read (Chrome's "Allow access to file URLs"),
 * for the words an unreadable page gets. Turning it on reloads the
 * extension, and this panel with it, so it is asked once.
 */
let fileAccess: boolean | undefined;

/** The watched tab's address, when known: an unreachable page that looks like a PDF is worded as one. */
let activeTabUrl: string | undefined;
/** The watched page's address as its content script reports it, or null without one: the quick switch and the paused note are about it. */
let watchedPageUrl: string | null = null;
/** Why the last typed site was not added, until the box changes or the mode does (siteErrorLine). */
let siteError: SiteError | null = null;
void platform.fileSchemeAccess().then(
  (allowed) => {
    fileAccess = allowed;
  },
  () => {},
);

// Auto-summarize policy lives in auto.ts (pure, tested); this only wires its
// effects to the panel: page and stored-state lookups via the background,
// and starting a run pinned to the qualified tab.
const autoRun = createAutoRun({
  enabled: () => {
    const shown = effectiveStatus(settings, status, download);
    return settings.autoSummarize && shown !== null && statusView(settings, shown, platform.name).summarizeEnabled;
  },
  getPage: async () => activePage(await platform.sendMessage({ type: "get-active-page" })),
  allowedOn: (page) => autoAllowedOn(page.url, settings.autoSites),
  hasState: async (page) => {
    const response = (await platform.sendMessage({
      type: "get-tab-state",
      tabId: page.tabId,
      url: page.url,
    })) as GetTabStateResponse;
    return response.state !== null;
  },
  start: (page) => startSummarize({ auto: true, tabId: page.tabId }),
  later: (callback, ms) => void setTimeout(callback, ms),
});

// The empty-state glyph markup lives in index.html; keep a pristine copy so the
// running state can reuse it (animated) and the placeholder can be restored.
const emptyStateTemplate = (() => {
  const node = el.summaryOutput.querySelector<HTMLElement>(".summary-empty");
  if (!node) {
    throw new Error("Missing .summary-empty template");
  }
  return node.cloneNode(true) as HTMLElement;
})();

/** The resting card's usual line, which the paused note stands in for. */
const EMPTY_GUIDANCE = emptyStateTemplate.querySelector("p")?.textContent ?? "";

/** The working card, or the resting one, whose line follows where auto mode runs (renderAutoSite). */
function emptyState(working: boolean): HTMLElement {
  return emptyCard(emptyStateTemplate, working ? { kind: "working" } : { kind: "resting", guidance: restingGuidance() });
}

/** The resting card's line: the paused note on a page auto mode leaves alone, otherwise the usual guidance. */
function restingGuidance(): string {
  return pausedNote(settings, watchedPageUrl) ?? EMPTY_GUIDANCE;
}

void init();

async function init(): Promise<void> {
  const response = (await platform.sendMessage({ type: "get-settings" })) as GetSettingsResponse;
  settings = response.settings;

  for (const kind of availableEngines(hasBuiltIn)) {
    const option = document.createElement("option");
    option.value = kind;
    option.textContent = ENGINE_LABELS[kind];
    el.engineSelect.append(option);
  }
  for (const { value, label } of summaryLanguageOptions()) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    if (value) {
      // Each name is in its own language; saying so lets a screen reader pronounce it.
      option.lang = value;
    }
    el.summaryLanguageSelect.append(option);
  }
  buildPresetExamples();
  for (const [mode, label] of Object.entries(AUTO_SITES_MODE_LABELS)) {
    const option = document.createElement("option");
    option.value = mode;
    option.textContent = label;
    el.autoSitesMode.append(option);
  }
  el.autoSiteFull.textContent = QUICK_SWITCH_FULL;
  // The site name is cut to the line's width: cut again when the panel is resized or the fonts arrive.
  let lineWidth = 0;
  const line = el.autoSite.parentElement;
  if (line) {
    new ResizeObserver(() => {
      if (line.clientWidth !== lineWidth) {
        lineWidth = line.clientWidth;
        renderAutoSite();
      }
    }).observe(line);
  }
  void document.fonts.ready.then(() => renderAutoSite());
  void refreshShortcut();
  renderFootersInit();
  void refreshReviewPrompt();
  syncSettingsForm();
  renderFormatMenu();
  buildChatControls();

  wireEvents();
  window.addEventListener("focus", () => {
    void refreshSettings();
    // Changed in the browser's shortcut settings, in another tab.
    void refreshShortcut();
    void refreshReviewPrompt();
  });
  platform.onActiveTabChanged(() => void activate());
  // SPA navigations come from the content script, not the tabs API.
  platform.onMessage((message, senderTabId) => {
    const type = (message as { type?: string })?.type;
    if (type === "page-changed") {
      void activate();
    } else if (type === "selection-changed") {
      // Every tab's content script tells; only the watched tab's applies.
      if (selection.notice(senderTabId, (message as SelectionChangedNotice).chars)) {
        renderSelectionButton();
      }
    } else if (type === "settings-changed") {
      // Saved here or in another window's panel: this panel follows what is stored.
      void refreshSettings();
    } else if (type === "review-prompt-changed") {
      reviewSeq++;
      const incoming = (message as ReviewPromptChangedNotice).state;
      reviewState = reviewDismissed ? { ...incoming, dismissed: true } : incoming;
      renderReviewFooter();
    }
    return undefined;
  });
  // Show the active tab's state right away; the (slower) engine probe follows
  // and unlocks auto mode.
  await activate();
  await probeAndRender();
}

/**
 * Points the panel at the active tab: watch it over the port (the background
 * answers with a state snapshot, then streams that tab's run events) and let
 * auto mode evaluate the page. Tabs whose page the extension cannot see
 * (browser-internal) are still watched by id so a stale summary never
 * lingers on screen.
 */
async function activate(): Promise<void> {
  const seq = ++activationSeq;
  const pageInfo = activePage(await platform.sendMessage({ type: "get-active-page" }));
  let tabId = pageInfo?.tabId;
  let tabUrl = pageInfo?.url;
  if (tabId === undefined) {
    // No content script answered: the browser's address for the tab, when it shows it.
    const tab = await platform.getActiveTab();
    tabId = tab?.id;
    tabUrl = tab?.url;
  }
  if (seq !== activationSeq) {
    return;
  }
  activeTabUrl = tabUrl;
  watchedPageUrl = pageInfo?.url ?? null;
  renderAutoSite();
  // Each tab keeps its own draft: a question typed about one page never
  // follows the panel to another tab or another page.
  const page = pageInfo ? (pageKey(pageInfo.url) ?? pageInfo.url) : null;
  const moved = switchDraft(drafts, draftPlace, tabId === undefined ? null : { tabId, page }, el.chatInput.value);
  el.chatInput.value = moved.text;
  draftPlace = moved.place;
  const asked = selection.watch(tabId ?? null);
  renderSelectionButton();
  if (tabId === undefined) {
    stream.clear();
    renderTabState(null);
    return;
  }
  // Asked once here; the tab's notices keep it current from now on.
  const selectionTab = tabId;
  void platform.sendMessage({ type: "get-selection-length", tabId: selectionTab }).then(
    (response) => {
      if (selection.answer(asked, (response as SelectionLengthResponse | undefined)?.chars ?? 0)) {
        renderSelectionButton();
      }
    },
    () => {},
  );
  const command: SummarizeCommand = { type: "watch", tabId, watchId: stream.beginWatch(tabId) };
  if (pageInfo) {
    command.url = pageInfo.url;
  }
  ensurePort().postMessage(command);
  autoRun.trigger();
}

/**
 * The active page from a get-active-page reply. A background that is still
 * starting (just installed or restarted) can answer with nothing at all;
 * that reads as "no page", not as an error.
 */
function activePage(response: unknown): GetActivePageResponse["page"] {
  return (response as GetActivePageResponse | undefined)?.page ?? null;
}

function ensurePort(): PlatformPort {
  if (port) {
    return port;
  }
  const opened = platform.connect(SUMMARIZE_PORT);
  port = opened;
  opened.onMessage(handlePortEvent);
  opened.onDisconnect(() => {
    // The background restarted; reconnect and re-sync on the next activation.
    if (port === opened) {
      port = null;
      void activate();
    }
  });
  return opened;
}

function handlePortEvent(message: unknown): void {
  const event = message as SummarizePortEvent;
  const classified = stream.classify(event);
  if (classified === "snapshot" && event.type === "tab-state") {
    renderTabState(event.state);
  } else if (classified === "run-event" && event.type === "tab-event") {
    handleRunEvent(event.event);
  }
}

function wireEvents(): void {
  el.settingsToggle.addEventListener("click", () => {
    const showSettings = el.settingsView.hidden;
    el.settingsView.hidden = !showSettings;
    el.summaryView.hidden = showSettings;
    el.settingsToggle.setAttribute("aria-expanded", String(showSettings));
    if (showSettings) {
      syncSettingsForm();
      showSettingsStatus("", "muted");
      void refreshShortcut();
    }
  });

  el.formatSelect.addEventListener("change", () => {
    void updateSettings({ format: el.formatSelect.value as Settings["format"] });
  });

  // The switch applies instantly, like the format select; the header label
  // flips between Ready and Auto, and enabling it summarizes right away.
  // The in-memory state changes synchronously so an auto evaluation whose
  // page lookup is still pending sees the new state at once; persisting
  // follows behind.
  el.autoSummarizeInput.addEventListener("change", () => {
    settings = { ...settings, autoSummarize: el.autoSummarizeInput.checked };
    renderStatus();
    renderAutoSites();
    renderAutoSite();
    autoRun.trigger();
    void updateSettings({ autoSummarize: settings.autoSummarize });
  });

  // The quick switch turns auto mode on or off for the page's site at once.
  // Turning it on summarizes the page now, as turning auto mode on does.
  el.autoSiteInput.addEventListener("change", () => {
    const shown = quickSwitch(settings, watchedPageUrl);
    if (shown && !shown.full) {
      void editSites(quickSwitchEdit(shown, el.autoSiteInput.checked));
    } else {
      renderAutoSite();
    }
  });

  // The site list applies at once too, never through Save.
  el.autoSitesMode.addEventListener("change", () => {
    // An add error was about the list this switches away from.
    siteError = null;
    void editSites({ kind: "mode", mode: el.autoSitesMode.value as AutoSitesMode });
  });
  el.addSiteButton.addEventListener("click", () => addSite());
  el.autoSiteNew.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addSite();
    }
  });
  el.autoSiteNew.addEventListener("input", () => {
    siteError = null;
    renderSiteError();
  });

  // Applies at once, like the auto switch, through the update merge, so
  // another window's panel changing other settings meanwhile is kept. The
  // built-in model is asked again whether it can write the new language.
  el.summaryLanguageSelect.addEventListener("change", () => {
    void updateSettings({ summaryLanguage: el.summaryLanguageSelect.value }).then(() => {
      if (!isServerEngine(settings.engine)) {
        void probeAndRender();
      }
    });
  });

  el.engineSelect.addEventListener("change", () => {
    const engine = el.engineSelect.value as EngineKind;
    el.endpointInput.value = DEFAULT_ENDPOINTS[engine];
    el.modelInput.value = "";
    // A key belongs to the server it was issued by; never carry it to another.
    el.apiKeyInput.value = "";
    setModelOptions([]);
    renderEngineFields(engine);
  });

  el.addPresetButton.addEventListener("click", () => {
    presetDrafts = addPreset(presetDrafts, crypto.randomUUID());
    renderPresets();
    focusPresetField(presetDrafts.length - 1, "name");
  });

  el.testConnectionButton.addEventListener("click", () => void testConnection());
  el.saveSettingsButton.addEventListener("click", () => void saveFromForm());

  el.summarizeButton.addEventListener("click", () => {
    if (view.running) {
      stopSummarize();
    } else {
      startSummarize();
    }
  });
  el.selectionButton.addEventListener("click", () => {
    if (!view.running) {
      // The button goes while the run is on; Summarize (now Stop) takes the focus it had.
      const focused = document.activeElement === el.selectionButton;
      startSummarize({ selection: true });
      if (focused) {
        el.summarizeButton.focus();
      }
    }
  });

  el.chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (answering(view)) {
      stopAnswer();
    } else {
      ask(el.chatInput.value, { fromBox: true });
    }
  });
  el.chatInput.addEventListener("keydown", (event) => {
    if (submitsOnKey(event)) {
      event.preventDefault();
      if (!answering(view)) {
        ask(el.chatInput.value, { fromBox: true });
      }
    }
  });
  el.chatClear.addEventListener("click", () => clearChat());
  el.reviewLink.addEventListener("click", () => dismissReview());
  el.reviewDismiss.addEventListener("click", () => dismissReview());
}

// ---- Settings form ------------------------------------------------------------------

function syncSettingsForm(): void {
  el.engineSelect.value = settings.engine;
  el.endpointInput.value = settings.endpoint;
  el.modelInput.value = settings.model;
  el.apiKeyInput.value = settings.apiKey;
  el.maxWordsInput.value = String(settings.maxWords);
  el.summaryLanguageSelect.value = settings.summaryLanguage;
  el.autoSummarizeInput.checked = settings.autoSummarize;
  renderAutoSites();
  // Unsaved preset edits are dropped with the rest of the form's.
  presetDrafts = settings.presets.map((preset) => ({ ...preset }));
  presetErrorsShown = false;
  renderPresets();
  setModelOptions(status?.state === "ok" && isServerEngine(settings.engine) ? status.models : []);
  renderEngineFields(settings.engine);
}

/** The address, model name, and key belong to a server; the built-in model has a note instead. */
function renderEngineFields(engine: EngineKind): void {
  const server = isServerEngine(engine);
  el.serverSettings.hidden = !server;
  el.engineHint.hidden = server;
  el.apiKeyField.hidden = !acceptsApiKey(engine);
  el.apiKeyHint.textContent =
    engine === "omlx"
      ? "oMLX requires one: copy it from oMLX’s settings. Kept on this device and sent only to the endpoint above."
      : "Only if the server requires one. Kept on this device and sent only to the endpoint above.";
  el.testConnectionButton.textContent = server ? "Test connection" : "Check model";
}

function settingsFromForm(): Settings {
  return normalizeSettings(
    {
      engine: el.engineSelect.value,
      endpoint: el.endpointInput.value.trim(),
      model: el.modelInput.value.trim(),
      apiKey: el.apiKeyInput.value.trim(),
      format: el.formatSelect.value,
      presets: presetsToSave(presetDrafts),
      maxWords: Number(el.maxWordsInput.value),
      autoSummarize: el.autoSummarizeInput.checked,
      // Not the form's: the site list applies at once, and Save never writes it.
      autoSites: settings.autoSites,
      summaryLanguage: el.summaryLanguageSelect.value,
    },
    defaultSettings(hasBuiltIn),
  );
}

/** The endpoint matters only for a server engine, and then it must be local. */
function endpointAcceptable(): boolean {
  return !isServerEngine(el.engineSelect.value as EngineKind) || isLocalEndpoint(el.endpointInput.value.trim());
}

async function testConnection(): Promise<void> {
  if (!endpointAcceptable()) {
    showSettingsStatus("Endpoint must be a localhost URL (http://localhost or http://127.0.0.1).", "error");
    return;
  }
  const candidate = settingsFromForm();
  const server = isServerEngine(candidate.engine);
  showSettingsStatus(server ? "Connecting…" : "Checking…", "muted");
  el.testConnectionButton.disabled = true;
  try {
    const { status: probed } = (await platform.sendMessage({
      type: "probe-engine",
      settings: candidate,
    })) as ProbeEngineResponse;
    if (probed.state === "ok" && !server) {
      showSettingsStatus(describeStatusShort(probed, candidate.engine), "ok");
    } else if (probed.state === "ok") {
      setModelOptions(probed.models);
      if (!el.modelInput.value.trim() && probed.models[0]) {
        el.modelInput.value = probed.models[0];
      }
      const count = probed.models.length;
      showSettingsStatus(
        count > 0 ? `Connected. ${count} model${count === 1 ? "" : "s"} available.` : "Connected, but the server lists no models.",
        count > 0 ? "ok" : "error",
      );
    } else {
      showSettingsStatus(describeStatusShort(probed, candidate.engine), "error");
    }
  } finally {
    el.testConnectionButton.disabled = false;
  }
}

async function saveFromForm(): Promise<void> {
  if (!endpointAcceptable()) {
    showSettingsStatus("Endpoint must be a localhost URL (http://localhost or http://127.0.0.1).", "error");
    return;
  }
  const errors = presetErrors(presetDrafts);
  if (hasPresetErrors(errors)) {
    presetErrorsShown = true;
    renderPresetErrors();
    showSettingsStatus(PRESETS_INVALID_MESSAGE, "error");
    const first = firstInvalidField(errors);
    if (first) {
      focusPresetField(first.row, first.field);
    }
    return;
  }
  // A deleted preset that was the menu's choice falls back to bullet points in normalization.
  await saveSettings(settingsFromForm());
  closeSettings();
  // The probe re-evaluates auto mode, so enabling the switch takes effect
  // immediately instead of waiting for the next navigation.
  await probeAndRender();
}

function closeSettings(): void {
  el.settingsView.hidden = true;
  el.summaryView.hidden = false;
  el.settingsToggle.setAttribute("aria-expanded", "false");
  // The focused Save button was just hidden; focus returns to the control that opened settings.
  if (document.activeElement === document.body || el.settingsView.contains(document.activeElement)) {
    el.settingsToggle.focus();
  }
}

/**
 * Applied at once, so a save that follows builds on this one; the
 * background's normalized answer then replaces it, unless a newer save has
 * taken over meanwhile, in which case this answer is stale and dropped.
 */
async function saveSettings(next: Settings): Promise<void> {
  if (next.engine !== settings.engine || next.endpoint !== settings.endpoint || next.apiKey !== settings.apiKey) {
    // Whatever was probed is another engine's readiness; the probe that
    // follows the save establishes the new one's.
    engineSeq += 1;
    status = null;
  }
  settings = next;
  renderFormatMenu();
  const seq = ++settingsSeq;
  // Only the form's own fields: the format, auto switch, and summary
  // language apply at once (update-settings) and may have just been changed
  // in another window, which a whole-settings save would undo.
  const response = (await platform.sendMessage({ type: "update-settings", changes: formChanges(next) })) as GetSettingsResponse;
  if (seq !== settingsSeq) {
    return;
  }
  settings = response.settings;
  renderFormatMenu();
}

/**
 * Changes only the given fields: applied here at once, and over the stored
 * settings in the background, so this panel's copy of the other fields
 * (which another window's panel may have changed since) is never written.
 */
async function updateSettings(changes: Partial<Settings>, when?: Partial<Pick<Settings, "engine" | "endpoint" | "model">>): Promise<void> {
  settings = { ...settings, ...changes };
  renderFormatMenu();
  const seq = ++settingsSeq;
  const response = (await platform.sendMessage(when ? { type: "update-settings", changes, when } : { type: "update-settings", changes })) as GetSettingsResponse;
  if (seq !== settingsSeq) {
    return;
  }
  adoptStoredSettings(response.settings);
}

/**
 * Takes the settings as stored, which another window's panel may have
 * changed: the menu and the auto switch follow them, the engine is probed
 * again if it changed, and an open settings form keeps the reader's edits.
 */
function adoptStoredSettings(stored: Settings): void {
  const engineChanged = stored.engine !== settings.engine || stored.endpoint !== settings.endpoint || stored.apiKey !== settings.apiKey || stored.model !== settings.model;
  // Whether the built-in model can write the summary language is part of its status.
  const languageChanged = stored.summaryLanguage !== settings.summaryLanguage && !isServerEngine(stored.engine);
  settings = stored;
  renderFormatMenu();
  // Like the auto switch, the language select applies at once, so it follows what is stored even while the form is open.
  el.autoSummarizeInput.checked = settings.autoSummarize;
  el.summaryLanguageSelect.value = settings.summaryLanguage;
  renderAutoSites();
  renderAutoSite();
  if (el.settingsView.hidden) {
    syncSettingsForm();
  }
  if (engineChanged) {
    engineSeq += 1;
    status = null;
    void probeAndRender();
  } else if (languageChanged) {
    void probeAndRender();
  } else {
    renderStatus();
  }
}

/** Picks up settings saved from another window's panel when this one is used again. */
async function refreshSettings(): Promise<void> {
  const seq = settingsSeq;
  const response = (await platform.sendMessage({ type: "get-settings" })) as GetSettingsResponse | undefined;
  if (!response || seq !== settingsSeq) {
    // A save from this panel started meanwhile; its answer is newer.
    return;
  }
  adoptStoredSettings(response.settings);
}

/** The format menu: the built-in formats, then a group of the reader's presets (none when there are none). */
function renderFormatMenu(): void {
  const menu = formatMenu(settings.presets);
  const option = ({ value, label }: { value: string; label: string }): HTMLOptionElement => {
    const node = document.createElement("option");
    node.value = value;
    node.textContent = label;
    return node;
  };
  const children: HTMLElement[] = menu.builtIns.map(option);
  if (menu.presets.length > 0) {
    const group = document.createElement("optgroup");
    group.label = PRESETS_GROUP_LABEL;
    group.append(...menu.presets.map(option));
    children.push(group);
  }
  el.formatSelect.replaceChildren(...children);
  el.formatSelect.value = settings.format;
}

// ---- Presets ------------------------------------------------------------------------

// Which rows show, how they move, and what blocks a save are pure policy in
// presets-view.ts; this only paints the rows and wires their controls. The
// rows edit drafts, which reach settings only through Save.

/** The presets as the form holds them, until Save. */
let presetDrafts: PresetDraft[] = [];
/** Whether a blocked save has marked the unfinished fields; they then update as the user types. */
let presetErrorsShown = false;
/** Gives each row's fields stable ids for their error messages. */
let presetRowSeq = 0;

function buildPresetExamples(): void {
  el.presetExampleChips.replaceChildren(
    ...EXAMPLE_PRESETS.map((example) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chip";
      button.textContent = example.name;
      button.title = example.instructions;
      button.setAttribute("aria-label", `Add the “${example.name}” example preset`);
      button.addEventListener("click", () => {
        presetDrafts = addPreset(presetDrafts, crypto.randomUUID(), example);
        renderPresets();
        focusPresetField(presetDrafts.length - 1, "name");
      });
      return button;
    }),
  );
}

function renderPresets(): void {
  el.presetExamples.hidden = !examplesVisible(presetDrafts);
  el.presetList.hidden = presetDrafts.length === 0;
  el.presetList.replaceChildren(...presetDrafts.map((draft, index) => presetRow(draft, index)));
  const canAdd = canAddPreset(presetDrafts);
  el.addPresetButton.disabled = !canAdd;
  el.presetLimitHint.hidden = canAdd;
  el.presetLimitHint.textContent = PRESET_LIMIT_HINT;
  renderPresetErrors();
}

function presetRow(draft: PresetDraft, index: number): HTMLLIElement {
  const rowId = `preset-${++presetRowSeq}`;
  const row = document.createElement("li");
  row.className = "preset";
  row.setAttribute("role", "group");

  const head = document.createElement("div");
  head.className = "preset-head";
  const title = document.createElement("span");
  title.className = "field-label";
  title.textContent = `Preset ${index + 1}`;
  const actions = document.createElement("div");
  actions.className = "preset-actions";
  const up = moveButton(index, "up");
  const down = moveButton(index, "down");
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "link-button";
  remove.dataset["action"] = "delete";
  remove.textContent = "Delete";
  remove.addEventListener("click", () => {
    presetDrafts = deletePreset(presetDrafts, index);
    renderPresets();
    const target = focusAfterDelete(index, presetDrafts.length);
    if (target === "add") {
      el.addPresetButton.focus();
    } else {
      presetRowAt(target.row)?.querySelector<HTMLButtonElement>('[data-action="delete"]')?.focus();
    }
  });
  actions.append(up, down, remove);
  head.append(title, actions);

  const name = document.createElement("input");
  name.type = "text";
  name.maxLength = MAX_PRESET_NAME;
  name.value = draft.name;
  name.placeholder = "Shown in the Format menu";
  name.spellcheck = false;
  name.dataset["field"] = "name";
  const instructions = document.createElement("textarea");
  instructions.rows = 3;
  instructions.maxLength = MAX_PRESET_INSTRUCTIONS;
  instructions.value = draft.instructions;
  instructions.placeholder = "What the summary should be like: a tone, a reader, a shape.";
  instructions.dataset["field"] = "instructions";

  const labelRow = (): void => {
    const labels = presetLabels(draft, index);
    row.setAttribute("aria-label", labels.group);
    up.setAttribute("aria-label", labels.up);
    down.setAttribute("aria-label", labels.down);
    remove.setAttribute("aria-label", labels.remove);
  };
  name.addEventListener("input", () => {
    draft.name = name.value;
    labelRow();
    if (presetErrorsShown) {
      renderPresetErrors();
    }
  });
  instructions.addEventListener("input", () => {
    draft.instructions = instructions.value;
    if (presetErrorsShown) {
      renderPresetErrors();
    }
  });
  labelRow();

  row.append(head, presetField("Name", name, `${rowId}-name-error`), presetField("Instructions", instructions, `${rowId}-instructions-error`));
  return row;
}

function presetField(label: string, control: HTMLInputElement | HTMLTextAreaElement, errorId: string): HTMLLabelElement {
  const field = document.createElement("label");
  field.className = "field";
  const caption = document.createElement("span");
  caption.className = "field-label";
  caption.textContent = label;
  const error = document.createElement("span");
  error.className = "field-error";
  error.id = errorId;
  error.hidden = true;
  control.setAttribute("aria-describedby", errorId);
  field.append(caption, control, error);
  return field;
}

function moveButton(index: number, direction: MoveDirection): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-button";
  button.dataset["action"] = direction;
  button.title = direction === "up" ? "Move up" : "Move down";
  button.disabled = !canMove(index, presetDrafts.length, direction);
  // A chevron pointing the way the preset moves.
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", direction === "up" ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  button.append(svg);
  button.addEventListener("click", () => {
    const to = direction === "up" ? index - 1 : index + 1;
    presetDrafts = movePreset(presetDrafts, index, direction);
    renderPresets();
    const focus = focusAfterMove(to, presetDrafts.length, direction);
    presetRowAt(to)?.querySelector<HTMLButtonElement>(`[data-action="${focus}"]`)?.focus();
  });
  return button;
}

/** Marks the unfinished fields once a save was blocked; clears each as it is fixed. */
function renderPresetErrors(): void {
  const errors = presetErrorsShown ? presetErrors(presetDrafts) : [];
  for (const [index, row] of [...el.presetList.children].entries()) {
    for (const field of ["name", "instructions"] as const) {
      const control = row.querySelector<HTMLElement>(`[data-field="${field}"]`);
      const message = control?.parentElement?.querySelector<HTMLElement>(".field-error");
      const text = errors[index]?.[field];
      if (!control || !message) {
        continue;
      }
      if (text === undefined) {
        control.removeAttribute("aria-invalid");
      } else {
        control.setAttribute("aria-invalid", "true");
      }
      message.hidden = text === undefined;
      message.textContent = text ?? "";
    }
  }
  if (presetErrorsShown && !hasPresetErrors(errors)) {
    // Every error is fixed: the next preset added starts clean, not marked invalid before it is typed.
    presetErrorsShown = false;
    if (el.settingsStatus.textContent === PRESETS_INVALID_MESSAGE) {
      showSettingsStatus("", "muted");
    }
  }
}

function presetRowAt(index: number): HTMLElement | null {
  return el.presetList.children.item(index) as HTMLElement | null;
}

function focusPresetField(index: number, field: "name" | "instructions"): void {
  presetRowAt(index)?.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus();
}

// ---- Where auto mode runs, and the shortcut ----------------------------------------

// What the switch, the note, and the list say is pure policy in
// auto-sites-view.ts (the rules in lib/settings.ts); this only paints them and
// sends the edits, which the background applies over the stored list.

/** The quick switch for the watched page, and the paused note in its resting card. */
function renderAutoSite(): void {
  const shown = quickSwitch(settings, watchedPageUrl);
  el.autoSite.hidden = !quickSwitchShown(shown, { runStatus: !el.runStatus.hidden, selection: !el.selectionButton.hidden });
  if (shown) {
    el.autoSiteInput.checked = shown.checked;
    // A full list cannot take the site: the switch says so rather than snapping back.
    el.autoSiteInput.disabled = shown.full;
    el.autoSiteFull.hidden = !shown.full;
    // The words shown may be cut; the switch's name is the whole label.
    el.autoSiteInput.setAttribute("aria-label", shown.label);
    // A long site name is cut from its start; the whole of it (in ASCII too), and why a full list stops the switch, is here.
    el.autoSite.title = shown.title;
    fitSiteName(shown.display);
  }
  repaintGuidance(el.summaryOutput, restingGuidance());
}

/** Shows the site whole, or cut from its start to the room the line leaves it (measured on the line itself). */
function fitSiteName(site: string): void {
  const name = el.autoSiteName;
  const box = name.parentElement;
  if (!box || el.autoSite.hidden) {
    name.textContent = site;
    return;
  }
  name.textContent = fitFromStart(site, (shown) => {
    name.textContent = shown;
    return box.scrollWidth <= box.clientWidth;
  });
}

/** The site list in settings, shown while auto mode is on; it follows what is stored even while the form is open. */
function renderAutoSites(): void {
  el.autoSites.hidden = !el.autoSummarizeInput.checked;
  const { mode } = settings.autoSites;
  el.autoSitesMode.value = mode;
  // Each mode keeps its own list; the one shown is the mode's.
  const sites = activeSites(settings.autoSites);
  el.autoSitesEmpty.hidden = sites.length > 0;
  el.autoSitesEmpty.textContent = emptySitesText(mode);
  el.autoSitesList.hidden = sites.length === 0;
  // A rebuild (the stored list arriving) keeps focus on the same site's Remove.
  const focused = el.autoSitesList.contains(document.activeElement) ? document.activeElement?.closest<HTMLElement>(".site-row")?.dataset["site"] : undefined;
  el.autoSitesList.replaceChildren(...shownSites(sites).map((site, index) => siteRow(mode, site, index)));
  if (focused !== undefined) {
    el.autoSitesList.querySelector<HTMLElement>(`.site-row[data-site="${CSS.escape(focused)}"] button`)?.focus();
  }
  const canAdd = canAddSite(settings.autoSites);
  if (!canAdd && document.activeElement === el.autoSiteNew) {
    // Disabling the focused box would drop focus to the page; the mode select is the nearest control that stays.
    el.autoSitesMode.focus();
  }
  el.addSiteButton.disabled = !canAdd;
  el.autoSiteNew.disabled = !canAdd;
  renderSiteError();
}

function siteRow(list: AutoSitesMode, site: string, index: number): HTMLLIElement {
  const row = document.createElement("li");
  row.className = "site-row";
  row.dataset["site"] = site;
  const name = document.createElement("span");
  name.className = "site-name";
  name.textContent = displaySite(site);
  const title = siteTitle(site);
  if (title !== name.textContent) {
    name.title = title;
  }
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "link-button";
  remove.textContent = "Remove";
  remove.setAttribute("aria-label", removeSiteLabel(site));
  remove.addEventListener("click", () => {
    void editSites({ kind: "remove", list, site });
    // Focus moves to the row that took this one's place, or to the box when none is left.
    const next = el.autoSitesList.children.item(Math.min(index, el.autoSitesList.children.length - 1));
    const target = next?.querySelector<HTMLButtonElement>("button") ?? el.autoSiteNew;
    target.focus();
  });
  row.append(name, remove);
  return row;
}

function addSite(): void {
  const checked = newSite(settings.autoSites, el.autoSiteNew.value);
  if (!checked.ok) {
    siteError = { text: checked.error, list: settings.autoSites.mode };
    renderSiteError();
    el.autoSiteNew.focus();
    return;
  }
  el.autoSiteNew.value = "";
  // The edit shows at once (the list is rendered before this returns).
  void editSites({ kind: "add", list: settings.autoSites.mode, site: checked.site });
  if (focusAfterAdd(settings.autoSites) === "box") {
    el.autoSiteNew.focus();
  } else {
    // The add filled the list and disabled the box: focus goes to the new site's Remove.
    el.autoSitesList.querySelector<HTMLElement>(`.site-row[data-site="${CSS.escape(checked.site)}"] button`)?.focus();
  }
}

/** The line under the box: why a typed site was not added (red), the limit (muted), or nothing (siteErrorLine). */
function renderSiteError(): void {
  siteError = keptSiteError(siteError, settings.autoSites);
  const line = siteErrorLine(siteError, settings.autoSites);
  el.autoSiteError.hidden = line === null;
  el.autoSiteError.textContent = line?.text ?? "";
  el.autoSiteError.dataset["tone"] = line?.muted ? "muted" : "";
  if (line === null || line.muted) {
    el.autoSiteNew.removeAttribute("aria-invalid");
  } else {
    el.autoSiteNew.setAttribute("aria-invalid", "true");
  }
}

/**
 * Applies a change to the auto sites here at once, and in the background
 * over the stored lists, so another window's panel's edits meanwhile are
 * kept; the stored answer then replaces this panel's copy, and only then
 * does auto mode look at the page again (applySiteEdit).
 */
function editSites(edit: AutoSitesEdit): Promise<void> {
  return applySiteEdit(edit, {
    apply: (change) => {
      settings = { ...settings, autoSites: editAutoSites(settings.autoSites, change) };
      renderAutoSites();
      renderAutoSite();
    },
    send: async (change) => {
      const seq = ++settingsSeq;
      const response = (await platform.sendMessage({ type: "update-settings", changes: {}, autoSites: change })) as GetSettingsResponse;
      return seq === settingsSeq ? response.settings : null;
    },
    adopt: adoptStoredSettings,
    trigger: () => autoRun.trigger(),
  }).catch(() => {
    // The background did not answer (it restarts on the next message); the next settings change resyncs.
  });
}

/** The shortcut as the browser has it now; the reader may have changed it in the browser's settings. */
async function refreshShortcut(): Promise<void> {
  let shortcut = "";
  try {
    shortcut = await platform.commandShortcut(COMMAND_SUMMARIZE_PAGE);
  } catch {
    // Unknown reads as none set, with where to set one.
  }
  const shown = shortcutView(shortcut, platform.name);
  el.shortcutKeys.hidden = shown.keys === null;
  el.shortcutKeys.textContent = shown.keys ?? "";
  el.shortcutNone.hidden = shown.keys !== null;
  const address = document.createElement("span");
  address.className = "shortcut-address";
  address.textContent = shown.address;
  el.shortcutHint.replaceChildren(shown.lead, address, shown.tail);
}

function setModelOptions(models: string[]): void {
  el.modelOptions.replaceChildren(
    ...models.map((model) => {
      const option = document.createElement("option");
      option.value = model;
      return option;
    }),
  );
}

function showSettingsStatus(text: string, tone: "muted" | "ok" | "error"): void {
  el.settingsStatus.hidden = text.length === 0;
  el.settingsStatus.textContent = text;
  el.settingsStatus.dataset["tone"] = tone === "muted" ? "" : tone;
}

// ---- Engine status ------------------------------------------------------------------

async function probeAndRender(): Promise<void> {
  clearTimeout(downloadPoll);
  if (download && "failed" in download) {
    // Asking again is how a failed download is dismissed.
    download = null;
  }
  const seq = ++probeSeq;
  const engineAtProbe = engineSeq;
  status = null;
  renderStatus();
  const { status: probed } = (await platform.sendMessage({
    type: "probe-engine",
    settings,
  })) as ProbeEngineResponse;
  if (seq !== probeSeq || engineSeq !== engineAtProbe) {
    // Superseded: by a newer probe, or by a save of another engine (whose
    // own probe follows). This answer describes an engine no longer selected.
    return;
  }
  status = probed;

  // First run convenience: adopt the server's first model when none is chosen.
  if (probed.state === "ok" && isServerEngine(settings.engine) && !settings.model && probed.models[0]) {
    // Only if the stored engine is still the one probed and still has no model: another window may have switched it or chosen one.
    await updateSettings({ model: probed.models[0] }, { engine: settings.engine, endpoint: settings.endpoint, model: "" });
    if (seq !== probeSeq || engineSeq !== engineAtProbe) {
      return;
    }
  }

  renderStatus();
  if (probed.state === "downloading" && !download) {
    downloadPoll = setTimeout(() => void probeAndRender(), DOWNLOAD_POLL_MS);
  }
  // Every accepted probe may have unlocked auto mode: a server came up, or a
  // download (this panel's, or one watched by the poll) finished.
  autoRun.trigger();
}

/**
 * Fetches the browser's built-in model. Chrome starts the download only from
 * a page the user just interacted with, so it happens here, on the banner's
 * button, and not in the background; the session it yields is thrown away,
 * the download is the point. Progress is painted into the status as it comes.
 */
async function downloadModel(): Promise<void> {
  const model = platform.builtInModel;
  if (!model || (download && "progress" in download)) {
    return;
  }
  clearTimeout(downloadPoll);
  download = { progress: 0 };
  renderStatus();
  try {
    const session = await model.create({
      onProgress: (fraction) => {
        download = { progress: fraction };
        renderStatus();
      },
    });
    session.destroy();
  } catch (error) {
    download = { failed: error instanceof Error ? error.message : String(error) };
    renderStatus();
    return;
  }
  download = null;
  await probeAndRender();
}

function renderStatus(): void {
  const shown = effectiveStatus(settings, status, download);
  if (!shown) {
    // Probing: the banner and the button keep their last state until the answer.
    el.statusDot.dataset["state"] = "probing";
    el.statusText.textContent = "Checking";
    el.statusNoteAnnounce.textContent = "";
    return;
  }
  const header = statusView(settings, shown, platform.name);
  el.statusDot.dataset["state"] = header.dot;
  el.statusText.textContent = header.label;
  el.statusNote.textContent = header.note ?? "";
  el.statusNote.hidden = header.note === undefined;
  el.statusNoteAnnounce.textContent = header.note === undefined ? "" : ` ${header.note}`;
  el.summarizeButton.disabled = !header.summarizeEnabled;
  engineReady = header.summarizeEnabled;
  renderSelectionButton();
  renderChatControls();

  const banner = el.statusBanner;
  banner.replaceChildren();
  delete banner.dataset["tone"];
  if (!header.banner) {
    banner.hidden = true;
    return;
  }

  banner.hidden = false;
  banner.dataset["tone"] = header.banner.tone;
  const title = document.createElement("p");
  title.className = "banner-title";
  title.textContent = header.banner.title;
  banner.append(title);

  for (const block of header.banner.blocks) {
    if (block.kind === "p") {
      const p = document.createElement("p");
      p.textContent = block.text;
      banner.append(p);
    } else {
      const list = document.createElement("ol");
      for (const step of block.steps) {
        const item = document.createElement("li");
        item.append(step.text);
        if (step.command) {
          const code = document.createElement("code");
          code.textContent = step.command;
          item.append(code);
        }
        list.append(item);
      }
      banner.append(list);
    }
  }

  if (header.banner.showRetry || header.banner.showDownload) {
    const actions = document.createElement("div");
    actions.className = "banner-actions";
    if (header.banner.showDownload) {
      const fetch = document.createElement("button");
      fetch.type = "button";
      fetch.className = "primary";
      fetch.textContent = "Download model";
      fetch.addEventListener("click", () => void downloadModel());
      actions.append(fetch);
    }
    if (header.banner.showRetry) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Check again";
      retry.addEventListener("click", () => void probeAndRender());
      actions.append(retry);
    }
    banner.append(actions);
  }
}

// ---- Summarize ----------------------------------------------------------------------

function startSummarize({ auto = false, tabId, selection: ofSelection = false }: { auto?: boolean; tabId?: number; selection?: boolean } = {}): void {
  const target = tabId ?? stream.watchedTabId();
  if (target === null || target === undefined) {
    return;
  }
  // A manual run records the page key too, so auto mode does not immediately
  // re-summarize the page the user just summarized by hand.
  if (!auto) {
    autoRun.noteManualRun(
      platform.sendMessage({ type: "get-active-page" }).then(activePage),
    );
  }
  // Auto runs pin the tab they qualified; show the working state only when it
  // is still the tab on screen (the events are filtered the same way).
  if (target === stream.watchedTabId()) {
    view = { ...emptyView(), running: true, auto, selection: ofSelection, chat: view.chat.filter((turn) => turn.status === "done") };
    el.summaryOutput.replaceChildren(emptyState(true));
    setRunStatus(runStatusText("extracting", undefined, ofSelection));
    el.summarizeButton.textContent = "Stop";
    renderSelectionButton();
    renderChat();
  }
  const command: SummarizeCommand = ofSelection ? { type: "start", tabId: target, auto: false, source: "selection" } : { type: "start", tabId: target, auto };
  ensurePort().postMessage(command);
}

/**
 * Runs are stopped explicitly, not by disconnecting: the port outlives runs
 * and closing the panel deliberately leaves the run going. Whatever streamed
 * so far stays on screen; the background forgets the unfinished entry, and
 * the questions asked about the page with it.
 */
function stopSummarize(): void {
  const tabId = stream.watchedTabId();
  if (tabId !== null) {
    const command: SummarizeCommand = { type: "cancel", tabId };
    ensurePort().postMessage(command);
  }
  view = { ...view, running: false, chat: [] };
  finishRunUi();
  renderChat();
}

/** Renders one tab's stored state, the panel's whole world after a switch. */
function renderTabState(state: TabSummaryState | null): void {
  // A stop asked for on what was on screen before is settled by this snapshot: its question never returns elsewhere.
  stopRequested = null;
  view = viewFromState(state);
  renderChat();
  if (!state) {
    el.summaryOutput.replaceChildren(emptyState(false));
    finishRunUi();
    return;
  }
  switch (state.status.kind) {
    case "running":
      if (view.title || view.markdown) {
        renderSummary();
      } else {
        el.summaryOutput.replaceChildren(emptyState(true));
      }
      setRunStatus(state.status.phase === "extracting" ? runStatusText("extracting", undefined, view.selection) : runStatusText("summarizing", state.status.progress));
      el.summarizeButton.textContent = "Stop";
      renderSelectionButton();
      break;
    case "done":
      renderSummary();
      renderSummaryFooter();
      finishRunUi();
      break;
    case "error":
      if (view.title || view.markdown) {
        renderSummary();
      } else {
        el.summaryOutput.replaceChildren(emptyState(false));
      }
      renderRunError(state.status.code, state.status.message, state.auto);
      finishRunUi();
      break;
  }
}

function handleRunEvent(event: SummarizeEvent): void {
  view = applyRunEvent(view, event);
  switch (event.type) {
    case "phase":
      // "extracting" opens a run (ours, or one another surface started for
      // this tab): the fold reset the accumulation; show the working glyph.
      if (event.phase === "extracting") {
        el.summaryOutput.replaceChildren(emptyState(true));
      }
      el.summarizeButton.textContent = "Stop";
      setRunStatus(event.phase === "extracting" ? runStatusText("extracting", undefined, view.selection) : runStatusText("summarizing", event.progress));
      renderSelectionButton();
      break;
    case "article":
    case "chunk":
      // The section is already hidden while the summary is written.
      renderSummary();
      return;
    case "done":
      renderSummary();
      renderSummaryFooter();
      finishRunUi();
      break;
    case "error":
      if (event.code === "selection-too-short") {
        // Nothing was stopped or replaced: the card stays as it is (a summary
        // still running keeps Stop), and the reason goes in the status line,
        // where the card's next chunk cannot wipe it.
        if (!view.running) {
          finishRunUi();
        }
        setRunStatus("Select a longer passage to summarize.", { error: true });
        break;
      }
      renderRunError(event.code, event.message, view.auto);
      finishRunUi();
      break;
    case "ask":
      // A new turn supersedes any stop still waiting for its confirmation.
      stopRequested = null;
      renderChat();
      // The box ends the card, just below the new turn, so bringing the card's
      // end into view shows the whole turn, its status line, and Stop.
      el.chat.scrollIntoView({ block: "end", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      return;
    case "answer-start":
    case "answer-chunk":
      followingAnswer(renderLastTurn);
      return;
    case "answer-done":
      stopRequested = null;
      followingAnswer(renderLastTurn);
      return;
    case "answer-error":
      stopRequested = null;
      renderLastTurn();
      if (reprobesEngine(event.code)) {
        void probeAndRender();
      }
      return;
    case "answer-stopped": {
      const restored = questionAfterStop(stopRequested, el.chatInput.value);
      stopRequested = null;
      renderChat();
      if (restored !== null) {
        el.chatInput.value = restored;
        el.chatInput.focus();
      }
      return;
    }
    case "chat-cleared":
      stopRequested = null;
      renderChat();
      return;
  }
  // A summary event: the section hides while a summary is written and returns when it is done.
  renderChat();
}

function finishRunUi(): void {
  setRunStatus("");
  el.summarizeButton.textContent = "Summarize this page";
  renderSelectionButton();
  // A run that produced no output (stopped early) leaves the working glyph
  // behind; put the resting placeholder back. Non-working empty states (the
  // auto mode's "nothing to summarize" note) are left as rendered.
  if (el.summaryOutput.querySelector(".summary-empty.working")) {
    el.summaryOutput.replaceChildren(emptyState(false));
  }
}

/** "Summarize selection" shows while the watched tab has a selection worth summarizing, and works when Summarize does. */
function renderSelectionButton(): void {
  el.selectionButton.hidden = !selectionOffered(selection.chars(), view);
  el.selectionButton.disabled = el.summarizeButton.disabled;
  renderAutoSite();
}

function renderSummary(): void {
  el.summaryOutput.replaceChildren();
  if (view.selection) {
    const source = document.createElement("p");
    source.className = "field-label summary-source";
    source.textContent = SELECTION_LABEL;
    el.summaryOutput.append(source);
  }
  if (view.title) {
    const heading = document.createElement("h2");
    heading.className = "summary-title";
    heading.textContent = view.title;
    el.summaryOutput.append(heading);
  }
  if (view.truncated) {
    const note = document.createElement("p");
    note.className = "truncated-note";
    note.textContent = truncatedNote(view.selection);
    el.summaryOutput.append(note);
  }
  if (view.note) {
    const note = document.createElement("p");
    note.className = "truncated-note";
    note.textContent = view.note;
    el.summaryOutput.append(note);
  }
  // Until the first words stream, the working glyph stays under the title;
  // finishRunUi swaps it for the resting placeholder if the run ends empty.
  el.summaryOutput.append(awaitingSummary(view) ? emptyState(true) : renderMarkdown(view.markdown, document));
}

/**
 * The finished summary's footer: the quiet line about it, its actions (copy
 * it, copy it as Markdown with its title and address, download it as a .md
 * file), and the text it was made from, asked of the background only when
 * the reader opens it.
 */
function renderSummaryFooter(): void {
  const markdown = view.markdown.trim();
  if (markdown.length === 0) {
    return;
  }
  const footer = document.createElement("div");
  footer.className = "summary-footer";

  const line = metaLine(view.meta, { selection: view.selection, summaryWords: countWords(markdown) });
  if (line) {
    const meta = document.createElement("p");
    meta.className = "summary-meta";
    meta.textContent = line.text;
    meta.title = line.title;
    footer.append(meta);
  }

  const source: SummarySource = { title: view.title, url: view.url, markdown, selection: view.selection };
  const actions = document.createElement("div");
  actions.className = "summary-actions";
  // The card is a polite live region; a button's label flipping is not
  // announced from it, the status line below says "Copied" once instead.
  actions.setAttribute("aria-live", "off");
  const status = document.createElement("span");
  status.className = "visually-hidden";
  status.setAttribute("role", "status");
  actions.append(
    copyButton("Copy summary", () => markdown, status),
    copyButton("Copy as Markdown", () => summaryMarkdown(source), status),
    actionButton("Download .md", () => {
      const details = { ...view.meta, date: new Date() };
      downloadFile(summaryFileName(view.title), summaryDocument(source, details));
    }),
  );
  footer.append(actions, status, extractedDetails());
  el.summaryOutput.append(footer);
}

function actionButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

/**
 * A button that copies text and says so for a moment, keeping its size (see
 * copy-button.ts), and tells a screen reader through the footer's status line.
 */
function copyButton(label: string, text: () => string, status: HTMLElement): HTMLButtonElement {
  const button = createCopyButton(document, label);
  let reset: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener("click", () => {
    void navigator.clipboard.writeText(text()).then(() => {
      clearTimeout(reset);
      setCopied(button, true);
      status.textContent = COPIED;
      reset = setTimeout(() => {
        setCopied(button, false);
        status.textContent = "";
      }, COPIED_MS);
    });
  });
  return button;
}

/**
 * Saves text as a file through a link to a Blob, as any page can: no
 * permission, and nothing leaves the device. The address is let go once the
 * browser has had time to read it.
 */
function downloadFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * "View extracted text", collapsed. Opening it the first time asks the
 * background for the text the summary was made from; an answer that comes
 * after the card was drawn again (a new run, another tab) is dropped.
 */
function extractedDetails(): HTMLDetailsElement {
  const details = document.createElement("details");
  details.className = "extracted";
  const toggle = document.createElement("summary");
  toggle.textContent = EXTRACTED_TOGGLE;
  details.append(toggle);
  const tabId = stream.watchedTabId();
  let asked = false;
  details.addEventListener("toggle", () => {
    if (!details.open || asked || tabId === null) {
      return;
    }
    asked = true;
    details.append(renderExtracted(document, { kind: "loading" }));
    void platform.sendMessage({ type: "get-extracted-text", tabId }).then(
      (response) => show((response as GetExtractedTextResponse | undefined)?.extracted ?? null),
      () => show(null),
    );
  });
  function show(extracted: GetExtractedTextResponse["extracted"]): void {
    if (!details.isConnected || stream.watchedTabId() !== tabId) {
      return;
    }
    details.querySelector(".extracted-body")?.replaceWith(renderExtracted(document, extractedView(extracted)));
  }
  return details;
}

function setRunStatus(text: string, { error = false } = {}): void {
  el.runStatus.hidden = text.length === 0;
  el.runStatus.textContent = text;
  el.runStatus.classList.toggle("error", error);
  // The run's status and the quick switch take turns on the line's left.
  renderAutoSite();
}

function renderRunError(code: SummarizeErrorCode, message: string, auto: boolean): void {
  const shown = runErrorView(code, message, { auto, platform: platform.name, fileAccess, url: activeTabUrl });
  if (shown.quiet) {
    // A note, not the resting card: where auto mode runs never repaints it.
    el.summaryOutput.replaceChildren(emptyCard(emptyStateTemplate, { kind: "note", text: shown.text }));
    return;
  }
  const p = document.createElement("p");
  p.className = "error";
  p.textContent = shown.text;
  el.summaryOutput.querySelector(".summary-empty")?.remove();
  el.summaryOutput.append(p);
  if (shown.reprobe) {
    void probeAndRender();
  }
}

// ---- Questions about the page -------------------------------------------------------

// When the section shows, when a question can be asked, and what each turn
// says are pure policy in chat-view.ts; this only paints and wires.

const starterButtons: HTMLButtonElement[] = [];

function buildChatControls(): void {
  el.chatInput.maxLength = MAX_QUESTION_CHARS;
  for (const starter of STARTER_PROMPTS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip";
    button.textContent = starter.label;
    button.title = starter.question;
    button.addEventListener("click", () => ask(starter.question, { fromBox: false }));
    starterButtons.push(button);
  }
  el.chatStarters.replaceChildren(...starterButtons);
}

/**
 * Sends a question about the watched tab's page. A question typed in the box
 * clears it at once; a starter leaves any draft there alone. The turn appears
 * when the background opens it (the "ask" event), after it has checked the
 * page is still the one summarized.
 */
function ask(text: string, { fromBox }: { fromBox: boolean }): void {
  const question = questionToSend(text);
  const tabId = stream.watchedTabId();
  if (question === null || tabId === null || !canAsk(view) || !asksEnabled(view, engineReady)) {
    return;
  }
  const command: SummarizeCommand = { type: "ask", tabId, question };
  ensurePort().postMessage(command);
  if (fromBox) {
    el.chatInput.value = "";
  }
}

/**
 * Renders a growing answer and keeps its end in view while the reader is at
 * the end of the panel; a reader who scrolled up is left where they are.
 */
function followingAnswer(render: () => void): void {
  const scroller = el.chat.closest("main");
  const follow = scroller !== null && atChatEnd(el.chat.getBoundingClientRect().bottom, scroller.getBoundingClientRect().bottom);
  render();
  if (follow) {
    el.chat.scrollIntoView({ block: "end" });
  }
}

/** Asks the background to stop the answer being written; its question returns to an empty box once it has. */
function stopAnswer(): void {
  const tabId = stream.watchedTabId();
  const open = view.chat.at(-1);
  if (tabId === null || !open || settled(open)) {
    return;
  }
  stopRequested = open.question;
  const command: SummarizeCommand = { type: "cancel", tabId };
  ensurePort().postMessage(command);
}

function clearChat(): void {
  const tabId = stream.watchedTabId();
  if (tabId !== null) {
    const command: SummarizeCommand = { type: "clear-chat", tabId };
    ensurePort().postMessage(command);
  }
  view = { ...view, chat: [] };
  renderChat();
}

function renderChat(): void {
  el.chat.hidden = !chatVisible(view);
  el.chatThread.replaceChildren(...view.chat.map(renderTurn));
  renderChatControls();
  renderReviewFooter();
}

function renderFootersInit(): void {
  el.reviewCopy.textContent = REVIEW_COPY;
  el.reviewLink.textContent = REVIEW_ACTION_LABEL;
  if (platform.storeReviewUrl) {
    el.reviewLink.href = platform.storeReviewUrl;
  }
  el.reviewIssueLink.textContent = REVIEW_ISSUE_LABEL;
  el.reviewIssueLink.href = ISSUES_URL;
  el.reviewDismiss.textContent = REVIEW_DISMISS_LABEL;

  const model = settingsFooterModel({
    version: platform.version,
    storeReviewUrl: platform.storeReviewUrl,
    issuesUrl: ISSUES_URL,
  });
  const nodes: Node[] = [];
  if (model.version) {
    const ver = document.createElement("span");
    ver.className = "settings-footer-version";
    ver.textContent = model.version;
    nodes.push(ver);
  }
  for (const link of model.links) {
    if (nodes.length > 0) {
      const sep = document.createElement("span");
      sep.className = "settings-footer-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      nodes.push(sep);
    }
    const anchor = document.createElement("a");
    anchor.className = "text-link";
    anchor.href = link.href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.textContent = link.label;
    if (link.kind === "review") {
      anchor.addEventListener("click", () => dismissReview());
    }
    nodes.push(anchor);
  }
  el.settingsFooter.replaceChildren(...nodes);
}

async function refreshReviewPrompt(): Promise<void> {
  if (!platform.storeReviewUrl) {
    return;
  }
  const seq = ++reviewSeq;
  try {
    const response = (await platform.sendMessage({ type: "get-review-prompt" })) as GetReviewPromptResponse | undefined;
    if (seq !== reviewSeq || !response) {
      return;
    }
    reviewState = reviewDismissed ? { ...response.state, dismissed: true } : response.state;
    renderReviewFooter();
  } catch {
    // Review state is optional; leave the footer hidden if unavailable.
  }
}

function dismissReview(): void {
  if (!platform.storeReviewUrl) {
    return;
  }
  // If focus is inside the summary review footer (either Dismiss or Leave a review),
  // move it before hiding so focus never drops to document.body.
  const wasFocused = el.reviewFooter.contains(document.activeElement);
  reviewDismissed = true;
  const seq = ++reviewSeq;
  if (reviewState) {
    reviewState = { ...reviewState, dismissed: true };
  }
  renderReviewFooter();
  if (wasFocused) {
    const target = !el.summarizeButton.disabled ? el.summarizeButton : el.settingsToggle;
    target.focus();
  }
  void platform.sendMessage({ type: "dismiss-review-prompt" }).then(
    (response) => {
      if (seq === reviewSeq && response) {
        reviewState = { ...(response as GetReviewPromptResponse).state, dismissed: true };
        renderReviewFooter();
      }
    },
    () => {},
  );
}

function renderReviewFooter(): void {
  el.reviewFooter.hidden = !reviewBannerVisible({
    state: reviewState,
    storeReviewUrl: platform.storeReviewUrl,
    summaryDone: view.done && !view.running,
    now: Date.now(),
  });
}

/** Repaints only the turn being answered: streaming chunks never rebuild the whole thread. */
function renderLastTurn(): void {
  const last = view.chat.at(-1);
  const node = el.chatThread.lastElementChild;
  if (last && node) {
    node.replaceWith(renderTurn(last));
  } else {
    el.chatThread.replaceChildren(...view.chat.map(renderTurn));
  }
  renderChatControls();
}

function renderChatControls(): void {
  const busy = answering(view);
  el.chatThread.hidden = view.chat.length === 0;
  // Screen readers wait for the whole answer instead of reading each chunk.
  el.chatThread.setAttribute("aria-busy", String(busy));
  el.chatClear.hidden = view.chat.length === 0;
  el.chatStarters.hidden = !startersVisible(view);
  el.chatForm.hidden = !canAsk(view);
  const enabled = asksEnabled(view, engineReady);
  el.chatInput.disabled = !enabled;
  for (const button of starterButtons) {
    button.disabled = !enabled;
  }
  // Stop always works; Ask needs an engine that can run.
  el.chatAsk.disabled = !busy && !enabled;
  el.chatAsk.textContent = busy ? "Stop" : "Ask";
}

function renderTurn(turn: ChatTurn): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "chat-turn";

  const question = document.createElement("p");
  question.className = "chat-question";
  const marker = document.createElement("span");
  marker.className = "chat-marker";
  marker.setAttribute("aria-hidden", "true");
  marker.textContent = "Q";
  const text = document.createElement("span");
  text.textContent = turn.question;
  question.append(marker, text);
  item.append(question);

  if (turn.answer.length > 0) {
    const answer = document.createElement("div");
    answer.className = "chat-answer";
    answer.append(renderMarkdown(turn.answer, document));
    item.append(answer);
  }
  const status = turnStatusText(turn);
  if (status) {
    const line = document.createElement("p");
    line.className = "chat-status";
    line.textContent = status;
    item.append(line);
  }
  if (turn.status === "error" && turn.error) {
    const error = document.createElement("p");
    error.className = "error";
    error.textContent = turnErrorText(turn.error.code, turn.error.message);
    item.append(error);
  }
  if (turn.excerpted && turn.status !== "error") {
    const note = document.createElement("p");
    note.className = "truncated-note";
    note.textContent = EXCERPTED_NOTE;
    item.append(note);
  }
  return item;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element as T;
}
