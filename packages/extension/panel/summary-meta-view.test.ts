import { describe, expect, it } from "vitest";
import { READING_WORDS_PER_MINUTE, metaLine, minutesSaved, shortModelName } from "./summary-meta-view";

describe("minutesSaved", () => {
  it("is the source's reading time less the summary's, in whole minutes", () => {
    expect(minutesSaved(1840, 150)).toBe(7);
    expect(minutesSaved(READING_WORDS_PER_MINUTE * 2, 0)).toBe(2);
    expect(minutesSaved(100, 150)).toBe(0);
    // Under a whole minute saves nothing worth saying, though it would round up.
    expect(minutesSaved(240, 30)).toBe(0);
    expect(minutesSaved(READING_WORDS_PER_MINUTE + 30, 30)).toBe(1);
  });
});

describe("metaLine", () => {
  it("says the words, the time saved, the format, and the model", () => {
    expect(metaLine({ sourceWords: 1840, format: "Bullet points", model: "google/gemma-4-e4b" }, { selection: false, summaryWords: 150 })).toEqual({
      text: "1,840 words · saves about 7 min · Bullet points · gemma-4-e4b",
      title: "1,840 words · saves about 7 min · Bullet points · google/gemma-4-e4b",
    });
  });

  it("leaves out a saving under a minute, and calls a selection's words selected", () => {
    expect(metaLine({ sourceWords: 240, format: "One-liner", model: "Gemini Nano" }, { selection: true, summaryWords: 30 })?.text).toBe("240 selected words · One-liner · Gemini Nano");
    expect(metaLine({ sourceWords: 1 }, { selection: false, summaryWords: 0 })?.text).toBe("1 word");
  });

  it("says how much of a cut page the model read, and counts the saving from that part only", () => {
    // 100,000 words, of which the model read 13,000: the saving is (13,000 - 200) / 238, about 54 min, not 419.
    expect(metaLine({ sourceWords: 100_000, readWords: 13_000, format: "Bullet points" }, { selection: false, summaryWords: 200 })?.text).toBe(
      "13,000 of 100,000 words read · saves about 54 min · Bullet points",
    );
    // A selection cut to fit keeps its own wording.
    expect(metaLine({ sourceWords: 100_000, readWords: 13_000 }, { selection: true, summaryWords: 200 })?.text).toBe("13,000 of 100,000 selected words read · saves about 54 min");
    // A read count that is not fewer than the source's is the whole page.
    expect(metaLine({ sourceWords: 2000, readWords: 2000 }, { selection: false, summaryWords: 100 })?.text).toBe("2,000 words · saves about 8 min");
  });

  it("shows what is known and nothing for an entry from an older version", () => {
    expect(metaLine({ format: "Executive summary", model: "llama3.2:3b" }, { selection: false, summaryWords: 10 })?.text).toBe("Executive summary · llama3.2:3b");
    expect(metaLine({}, { selection: false, summaryWords: 10 })).toBeNull();
  });
});

describe("shortModelName", () => {
  it("names a vendor's model by its last part", () => {
    expect(shortModelName("google/gemma-4-e4b")).toBe("gemma-4-e4b");
    expect(shortModelName("Gemini Nano")).toBe("Gemini Nano");
    expect(shortModelName("odd/")).toBe("odd/");
  });
});
