// A passage the reader selected, summarized instead of the whole page. Pure:
// the content script hands in the live Document (or the text a context menu
// already has), and gets back text shaped like an extracted article.

import type { ExtractedArticle } from "./index";

/**
 * The shortest selection worth summarizing, in characters after whitespace
 * is normalized. Below it the panel offers no "Summarize selection" and a
 * menu click says to select a longer passage.
 */
export const MIN_SELECTION_CHARS = 80;

/** The page a selection was made on: its title goes with the passage, its language too when the page declares one. */
export interface SelectionPage {
  title: string;
  lang?: string;
}

// Text fields whose selected range is readable; a password field never is.
const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "tel"]);

/**
 * The text the reader has selected: the selected range of a focused
 * textarea or text input (a document selection does not reach inside one),
 * otherwise the document's selection. Nothing while any other input has
 * focus: Chrome reports a focused password field's selection as its mask
 * characters, which are no text to summarize. Trimmed; empty when nothing
 * is selected.
 */
export function readSelection(doc: Document): string {
  const active = doc.activeElement;
  if (active && isTextField(active)) {
    const { selectionStart: start, selectionEnd: end, value } = active;
    return start !== null && end !== null && end > start ? value.slice(start, end).trim() : "";
  }
  if (selectionBlocked(doc)) {
    return "";
  }
  return (doc.getSelection?.()?.toString() ?? "").trim();
}

/**
 * Whether readSelection refuses to read: an input that is not a text field
 * (a password field among them) has focus. A refusal is not an empty
 * selection: nothing else (the menu's own copy of the text) stands in for it.
 */
export function selectionBlocked(doc: Document): boolean {
  const active = doc.activeElement;
  return !!active && active.tagName.toUpperCase() === "INPUT" && !isTextField(active);
}

function isTextField(element: Element): element is HTMLTextAreaElement | HTMLInputElement {
  const tag = element.tagName.toUpperCase();
  if (tag === "TEXTAREA") {
    return true;
  }
  return tag === "INPUT" && TEXT_INPUT_TYPES.has((element.getAttribute("type") ?? "text").toLowerCase());
}

/**
 * Whitespace normalized the way extraction leaves an article: each line's
 * runs of spaces collapsed, empty lines dropped, and the lines (a selection
 * puts one block per line: paragraphs, list items, headings) joined by a
 * blank line.
 */
export function normalizeSelection(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n\n");
}

/** A selection as the article a summary is written from, under the title of the page it came from. */
export function selectionArticle(text: string, page: SelectionPage): ExtractedArticle {
  const article: ExtractedArticle = { title: page.title.replace(/\s+/g, " ").trim(), text: normalizeSelection(text) };
  if (page.lang) {
    article.lang = page.lang;
  }
  return article;
}

/**
 * Whether the content script tells the panel about a new selection length:
 * when it crosses MIN_SELECTION_CHARS either way, or changes while at or
 * above it. Changes below the minimum say nothing the panel acts on.
 */
export function selectionNoticeDue(last: number, next: number): boolean {
  const wasEnough = last >= MIN_SELECTION_CHARS;
  const isEnough = next >= MIN_SELECTION_CHARS;
  return wasEnough !== isEnough || (isEnough && next !== last);
}
