// "View extracted text": what the panel shows of the text a summary was made
// from, and the DOM it is drawn with. The text is the page's, untrusted: it
// is set only as text (textContent), never parsed as HTML or Markdown, so
// whatever markup a page hides in it stays visible characters. The view
// model is pure; renderExtracted builds the nodes for main.ts to place.

import type { ExtractedText } from "@offline-tldr/shared";
import { formatCount } from "./summary-meta-view";

/** The toggle's words. */
export const EXTRACTED_TOGGLE = "View extracted text";

/**
 * Where the model stopped reading, between the text it read and the rest.
 * Short enough to stay on one line in a 320px panel's box, scroll bar and all.
 */
export const STOPPED_MARKER = "The model stopped here";

/** For a summary whose text is not kept (made by an older version, or let go to make room). */
export const EXTRACTED_UNAVAILABLE = "The text this summary was made from is not kept. Summarize again to see it.";

export const EXTRACTED_LOADING = "Loading…";

export type ExtractedView =
  | { kind: "loading" }
  | { kind: "unavailable"; text: string }
  | {
      kind: "text";
      title: string;
      /** What the model read. */
      read: string;
      /** What it did not read; empty when it read all that is kept. */
      unread: string;
      /** "The model read the first N of M words." when the model did not read it all. */
      readLine: string | null;
      /** Says the kept text stops short of the whole when it was too long to keep. */
      keptLine: string | null;
    };

export function extractedView(extracted: ExtractedText | null): ExtractedView {
  if (extracted === null) {
    return { kind: "unavailable", text: EXTRACTED_UNAVAILABLE };
  }
  const { text, readChars, totalChars, words, readWords } = extracted;
  const read = Math.max(0, Math.min(readChars, text.length));
  const unread = text.slice(read);
  return {
    kind: "text",
    title: extracted.title,
    // The marker stands between the two, so the blank lines on either side of it are not drawn.
    read: unread.trim().length > 0 ? text.slice(0, read).trimEnd() : text,
    unread: unread.trim().length > 0 ? unread.trimStart() : "",
    readLine: readChars < totalChars ? `The model read the first ${formatCount(readWords)} of ${formatCount(words)} words.` : null,
    keptLine: text.length < totalChars ? `Only the first ${formatCount(text.length)} characters are kept here.` : null,
  };
}

/** The body of the details: notes, then the title and the text in a scrolling box, every string set as text. */
export function renderExtracted(doc: Document, view: ExtractedView): HTMLElement {
  const body = doc.createElement("div");
  body.className = "extracted-body";
  if (view.kind !== "text") {
    const line = doc.createElement("p");
    line.className = "extracted-status";
    line.textContent = view.kind === "loading" ? EXTRACTED_LOADING : view.text;
    body.append(line);
    return body;
  }
  for (const note of [view.readLine, view.keptLine]) {
    if (note !== null) {
      const line = doc.createElement("p");
      line.className = "truncated-note";
      line.textContent = note;
      body.append(line);
    }
  }
  const box = doc.createElement("div");
  box.className = "extracted-text";
  // A scrolling box the keyboard can reach and a screen reader can name.
  box.tabIndex = 0;
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", "Extracted text");
  if (view.title.length > 0) {
    const title = doc.createElement("p");
    title.className = "extracted-title";
    title.textContent = view.title;
    box.append(title);
  }
  const read = doc.createElement("span");
  read.textContent = view.read;
  box.append(read);
  if (view.unread.length > 0) {
    const marker = doc.createElement("span");
    // Plain text, not a separator: a separator's words are not read out, and these say where the reading stopped.
    marker.className = "extracted-marker";
    marker.textContent = STOPPED_MARKER;
    const unread = doc.createElement("span");
    unread.className = "extracted-unread";
    unread.textContent = view.unread;
    box.append(marker, unread);
  }
  body.append(box);
  return body;
}
