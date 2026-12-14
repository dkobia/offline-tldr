// Pure policy for the panel's "Ask about this page" section: when it shows,
// when a question can be asked, what each turn's status and error lines say,
// and the starter prompts. DOM-free so it is unit-testable; main.ts paints.

import { MAX_QUESTION_CHARS } from "@offline-tldr/core";
import type { ChatTurn, SummarizeErrorCode } from "@offline-tldr/shared";
import type { RunView } from "./tab-stream";

export { MAX_QUESTION_CHARS };

/** One-click questions offered while the thread is empty. */
export const STARTER_PROMPTS: readonly { label: string; question: string }[] = [
  {
    label: "Key numbers",
    question: "What are the key numbers on this page (amounts, counts, percentages, dates), and what does each one measure?",
  },
  { label: "Main criticisms", question: "What criticisms, risks, or limitations does this page raise?" },
  { label: "Action items", question: "What actions, recommendations, or next steps does this page give?" },
];

/** Shown under an answer that came from passages of a long page. */
export const EXCERPTED_NOTE = "Long page: answered from the passages most related to your question.";

/** Whether a turn's answer is still being written, which locks the question box. */
export function answering(view: RunView): boolean {
  const last = view.chat.at(-1);
  return last !== undefined && (last.status === "reading" || last.status === "answering");
}

/**
 * Whether the section shows: under a finished summary, or with a thread
 * (kept after a re-summarize of the same page failed) while no summary is
 * being written. A summary run hides it until the summary is done again.
 */
export function chatVisible(view: RunView): boolean {
  if (view.running) {
    return false;
  }
  return (view.done && view.markdown.length > 0) || view.chat.length > 0;
}

/** Whether a question can be asked: the background answers only under a finished summary. */
export function canAsk(view: RunView): boolean {
  return !view.running && view.done && view.markdown.length > 0;
}

/**
 * Whether the box, the starters, and Ask take a new question: the engine can
 * run (the same readiness that enables Summarize) and no answer is being
 * written. While one is, Ask is Stop and stays enabled.
 */
export function asksEnabled(view: RunView, engineReady: boolean): boolean {
  return engineReady && !answering(view);
}

/**
 * The question to put back in the box once a stop this panel asked for is
 * confirmed: the stopped question, unless the box has a draft in it.
 */
export function questionAfterStop(stopped: string | null, box: string): string | null {
  return stopped !== null && box.trim().length === 0 ? stopped : null;
}

/**
 * Where a draft belongs: a tab, and the page it showed when the draft was
 * typed (its page key, or null when the panel could not read the page then).
 */
export interface DraftPlace {
  tabId: number;
  page: string | null;
}

/** A question typed but not asked, kept for the place it was typed in. */
export interface Draft {
  page: string | null;
  text: string;
}

/**
 * Moves the question box from one place to the next and returns what the box
 * holds there, and the place it now belongs to. A draft stays with its tab and
 * its page: a tab left keeps its draft, a tab shown gets its own back, and a
 * tab that moved to another page loses it. A page that cannot be read right
 * now (a tab still loading) is not taken for another page. Drafts stay in the
 * panel's memory only.
 */
export function switchDraft(
  drafts: Map<number, Draft>,
  from: DraftPlace | null,
  to: { tabId: number; page: string | null } | null,
  box: string,
): { text: string; place: DraftPlace | null } {
  if (to === null) {
    if (from !== null) {
      keepDraft(drafts, from, box);
    }
    return { text: "", place: null };
  }
  if (from !== null && from.tabId === to.tabId) {
    const moved = from.page !== null && to.page !== null && from.page !== to.page;
    return { text: moved ? "" : box, place: { tabId: to.tabId, page: to.page ?? from.page } };
  }
  if (from !== null) {
    keepDraft(drafts, from, box);
  }
  const kept = drafts.get(to.tabId);
  drafts.delete(to.tabId);
  if (kept && (kept.page === null || to.page === null || kept.page === to.page)) {
    return { text: kept.text, place: { tabId: to.tabId, page: to.page ?? kept.page } };
  }
  return { text: "", place: { tabId: to.tabId, page: to.page } };
}

function keepDraft(drafts: Map<number, Draft>, place: DraftPlace, box: string): void {
  if (box.trim().length > 0) {
    drafts.set(place.tabId, { page: place.page, text: box });
  } else {
    drafts.delete(place.tabId);
  }
}

/** How close to the end of the scroller still counts as at the end, so a streaming answer is followed. */
export const FOLLOW_SLACK_PX = 48;

/** Whether a scroller is at (or within the slack of) its end: the reader has not scrolled up. */
export function atScrollEnd(scroller: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= FOLLOW_SLACK_PX;
}

/**
 * Whether the chat card's bottom edge is at (or above, within slack of) the
 * scroller's visible bottom edge. Measuring the chat card rather than
 * scroller.scrollHeight keeps auto-follow working even when a footer sits
 * below the chat card.
 */
export function atChatEnd(chatBottom: number, scrollerBottom: number): boolean {
  return chatBottom - scrollerBottom <= FOLLOW_SLACK_PX;
}

/** The starters show only on an empty thread, and only where a question can be asked. */
export function startersVisible(view: RunView): boolean {
  return canAsk(view) && view.chat.length === 0;
}

/** The question to send for what is in the box, or null when there is nothing to send. */
export function questionToSend(text: string): string | null {
  const question = text.trim();
  return question.length > 0 && question.length <= MAX_QUESTION_CHARS ? question : null;
}

/** Enter sends; Shift+Enter makes a new line, and an input method composing a word keeps its Enter. */
export function submitsOnKey(event: { key: string; shiftKey: boolean; isComposing: boolean }): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.isComposing;
}

/** The muted status line under a turn while it works. */
export function turnStatusText(turn: ChatTurn): string {
  switch (turn.status) {
    case "reading":
      return "Reading page…";
    case "answering":
      return "Answering…";
    case "done":
    case "error":
      return "";
  }
}

/** A failed turn's error line: plain words that say what to do next. */
export function turnErrorText(code: SummarizeErrorCode, message: string): string {
  const text: Record<SummarizeErrorCode, string> = {
    "page-unsupported": "This page can’t be read right now. Reload the tab and ask again.",
    "no-content": "No readable text was found on the page this time. Reload the tab and ask again.",
    "engine-unreachable": "The local model server isn’t reachable. Check the status above, then ask again.",
    "origin-forbidden": "The model server rejected the extension (set OLLAMA_ORIGINS and restart Ollama), then ask again.",
    unauthorized: "The model server wants an API key, or rejected the one in settings. Check the status above.",
    "model-missing": `The selected model isn’t available on the server: ${message}`,
    "model-unavailable": `${message}. Check the status above.`,
    "empty-summary": "The model finished without writing an answer (thinking models sometimes spend their whole output budget reasoning). Ask again, or pick a different model in settings.",
    // A summary's error only; a question never reads the selection.
    "selection-too-short": "Select a longer passage to summarize.",
    // A video or PDF read for the question: the background's own words say what went wrong.
    "needs-click": message,
    "transcript-unavailable": message,
    "pdf-unreadable": message,
    "engine-error": `The model server reported an error: ${message}`,
  };
  return text[code] ?? message;
}

/** Error codes that mean the engine itself is in trouble, so the panel probes it again and the header shows why. */
export function reprobesEngine(code: SummarizeErrorCode): boolean {
  return code === "engine-unreachable" || code === "origin-forbidden" || code === "unauthorized" || code === "model-unavailable";
}
