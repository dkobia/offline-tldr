import { describe, expect, it } from "vitest";
import { countWords } from "./words";

describe("countWords", () => {
  it("counts words, not punctuation or spaces", () => {
    expect(countWords("The river rose 1,840 meters - quickly, they said.")).toBe(8);
    expect(countWords("")).toBe(0);
    expect(countWords("  \n\n  ")).toBe(0);
  });

  it("counts runs of non-space characters without a segmenter", () => {
    expect(countWords("The river rose - quickly.\n\nThen fell.", null)).toBe(7);
    expect(countWords("   ", null)).toBe(0);
  });

  it("counts only the segments the segmenter calls words", () => {
    const segmenter = { segment: () => [{ isWordLike: true }, { isWordLike: false }, {}, { isWordLike: true }] };
    expect(countWords("anything", segmenter)).toBe(2);
  });
});
