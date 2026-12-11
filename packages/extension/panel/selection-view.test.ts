import { describe, expect, it } from "vitest";
import { MIN_SELECTION_CHARS } from "@offline-tldr/core";
import { createSelectionTracker, selectionOffered, truncatedNote } from "./selection-view";

describe("selectionOffered", () => {
  it("offers a selection of at least the minimum while no summary is being written", () => {
    expect(selectionOffered(MIN_SELECTION_CHARS, { running: false })).toBe(true);
    expect(selectionOffered(MIN_SELECTION_CHARS - 1, { running: false })).toBe(false);
    expect(selectionOffered(0, { running: false })).toBe(false);
    expect(selectionOffered(500, { running: true })).toBe(false);
  });
});

describe("truncatedNote", () => {
  it("says what was cut: the page's article, or the selection", () => {
    expect(truncatedNote(false)).toBe("Long page: the summary covers the beginning of the article.");
    expect(truncatedNote(true)).toBe("Long selection: the summary covers its beginning.");
  });
});

describe("createSelectionTracker", () => {
  it("starts each tab at no selection and takes the length asked on activation", () => {
    const tracker = createSelectionTracker();
    const token = tracker.watch(3);
    expect(tracker.chars()).toBe(0);
    expect(tracker.answer(token, 120)).toBe(true);
    expect(tracker.chars()).toBe(120);
    tracker.watch(4);
    expect(tracker.chars()).toBe(0);
  });

  it("drops an answer for an activation that was replaced", () => {
    const tracker = createSelectionTracker();
    const first = tracker.watch(3);
    tracker.watch(4);
    expect(tracker.answer(first, 120)).toBe(false);
    expect(tracker.chars()).toBe(0);
  });

  it("follows notices from the watched tab only", () => {
    const tracker = createSelectionTracker();
    tracker.watch(3);
    expect(tracker.notice(4, 200)).toBe(false);
    expect(tracker.notice(undefined, 200)).toBe(false);
    expect(tracker.chars()).toBe(0);
    expect(tracker.notice(3, 200)).toBe(true);
    expect(tracker.chars()).toBe(200);
  });

  it("keeps a notice over an older answer still on its way", () => {
    const tracker = createSelectionTracker();
    const token = tracker.watch(3);
    tracker.notice(3, 0);
    expect(tracker.answer(token, 150)).toBe(false);
    expect(tracker.chars()).toBe(0);
  });

  it("ignores everything while no tab is watched, and treats a malformed length as none", () => {
    const tracker = createSelectionTracker();
    const token = tracker.watch(null);
    expect(tracker.answer(token, 150)).toBe(false);
    tracker.watch(3);
    expect(tracker.notice(3, Number.NaN)).toBe(true);
    expect(tracker.chars()).toBe(0);
    expect(tracker.notice(3, -5)).toBe(true);
    expect(tracker.chars()).toBe(0);
  });
});
