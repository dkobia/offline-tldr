import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { MIN_SELECTION_CHARS, normalizeSelection, readSelection, selectionArticle, selectionBlocked, selectionNoticeDue } from "./selection";

/** A page whose document selection reads as `selected`; linkedom has no selection of its own. */
function page(body: string, selected = ""): Document {
  const { document } = parseHTML(`<!doctype html><html lang="en"><head><title>T</title></head><body>${body}</body></html>`);
  Object.defineProperty(document, "getSelection", { value: () => ({ toString: () => selected }) });
  return document;
}

function focus(doc: Document, selector: string): HTMLInputElement | HTMLTextAreaElement {
  const field = doc.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement;
  Object.defineProperty(doc, "activeElement", { value: field, configurable: true });
  return field;
}

describe("readSelection", () => {
  it("reads the document's selection, trimmed", () => {
    expect(readSelection(page("<p>One two</p>", "  One two \n"))).toBe("One two");
  });

  it("is empty when nothing is selected", () => {
    expect(readSelection(page("<p>One two</p>"))).toBe("");
  });

  it("reads the selected range of a focused textarea or text input", () => {
    const doc = page('<textarea>alpha beta gamma</textarea><input type="search" value="find this here">', "elsewhere");
    const area = focus(doc, "textarea");
    Object.assign(area, { value: "alpha beta gamma", selectionStart: 6, selectionEnd: 16 });
    expect(readSelection(doc)).toBe("beta gamma");
    const input = focus(doc, "input");
    Object.assign(input, { value: "find this here", selectionStart: 5, selectionEnd: 9 });
    expect(readSelection(doc)).toBe("this");
  });

  it("reads nothing from a focused field with no range selected", () => {
    const doc = page("<textarea>alpha</textarea>", "stale");
    Object.assign(focus(doc, "textarea"), { value: "alpha", selectionStart: 2, selectionEnd: 2 });
    expect(readSelection(doc)).toBe("");
  });

  it("never reads a password field, nor the mask characters a browser reports for it", () => {
    const doc = page('<input type="password" value="hunter2hunter2">', "••••••••••••••");
    Object.assign(focus(doc, "input"), { value: "hunter2hunter2", selectionStart: 0, selectionEnd: 14 });
    expect(readSelection(doc)).toBe("");
    // A refusal, which no other copy of the text may stand in for.
    expect(selectionBlocked(doc)).toBe(true);
  });

  it("is not blocked by a focused text field, or with nothing focused", () => {
    const doc = page('<textarea>alpha</textarea><input type="checkbox">', "elsewhere");
    expect(selectionBlocked(doc)).toBe(false);
    focus(doc, "textarea");
    expect(selectionBlocked(doc)).toBe(false);
    focus(doc, "input");
    expect(selectionBlocked(doc)).toBe(true);
  });
});

describe("selectionArticle", () => {
  it("normalizes whitespace like an extracted article: one block per line, a blank line between", () => {
    expect(normalizeSelection("  First   paragraph\n\n\n  Second\tline \r\n- item one\n- item  two\n")).toBe(
      "First paragraph\n\nSecond line\n\n- item one\n\n- item two",
    );
  });

  it("keeps the page's title and language", () => {
    expect(selectionArticle("Some  text", { title: " A\n page ", lang: "de" })).toEqual({ title: "A page", text: "Some text", lang: "de" });
    expect(selectionArticle("Some text", { title: "" })).toEqual({ title: "", text: "Some text" });
  });
});

describe("selectionNoticeDue", () => {
  const enough = MIN_SELECTION_CHARS;

  it("tells when the selection crosses the minimum either way", () => {
    expect(selectionNoticeDue(0, enough)).toBe(true);
    expect(selectionNoticeDue(enough, enough - 1)).toBe(true);
    expect(selectionNoticeDue(enough + 50, 0)).toBe(true);
  });

  it("tells when the count changes at or above the minimum", () => {
    expect(selectionNoticeDue(enough, enough + 1)).toBe(true);
    expect(selectionNoticeDue(enough + 1, enough + 1)).toBe(false);
  });

  it("says nothing about changes below the minimum", () => {
    expect(selectionNoticeDue(0, enough - 1)).toBe(false);
    expect(selectionNoticeDue(10, 20)).toBe(false);
  });
});
