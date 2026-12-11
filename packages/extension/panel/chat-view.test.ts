import { describe, expect, it } from "vitest";
import type { ChatTurn, SummarizeErrorCode } from "@offline-tldr/shared";
import {
  MAX_QUESTION_CHARS,
  STARTER_PROMPTS,
  answering,
  asksEnabled,
  atScrollEnd,
  canAsk,
  chatVisible,
  questionAfterStop,
  questionToSend,
  reprobesEngine,
  startersVisible,
  submitsOnKey,
  switchDraft,
  turnErrorText,
  turnStatusText,
} from "./chat-view";
import { emptyView, type RunView } from "./tab-stream";

const turn = (status: ChatTurn["status"]): ChatTurn => ({ question: "Q?", answer: "", status, excerpted: false });
const summarized: RunView = { ...emptyView(), done: true, title: "T", markdown: "Summary" };

describe("chatVisible and canAsk", () => {
  it("shows under a finished summary, ready for a question", () => {
    expect(chatVisible(summarized)).toBe(true);
    expect(canAsk(summarized)).toBe(true);
  });

  it("hides with no summary, while a summary is written, and under a failed one with no thread", () => {
    expect(chatVisible(emptyView())).toBe(false);
    expect(chatVisible({ ...summarized, running: true, done: false })).toBe(false);
    expect(chatVisible({ ...summarized, running: true, done: false, chat: [turn("done")] })).toBe(false);
    expect(chatVisible({ ...summarized, done: false })).toBe(false);
    expect(canAsk({ ...summarized, running: true })).toBe(false);
    expect(canAsk({ ...summarized, done: false })).toBe(false);
    expect(canAsk({ ...summarized, markdown: "" })).toBe(false);
  });

  it("keeps showing a thread after a re-summarize failed, without taking questions", () => {
    const failed = { ...summarized, done: false, chat: [turn("done")] };
    expect(chatVisible(failed)).toBe(true);
    expect(canAsk(failed)).toBe(false);
    expect(startersVisible(failed)).toBe(false);
  });
});

describe("answering and startersVisible", () => {
  it("is answering while the last turn reads the page or writes its answer", () => {
    expect(answering(summarized)).toBe(false);
    expect(answering({ ...summarized, chat: [turn("reading")] })).toBe(true);
    expect(answering({ ...summarized, chat: [turn("done"), turn("answering")] })).toBe(true);
    expect(answering({ ...summarized, chat: [turn("done")] })).toBe(false);
    expect(answering({ ...summarized, chat: [turn("error")] })).toBe(false);
  });

  it("offers the starters only on an empty thread that can take a question", () => {
    expect(startersVisible(summarized)).toBe(true);
    expect(startersVisible({ ...summarized, chat: [turn("done")] })).toBe(false);
    expect(startersVisible(emptyView())).toBe(false);
  });

  it("offers the three starters, each a whole question within the box's limit", () => {
    expect(STARTER_PROMPTS.map((starter) => starter.label)).toEqual(["Key numbers", "Main criticisms", "Action items"]);
    for (const starter of STARTER_PROMPTS) {
      expect(questionToSend(starter.question)).toBe(starter.question);
    }
  });
});

describe("questionToSend and submitsOnKey", () => {
  it("trims the question and refuses an empty or overlong one", () => {
    expect(questionToSend("  When?  \n")).toBe("When?");
    expect(questionToSend("   \n ")).toBeNull();
    expect(questionToSend("x".repeat(MAX_QUESTION_CHARS))).toHaveLength(MAX_QUESTION_CHARS);
    expect(questionToSend("x".repeat(MAX_QUESTION_CHARS + 1))).toBeNull();
  });

  it("sends on Enter, not on Shift+Enter or while an input method composes", () => {
    expect(submitsOnKey({ key: "Enter", shiftKey: false, isComposing: false })).toBe(true);
    expect(submitsOnKey({ key: "Enter", shiftKey: true, isComposing: false })).toBe(false);
    expect(submitsOnKey({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
    expect(submitsOnKey({ key: "a", shiftKey: false, isComposing: false })).toBe(false);
  });
});

describe("turn text", () => {
  it("says what a working turn is doing, and nothing once it ends", () => {
    expect(turnStatusText(turn("reading"))).toBe("Reading page…");
    expect(turnStatusText(turn("answering"))).toBe("Answering…");
    expect(turnStatusText(turn("done"))).toBe("");
    expect(turnStatusText(turn("error"))).toBe("");
  });

  it("explains every error in plain words that say what to do next", () => {
    const codes: SummarizeErrorCode[] = [
      "page-unsupported",
      "no-content",
      "engine-unreachable",
      "origin-forbidden",
      "unauthorized",
      "model-missing",
      "model-unavailable",
      "empty-summary",
      "engine-error",
    ];
    for (const code of codes) {
      expect(turnErrorText(code, "detail").length).toBeGreaterThan(20);
    }
    expect(turnErrorText("empty-summary", "")).toContain("without writing an answer");
    expect(turnErrorText("empty-summary", "")).toContain("Ask again");
    expect(turnErrorText("model-missing", "gemma")).toContain("gemma");
  });

  it("probes the engine again only for engine trouble", () => {
    expect(reprobesEngine("engine-unreachable")).toBe(true);
    expect(reprobesEngine("model-unavailable")).toBe(true);
    expect(reprobesEngine("empty-summary")).toBe(false);
    expect(reprobesEngine("no-content")).toBe(false);
  });
});

describe("asksEnabled", () => {
  it("takes a question only when the engine can run and no answer is being written", () => {
    expect(asksEnabled(summarized, true)).toBe(true);
    expect(asksEnabled(summarized, false)).toBe(false);
    expect(asksEnabled({ ...summarized, chat: [turn("answering")] }, true)).toBe(false);
    expect(asksEnabled({ ...summarized, chat: [turn("done")] }, true)).toBe(true);
  });
});

describe("questionAfterStop", () => {
  it("puts the stopped question back only into an empty box, and only for a stop this panel asked for", () => {
    expect(questionAfterStop("How much?", "")).toBe("How much?");
    expect(questionAfterStop("How much?", "  \n")).toBe("How much?");
    expect(questionAfterStop("How much?", "a draft")).toBeNull();
    expect(questionAfterStop(null, "")).toBeNull();
  });
});

describe("switchDraft", () => {
  it("keeps each tab's draft and gives the box the draft of the tab shown", () => {
    const drafts = new Map<number, string>();
    expect(switchDraft(drafts, 1, 2, "about page one")).toBe("");
    expect(switchDraft(drafts, 2, 1, "about page two")).toBe("about page one");
    expect(switchDraft(drafts, 1, 2, "")).toBe("about page two");
    expect(drafts.size).toBe(0);
  });

  it("leaves the box alone when the same tab is watched again, and empties it when no tab is", () => {
    const drafts = new Map<number, string>();
    expect(switchDraft(drafts, 3, 3, "still typing")).toBe("still typing");
    expect(switchDraft(drafts, 3, null, "half a question")).toBe("");
    expect(switchDraft(drafts, null, 3, "")).toBe("half a question");
  });

  it("keeps no draft of whitespace", () => {
    const drafts = new Map<number, string>();
    switchDraft(drafts, 1, 2, "  \n");
    expect(drafts.has(1)).toBe(false);
  });
});

describe("atScrollEnd", () => {
  it("counts the end and a little before it, not a reader who scrolled up", () => {
    expect(atScrollEnd({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })).toBe(true);
    expect(atScrollEnd({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 })).toBe(true);
    expect(atScrollEnd({ scrollHeight: 1000, scrollTop: 400, clientHeight: 400 })).toBe(false);
    expect(atScrollEnd({ scrollHeight: 300, scrollTop: 0, clientHeight: 400 })).toBe(true);
  });
});
