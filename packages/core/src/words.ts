// Counts the words of a text, for what the panel says about a summary's
// source (how long the page was, how much of it the model read). Words are
// what the platform's word segmenter calls words, so a language written
// without spaces between words (Japanese, Chinese, Thai) is counted by its
// words rather than as a few long runs; a runtime without Intl.Segmenter
// counts runs of non-space characters instead.

/** What countWords needs of Intl.Segmenter (a fake one in tests). */
export interface WordSegmenter {
  segment(text: string): Iterable<{ isWordLike?: boolean }>;
}

const defaultSegmenter: WordSegmenter | null = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

/** The number of words in the text; 0 for none. */
export function countWords(text: string, segmenter: WordSegmenter | null = defaultSegmenter): number {
  if (segmenter === null) {
    return text.split(/\s+/u).filter((run) => run.length > 0).length;
  }
  let words = 0;
  for (const segment of segmenter.segment(text)) {
    if (segment.isWordLike === true) {
      words += 1;
    }
  }
  return words;
}
