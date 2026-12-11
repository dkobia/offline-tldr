import { describe, expect, it } from "vitest";
import type { ChatTurn, SummarizePortEvent, TabSummaryState } from "@offline-tldr/shared";
import { applyRunEvent, awaitingSummary, createTabStream, emptyView, runStatusText, settled, viewFromState, type RunView } from "./tab-stream";

function snapshot(tabId: number, watchId: number, state: TabSummaryState | null = null): SummarizePortEvent {
  return { type: "tab-state", tabId, watchId, state };
}

function chunk(tabId: number, text: string): SummarizePortEvent {
  return { type: "tab-event", tabId, event: { type: "chunk", text } };
}

const DONE_STATE: TabSummaryState = {
  url: "https://example.com/a",
  status: { kind: "done" },
  title: "T",
  truncated: true,
  markdown: "Old summary",
  auto: true,
};

describe("viewFromState", () => {
  it("maps null to the empty view", () => {
    expect(viewFromState(null)).toEqual(emptyView());
  });

  it("maps a stored state onto the view, running only while the run streams", () => {
    expect(viewFromState(DONE_STATE)).toEqual({
      running: false,
      done: true,
      auto: true,
      selection: false,
      title: "T",
      truncated: true,
      note: "",
      markdown: "Old summary",
      url: "https://example.com/a",
      meta: {},
      chat: [],
    });
    expect(viewFromState({ ...DONE_STATE, note: "This PDF has 400 pages; only the first 300 were read." }).note).toBe("This PDF has 400 pages; only the first 300 were read.");
    expect(viewFromState({ ...DONE_STATE, status: { kind: "running", phase: "summarizing" } }).running).toBe(true);
    expect(viewFromState({ ...DONE_STATE, status: { kind: "error", code: "no-content", message: "" } }).running).toBe(false);
  });

  it("carries what the quiet line says, and reads an older entry without it as nothing known", () => {
    const meta = { sourceWords: 1840, format: "Bullet points", model: "google/gemma-4-e4b" };
    expect(viewFromState({ ...DONE_STATE, ...meta }).meta).toEqual(meta);
    // A cut page's read count goes with it, or the line would count the saving from the whole page.
    expect(viewFromState({ ...DONE_STATE, ...meta, readWords: 900 }).meta).toEqual({ ...meta, readWords: 900 });
    expect(viewFromState({ ...DONE_STATE, model: "Gemini Nano" }).meta).toEqual({ model: "Gemini Nano" });
    expect(viewFromState(DONE_STATE).meta).toEqual({});
  });

  it("marks a summary of the reader's selection", () => {
    expect(viewFromState({ ...DONE_STATE, source: "selection" }).selection).toBe(true);
    expect(viewFromState(DONE_STATE).selection).toBe(false);
  });

  it("is done only for a finished summary", () => {
    expect(viewFromState({ ...DONE_STATE, status: { kind: "running", phase: "summarizing" } }).done).toBe(false);
    expect(viewFromState({ ...DONE_STATE, status: { kind: "error", code: "no-content", message: "" } }).done).toBe(false);
  });

  it("copies the thread, including a turn still being answered, and reads an older entry without one as empty", () => {
    const chat: ChatTurn[] = [
      { question: "Q1?", answer: "A1.", status: "done", excerpted: false },
      { question: "Q2?", answer: "Half", status: "answering", excerpted: true },
    ];
    expect(viewFromState({ ...DONE_STATE, chat }).chat).toEqual(chat);
    expect(viewFromState(DONE_STATE).chat).toEqual([]);
  });
});

describe("applyRunEvent", () => {
  const oldView: RunView = { running: false, done: true, auto: true, selection: false, title: "T", truncated: true, note: "Old note", markdown: "Old summary", url: "https://example.com/a", meta: { format: "One-liner" }, chat: [] };

  it("resets the accumulation when a run opens, adopting the new run's mode", () => {
    // The old view came from an auto run; the new run is manual (and vice
    // versa below), so its errors must render with the new run's treatment.
    expect(applyRunEvent(oldView, { type: "phase", phase: "extracting", auto: false })).toEqual({
      ...emptyView(),
      running: true,
      auto: false,
    });
    expect(applyRunEvent({ ...oldView, auto: false }, { type: "phase", phase: "extracting", auto: true })).toEqual({
      ...emptyView(),
      running: true,
      auto: true,
    });
  });

  it("keeps a finished summary finished when a selection proves too short, and ends other failed runs unfinished", () => {
    const finished = viewFromState(DONE_STATE);
    const short = applyRunEvent(finished, { type: "error", code: "selection-too-short", message: "Select a longer passage to summarize." });
    expect(short.done).toBe(true);
    expect(short.running).toBe(false);
    expect(applyRunEvent(finished, { type: "error", code: "engine-error", message: "x" }).done).toBe(false);
    // A summary still running stays running.
    const running = applyRunEvent(finished, { type: "phase", phase: "extracting", auto: false });
    expect(applyRunEvent(running, { type: "error", code: "selection-too-short", message: "x" }).running).toBe(true);
  });

  it("adopts whether the new run is of the selection, and drops the mark for a page run", () => {
    expect(applyRunEvent(oldView, { type: "phase", phase: "extracting", auto: false, source: "selection" })).toEqual({
      ...emptyView(),
      running: true,
      selection: true,
    });
    expect(applyRunEvent({ ...oldView, selection: true }, { type: "phase", phase: "extracting", auto: false }).selection).toBe(false);
    // Later events keep the mark.
    const running = applyRunEvent(oldView, { type: "phase", phase: "extracting", auto: false, source: "selection" });
    expect(applyRunEvent(applyRunEvent(running, { type: "article", title: "P", truncated: false }), { type: "done" }).selection).toBe(true);
  });

  it("clears the summary body on the article event, so a missed reset cannot merge two runs", () => {
    // A watcher can attach between "extracting" and "article": its snapshot
    // carries the previous summary and the reset event is already gone.
    const next = applyRunEvent(oldView, { type: "article", title: "New", truncated: false });
    expect(next.markdown).toBe("");
    const streamed = applyRunEvent(next, { type: "chunk", text: "Fresh" });
    expect(streamed.markdown).toBe("Fresh");
  });

  it("takes the page and what the quiet line says from the article event, replacing the last run's", () => {
    const old = { ...oldView, url: "https://example.com/a", meta: { sourceWords: 10, format: "One-liner", model: "m" } };
    const meta = { sourceWords: 1840, format: "Bullet points", model: "Gemini Nano" };
    const next = applyRunEvent(old, { type: "article", title: "New", truncated: false, url: "https://example.com/b", meta });
    expect(next.url).toBe("https://example.com/b");
    expect(next.meta).toEqual(meta);
    const cut = { ...meta, readWords: 900 };
    expect(applyRunEvent(old, { type: "article", title: "New", truncated: true, url: "https://example.com/b", meta: cut }).meta).toEqual(cut);
    // An event without them (an older background) knows none.
    expect(applyRunEvent(old, { type: "article", title: "New", truncated: false }).meta).toEqual({});
  });

  it("appends chunks and keeps the rest of the view", () => {
    const view = { ...emptyView(), running: true, markdown: "a" };
    expect(applyRunEvent(view, { type: "chunk", text: "b" })).toEqual({ ...view, markdown: "ab" });
  });

  it("keeps content on the summarizing phase and marks the view running", () => {
    const view = { ...oldView, markdown: "partial" };
    expect(applyRunEvent(view, { type: "phase", phase: "summarizing" })).toEqual({ ...view, running: true, done: false });
  });

  it("stops running on done and error, keeping what streamed; only done unlocks questions", () => {
    const view = { ...emptyView(), running: true, markdown: "kept" };
    expect(applyRunEvent(view, { type: "done" })).toEqual({ ...view, running: false, done: true });
    expect(applyRunEvent(view, { type: "error", code: "engine-error", message: "x" })).toEqual({
      ...view,
      running: false,
      done: false,
    });
  });
});

describe("applyRunEvent for questions", () => {
  const doneTurn: ChatTurn = { question: "Q1?", answer: "A1.", status: "done", excerpted: false };
  const failedTurn: ChatTurn = { question: "Q2?", answer: "", status: "error", excerpted: false, error: { code: "engine-error", message: "x" } };
  const summarized: RunView = { ...emptyView(), done: true, title: "T", markdown: "Summary", chat: [doneTurn] };

  it("opens a turn, sets it answering, streams it, and finishes it", () => {
    let view = applyRunEvent(summarized, { type: "ask", question: "Q2?" });
    expect(view.chat.at(-1)).toEqual({ question: "Q2?", answer: "", status: "reading", excerpted: false });
    view = applyRunEvent(view, { type: "answer-start", excerpted: true });
    expect(view.chat.at(-1)).toMatchObject({ status: "answering", excerpted: true });
    view = applyRunEvent(view, { type: "answer-chunk", text: "Two " });
    view = applyRunEvent(view, { type: "answer-chunk", text: "things." });
    view = applyRunEvent(view, { type: "answer-done" });
    expect(view.chat).toEqual([doneTurn, { question: "Q2?", answer: "Two things.", status: "done", excerpted: true }]);
    // The summary is untouched throughout.
    expect(view).toMatchObject({ done: true, markdown: "Summary", running: false });
  });

  it("records a failed answer on its turn", () => {
    let view = applyRunEvent(summarized, { type: "ask", question: "Q2?" });
    view = applyRunEvent(view, { type: "answer-error", code: "model-missing", message: "m" });
    expect(view.chat.at(-1)).toEqual({ question: "Q2?", answer: "", status: "error", excerpted: false, error: { code: "model-missing", message: "m" } });
  });

  it("never applies an answer event to a finished turn (the event raced a stop)", () => {
    for (const event of [
      { type: "answer-start", excerpted: true },
      { type: "answer-chunk", text: "late" },
      { type: "answer-done" },
      { type: "answer-error", code: "engine-error", message: "x" },
    ] as const) {
      expect(applyRunEvent(summarized, event)).toBe(summarized);
      expect(applyRunEvent(emptyView(), event)).toEqual(emptyView());
    }
  });

  it("drops an unfinished turn when it is stopped, when another question supersedes it, and when a summary run opens", () => {
    const open = applyRunEvent(applyRunEvent(summarized, { type: "ask", question: "Q2?" }), { type: "answer-chunk", text: "half" });
    expect(applyRunEvent(open, { type: "answer-stopped" }).chat).toEqual([doneTurn]);
    expect(applyRunEvent(open, { type: "ask", question: "Q3?" }).chat.map((turn) => turn.question)).toEqual(["Q1?", "Q3?"]);
    const resummarized = applyRunEvent(open, { type: "phase", phase: "extracting", auto: false });
    expect(resummarized.chat).toEqual([doneTurn]);
    expect(resummarized).toMatchObject({ running: true, done: false, markdown: "" });
  });

  it("keeps only answered turns when a summary run opens, as the background carries them over", () => {
    const view = { ...summarized, chat: [doneTurn, failedTurn] };
    expect(applyRunEvent(view, { type: "phase", phase: "extracting", auto: true }).chat).toEqual([doneTurn]);
  });

  it("empties the thread when it is cleared", () => {
    expect(applyRunEvent(summarized, { type: "chat-cleared" }).chat).toEqual([]);
  });

  it("calls a turn settled once done or failed", () => {
    expect(settled(doneTurn)).toBe(true);
    expect(settled(failedTurn)).toBe(true);
    expect(settled({ ...doneTurn, status: "reading" })).toBe(false);
    expect(settled({ ...doneTurn, status: "answering" })).toBe(false);
  });
});

describe("createTabStream", () => {
  it("ignores run events until the watch's snapshot has arrived", () => {
    const stream = createTabStream();
    const watchId = stream.beginWatch(1);
    expect(stream.classify(chunk(1, "early"))).toBe("ignore");
    expect(stream.classify(snapshot(1, watchId))).toBe("snapshot");
    expect(stream.classify(chunk(1, "late"))).toBe("run-event");
  });

  it("ignores snapshots from a superseded watch", () => {
    const stream = createTabStream();
    const first = stream.beginWatch(1);
    const second = stream.beginWatch(2);
    // The slow snapshot for tab 1 arrives after the panel moved to tab 2.
    expect(stream.classify(snapshot(1, first))).toBe("ignore");
    expect(stream.classify(chunk(2, "x"))).toBe("ignore");
    expect(stream.classify(snapshot(2, second))).toBe("snapshot");
    expect(stream.classify(chunk(2, "x"))).toBe("run-event");
  });

  it("re-watching the same tab requires a fresh snapshot before events apply", () => {
    const stream = createTabStream();
    const first = stream.beginWatch(1);
    expect(stream.classify(snapshot(1, first))).toBe("snapshot");
    // SPA navigation: same tab, new watch. Events posted for the old page
    // before the background handled the re-watch must not leak through.
    const second = stream.beginWatch(1);
    expect(stream.classify(chunk(1, "stale"))).toBe("ignore");
    expect(stream.classify(snapshot(1, first))).toBe("ignore");
    expect(stream.classify(snapshot(1, second))).toBe("snapshot");
    expect(stream.classify(chunk(1, "fresh"))).toBe("run-event");
  });

  it("ignores events for tabs other than the watched one", () => {
    const stream = createTabStream();
    const watchId = stream.beginWatch(1);
    expect(stream.classify(snapshot(1, watchId))).toBe("snapshot");
    expect(stream.classify(chunk(2, "other"))).toBe("ignore");
    expect(stream.classify(snapshot(2, watchId))).toBe("ignore");
  });

  it("drops everything after clear until a new watch begins", () => {
    const stream = createTabStream();
    const watchId = stream.beginWatch(1);
    expect(stream.classify(snapshot(1, watchId))).toBe("snapshot");
    stream.clear();
    expect(stream.watchedTabId()).toBeNull();
    expect(stream.classify(chunk(1, "x"))).toBe("ignore");
    expect(stream.classify(snapshot(1, watchId))).toBe("ignore");
  });
});

describe("runStatusText", () => {
  it("names the phase, and for a long page the pass it is on", () => {
    expect(runStatusText("extracting")).toBe("Reading page…");
    expect(runStatusText("summarizing")).toBe("Summarizing…");
    expect(runStatusText("summarizing", { kind: "part", part: 2, parts: 4 })).toBe("Summarizing part 2 of 4…");
    expect(runStatusText("summarizing", { kind: "condense", group: 1, groups: 3 })).toBe("Condensing notes 1 of 3…");
    expect(runStatusText("summarizing", { kind: "combine", parts: 4 })).toBe("Combining 4 parts…");
  });

  it("says a selection is being read", () => {
    expect(runStatusText("extracting", undefined, true)).toBe("Reading selection…");
    expect(runStatusText("summarizing", { kind: "part", part: 1, parts: 2 }, true)).toBe("Summarizing part 1 of 2…");
  });
});

describe("awaitingSummary", () => {
  it("holds while a run is on and nothing has streamed", () => {
    const titled: RunView = { ...emptyView(), running: true, title: "T", truncated: true };
    expect(awaitingSummary(titled)).toBe(true);
    expect(awaitingSummary({ ...titled, markdown: "- first" })).toBe(false);
    expect(awaitingSummary({ ...titled, running: false })).toBe(false);
  });
});
