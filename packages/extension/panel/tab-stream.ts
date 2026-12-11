// Pure policy for the panel's view over the summarize port: which port events
// apply to the tab currently on screen, and how run events fold into the
// displayed view. DOM-free so the re-watch races (rapid tab switches, SPA
// navigations, stale snapshots, events racing a snapshot) are unit-testable;
// main.ts only paints the result.

import type { ChatTurn, SummarizeEvent, SummarizePortEvent, SummarizeProgress, SummaryMeta, TabSummaryState } from "@offline-tldr/shared";

/** What the panel shows for the watched tab. */
export interface RunView {
  /** A summary run is on. */
  running: boolean;
  /** The summary finished; questions can be asked about the page. */
  done: boolean;
  /** Whether an auto run produced it; auto runs render expected errors quietly. */
  auto: boolean;
  /** The summary is of the reader's selection, not the whole page. */
  selection: boolean;
  title: string;
  truncated: boolean;
  /** A note on what was read (a PDF longer than the pages read); empty for none. */
  note: string;
  markdown: string;
  /** The page the summary is of; empty until known. */
  url: string;
  /** What the quiet line under the summary says (empty for an entry from an older version). */
  meta: SummaryMeta;
  /** Questions about the page, oldest first; the last may still be answering. */
  chat: ChatTurn[];
}

export function emptyView(): RunView {
  return { running: false, done: false, auto: false, selection: false, title: "", truncated: false, note: "", markdown: "", url: "", meta: {}, chat: [] };
}

/** The metadata an entry holds: only the fields it has. */
export function metaOf(state: SummaryMeta): SummaryMeta {
  return {
    ...(state.sourceWords === undefined ? {} : { sourceWords: state.sourceWords }),
    ...(state.readWords === undefined ? {} : { readWords: state.readWords }),
    ...(state.format === undefined ? {} : { format: state.format }),
    ...(state.model === undefined ? {} : { model: state.model }),
  };
}

export function viewFromState(state: TabSummaryState | null): RunView {
  if (!state) {
    return emptyView();
  }
  return {
    running: state.status.kind === "running",
    done: state.status.kind === "done",
    auto: state.auto,
    selection: state.source === "selection",
    title: state.title,
    truncated: state.truncated,
    note: state.note ?? "",
    markdown: state.markdown,
    url: state.url,
    meta: metaOf(state),
    chat: state.chat ?? [],
  };
}

/**
 * Folds one run event into the view. "extracting" opens a run (ours, or one
 * another surface started for this tab) and resets the accumulation to that
 * run's mode; the article event clears the summary body again in case the
 * reset was missed (a snapshot of the previous summary arriving between the
 * two events). A new summary keeps the answered turns: the background
 * carries them over when the page is the same, and another page reaches the
 * panel as a navigation, which re-watches the tab and takes its snapshot.
 *
 * Answer events apply to the turn being answered, the last one when it is
 * unfinished. Opening any run (a summary or another question) supersedes an
 * unfinished answer, so its turn is dropped, as the background drops it.
 */
export function applyRunEvent(view: RunView, event: SummarizeEvent): RunView {
  switch (event.type) {
    case "phase":
      return event.phase === "extracting"
        ? { ...emptyView(), running: true, auto: event.auto, selection: event.source === "selection", chat: view.chat.filter((turn) => turn.status === "done") }
        : { ...view, running: true, done: false };
    case "article":
      return { ...view, title: event.title, truncated: event.truncated, note: event.note ?? "", markdown: "", url: event.url ?? view.url, meta: event.meta === undefined ? {} : metaOf(event.meta) };
    case "chunk":
      return { ...view, markdown: view.markdown + event.text };
    case "done":
      return { ...view, running: false, done: true };
    case "error":
      // A selection too short to summarize stopped and replaced nothing: the
      // view given back just before stands, still running or still finished.
      return event.code === "selection-too-short" ? view : { ...view, running: false, done: false };
    case "ask":
      return { ...view, chat: [...view.chat.filter(settled), { question: event.question, answer: "", status: "reading", excerpted: false }] };
    case "answer-start":
      return updateOpenTurn(view, (turn) => ({ ...turn, status: "answering", excerpted: event.excerpted }));
    case "answer-chunk":
      return updateOpenTurn(view, (turn) => ({ ...turn, answer: turn.answer + event.text }));
    case "answer-done":
      return updateOpenTurn(view, (turn) => ({ ...turn, status: "done" }));
    case "answer-error":
      return updateOpenTurn(view, (turn) => ({ ...turn, status: "error", error: { code: event.code, message: event.message } }));
    case "answer-stopped":
      return { ...view, chat: view.chat.filter(settled) };
    case "chat-cleared":
      return { ...view, chat: [] };
  }
}

/** A turn whose answer is no longer being written. */
export function settled(turn: ChatTurn): boolean {
  return turn.status === "done" || turn.status === "error";
}

/** Applies a change to the turn being answered; with none open (the event raced a stop), the view is unchanged. */
function updateOpenTurn(view: RunView, change: (turn: ChatTurn) => ChatTurn): RunView {
  const last = view.chat.at(-1);
  if (!last || settled(last)) {
    return view;
  }
  return { ...view, chat: [...view.chat.slice(0, -1), change(last)] };
}

/**
 * Whether the summary card should show the working glyph under the title: a
 * run is on and nothing has streamed yet. A long page spends most of its run
 * here (the notes passes stream nothing), and a stop in this state leaves no
 * summary, so the card goes back to its resting placeholder.
 */
export function awaitingSummary(view: RunView): boolean {
  return view.running && view.markdown.length === 0;
}

/** The run status line: the phase, and for a long page (or selection) which pass it is on. */
export function runStatusText(phase: "extracting" | "summarizing", progress?: SummarizeProgress, selection = false): string {
  if (phase === "extracting") {
    return selection ? "Reading selection…" : "Reading page…";
  }
  switch (progress?.kind) {
    case undefined:
      return "Summarizing…";
    case "part":
      return `Summarizing part ${progress.part} of ${progress.parts}…`;
    case "condense":
      return `Condensing notes ${progress.group} of ${progress.groups}…`;
    case "combine":
      return `Combining ${progress.parts} parts…`;
  }
}

export interface TabStream {
  /** Starts watching a tab; returns the watchId the watch command must carry. */
  beginWatch(tabId: number): number;
  /** Stops watching (no active tab). */
  clear(): void;
  watchedTabId(): number | null;
  /**
   * Classifies a port event against the current watch: the snapshot
   * answering it (which marks the stream synced), a run event for the
   * watched tab, or noise to drop - snapshots from superseded watches,
   * events for other tabs, and events that raced ahead of the snapshot and
   * are already folded into it.
   */
  classify(event: SummarizePortEvent): "snapshot" | "run-event" | "ignore";
}

export function createTabStream(): TabStream {
  let watchedTabId: number | null = null;
  let watchId = 0;
  let synced = false;

  return {
    beginWatch(tabId: number): number {
      watchedTabId = tabId;
      synced = false;
      watchId += 1;
      return watchId;
    },
    clear(): void {
      watchedTabId = null;
      synced = false;
    },
    watchedTabId: () => watchedTabId,
    classify(event: SummarizePortEvent): "snapshot" | "run-event" | "ignore" {
      if (event.type === "tab-state") {
        if (event.watchId !== watchId || event.tabId !== watchedTabId) {
          return "ignore";
        }
        synced = true;
        return "snapshot";
      }
      return synced && event.tabId === watchedTabId ? "run-event" : "ignore";
    },
  };
}
