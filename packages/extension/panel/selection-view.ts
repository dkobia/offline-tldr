// What the panel shows for the reader's selection: when "Summarize selection"
// is offered, how a selection summary is labeled, and which selection length
// applies to the watched tab. DOM-free so the races (a notice from another
// tab, an answer to an earlier activation) are unit-testable; main.ts only
// paints.

import { MIN_SELECTION_CHARS } from "@offline-tldr/core";
import type { RunView } from "./tab-stream";

/** The micro-label above a selection summary, so it never reads as the page's. */
export const SELECTION_LABEL = "From your selection";

/** "Summarize selection" shows while the watched tab has a selection worth summarizing and no summary is being written. */
export function selectionOffered(chars: number, view: Pick<RunView, "running">): boolean {
  return chars >= MIN_SELECTION_CHARS && !view.running;
}

/** The note on a summary whose text was cut to fit the most parts a run takes. */
export function truncatedNote(selection: boolean): string {
  return selection ? "Long selection: the summary covers its beginning." : "Long page: the summary covers the beginning of the article.";
}

/**
 * The selection length of the watched tab, from two sources: the answer to
 * the question asked when the panel activates a tab, and the notices the
 * tab's content script sends as the selection changes. A notice is newer
 * than any answer still on its way, so that answer is dropped; so is an
 * answer for an activation that has been replaced, and a notice from a tab
 * the panel is not watching.
 */
export interface SelectionTracker {
  /** Starts tracking a tab (null: none) at length 0; returns the token its length answer must carry. */
  watch(tabId: number | null): number;
  /** Applies the length asked for at activation; false (ignored) when stale. */
  answer(token: number, chars: number): boolean;
  /** Applies a selection-changed notice from a tab; false (ignored) when it is not the watched tab's. */
  notice(senderTabId: number | undefined, chars: number): boolean;
  chars(): number;
}

export function createSelectionTracker(): SelectionTracker {
  let tabId: number | null = null;
  let chars = 0;
  let token = 0;
  return {
    watch(next: number | null): number {
      tabId = next;
      chars = 0;
      token += 1;
      return token;
    },
    answer(asked: number, length: number): boolean {
      if (asked !== token || tabId === null) {
        return false;
      }
      chars = validLength(length);
      return true;
    },
    notice(sender: number | undefined, length: number): boolean {
      if (sender === undefined || sender !== tabId) {
        return false;
      }
      token += 1;
      chars = validLength(length);
      return true;
    },
    chars: () => chars,
  };
}

function validLength(length: unknown): number {
  return typeof length === "number" && Number.isFinite(length) && length > 0 ? Math.floor(length) : 0;
}
