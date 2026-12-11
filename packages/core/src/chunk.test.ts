import { describe, expect, it } from "vitest";
import {
  DEFAULT_INPUT_CHAR_BUDGET,
  MAX_INPUT_CHAR_BUDGET,
  MIN_INPUT_CHAR_BUDGET,
  fitLines,
  fitToBudget,
  planBudget,
  splitIntoParts,
  splitIntoSpans,
  outputTokenCap,
} from "./chunk";

describe("fitToBudget", () => {
  it("returns text unchanged when it fits", () => {
    const result = fitToBudget("short text", 100);
    expect(result).toEqual({ text: "short text", truncated: false });
  });

  it("truncates on a paragraph boundary", () => {
    const text = ["a".repeat(40), "b".repeat(40), "c".repeat(40)].join("\n\n");
    const result = fitToBudget(text, 90);
    expect(result.truncated).toBe(true);
    expect(result.text).toBe(["a".repeat(40), "b".repeat(40)].join("\n\n"));
  });

  it("hard-cuts a single paragraph larger than the budget", () => {
    const result = fitToBudget("x".repeat(500), 100);
    expect(result.truncated).toBe(true);
    expect(result.text).toBe("x".repeat(100));
  });
});

describe("fitToBudget with no room", () => {
  it("keeps nothing for a budget of zero or less", () => {
    const block = "one long block without paragraph breaks ".repeat(20);
    expect(fitToBudget(block, 0).text).toBe("");
    // A negative budget must not count from the end (slice(0, -40) keeps nearly all of it).
    expect(fitToBudget(block, -40).text).toBe("");
  });
});

describe("outputTokenCap", () => {
  it("adds flat thinking headroom to the words-to-tokens estimate", () => {
    expect(outputTokenCap(150)).toBe(150 * 4 + 4096);
    expect(outputTokenCap(150, 0)).toBe(600);
  });
});

describe("planBudget", () => {
  const cap = outputTokenCap(150);

  it("falls back to the defaults when the runtime reports no context", () => {
    const expected = { inputChars: DEFAULT_INPUT_CHAR_BUDGET, outputTokens: cap };
    expect(planBudget({ contextTokens: null, maxWords: 150 })).toEqual(expected);
    expect(planBudget({ contextTokens: Number.NaN, maxWords: 150 })).toEqual(expected);
  });

  it("gives the article what is left after the full generation cap and prompt overhead", () => {
    // 32k context: (32768 - (150*4 + 4096) - 256) * 4
    expect(planBudget({ contextTokens: 32_768, maxWords: 150 })).toEqual({
      inputChars: (32_768 - 4696 - 256) * 4,
      outputTokens: cap,
    });
  });

  it("gives an 8k context less than the old fixed default, never more than fits", () => {
    const { inputChars, outputTokens } = planBudget({ contextTokens: 8192, maxWords: 150 });
    expect(inputChars).toBeLessThan(DEFAULT_INPUT_CHAR_BUDGET);
    expect(inputChars).toBeGreaterThan(MIN_INPUT_CHAR_BUDGET);
    expect(outputTokens).toBe(cap);
  });

  it("floors the article on a context too small for the cap and shrinks the cap to what remains", () => {
    const { inputChars, outputTokens } = planBudget({ contextTokens: 4096, maxWords: 150 });
    expect(inputChars).toBe(MIN_INPUT_CHAR_BUDGET);
    expect(outputTokens).toBeLessThan(cap);
    expect(Math.ceil(inputChars / 4) + 256 + outputTokens).toBeLessThanOrEqual(4096);
  });

  it("lets the input yield below its floor so tiny contexts still never overlap", () => {
    for (const contextTokens of [512, 1024, 1400]) {
      const { inputChars, outputTokens } = planBudget({ contextTokens, maxWords: 150 });
      expect(outputTokens).toBe(256);
      expect(inputChars).toBeLessThan(MIN_INPUT_CHAR_BUDGET);
      expect(Math.ceil(inputChars / 4) + 256 + outputTokens).toBeLessThanOrEqual(contextTokens);
    }
    expect(planBudget({ contextTokens: 512, maxWords: 150 }).inputChars).toBe(0);
  });

  it("reserves no thinking headroom for a model that does not reason, so a 6k window holds a real article", () => {
    // Chrome's built-in model: about 6k tokens, no thinking mode.
    const thinking = planBudget({ contextTokens: 6144, maxWords: 150 });
    const plain = planBudget({ contextTokens: 6144, maxWords: 150, reasoning: false });
    expect(thinking.inputChars).toBe((6144 - cap - 256) * 4);
    expect(plain).toEqual({ inputChars: (6144 - 600 - 256) * 4, outputTokens: 600 });
    expect(plain.inputChars).toBeGreaterThan(4 * thinking.inputChars);
    // The unknown-context fallback is unaffected.
    expect(planBudget({ contextTokens: null, maxWords: 150, reasoning: false })).toEqual({ inputChars: 20_000, outputTokens: 600 });
  });

  it("caps huge contexts so prompt processing stays bounded", () => {
    expect(planBudget({ contextTokens: 262_144, maxWords: 150 }).inputChars).toBe(MAX_INPUT_CHAR_BUDGET);
  });

  it("sends the whole 41k-character reference article on a 262k context", () => {
    const { inputChars } = planBudget({ contextTokens: 262_144, maxWords: 150 });
    expect(fitToBudget("x".repeat(40_866), inputChars).truncated).toBe(false);
  });
});

describe("fitLines", () => {
  it("trims on a line boundary", () => {
    expect(fitLines("- one\n- two\n- three", 11)).toEqual({ text: "- one\n- two", truncated: true });
    expect(fitLines("- one", 11)).toEqual({ text: "- one", truncated: false });
  });
});

describe("splitIntoParts", () => {
  const paragraph = (label: string, length: number) => `${label} ${"x".repeat(length - label.length - 2)}.`;

  it("returns text that fits as one part", () => {
    expect(splitIntoParts("short\n\ntext", 100)).toEqual(["short\n\ntext"]);
  });

  it("packs whole paragraphs, in order, within the bound", () => {
    const paragraphs = Array.from({ length: 30 }, (_, i) => paragraph(`p${i}`, 90 + (i % 7) * 13));
    const text = paragraphs.join("\n\n");
    const parts = splitIntoParts(text, 600);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(600);
    }
    expect(parts.join("\n\n")).toBe(text);
  });

  it("balances parts instead of leaving a scrap at the end", () => {
    const text = Array.from({ length: 11 }, (_, i) => paragraph(`p${i}`, 100)).join("\n\n");
    // 11 paragraphs of 100 (1120 chars) in parts of at most 1000: two parts of about half each, not 1000 + 100.
    const lengths = splitIntoParts(text, 1000).map((part) => part.length);
    expect(lengths).toHaveLength(2);
    expect(Math.min(...lengths)).toBeGreaterThan(400);
  });

  it("starts a part at a heading once the current part is well under way", () => {
    const body = (i: number) => paragraph(`p${i}`, 100);
    const text = [body(0), body(1), body(2), body(3), "Second section", body(4), body(5), body(6), body(7), body(8)].join("\n\n");
    const parts = splitIntoParts(text, 700);
    expect(parts.some((part) => part.startsWith("Second section"))).toBe(true);
  });

  it("uses no more parts than the bound requires, however many headings there are", () => {
    const sections = Array.from({ length: 12 }, (_, i) => [`Section ${i + 1}`, paragraph(`a${i}`, 300), paragraph(`b${i}`, 300)].join("\n\n"));
    const text = sections.join("\n\n");
    const parts = splitIntoParts(text, 4000);
    expect(parts).toHaveLength(Math.ceil(text.length / 4000));
    expect(parts.slice(1).every((part) => part.startsWith("Section "))).toBe(true);
  });

  it("never lets a heading push the rest past the parts left", () => {
    // 181 chars at a bound of 100: [70, H, 20] and [80] fit in two parts; a break at the heading would need three.
    const [a, b, c] = [`${"a".repeat(69)}.`, `${"b".repeat(19)}.`, `${"c".repeat(79)}.`];
    const text = [a, "H", b, c].join("\n\n");
    expect(splitIntoParts(text, 100)).toEqual([[a, "H", b].join("\n\n"), c]);
  });

  it("still uses the fewest parts with a heading just before the midpoint", () => {
    const body = (i: number) => paragraph(`p${i}`, 100);
    const text = [...Array.from({ length: 7 }, (_, i) => body(i)), "Second section", ...Array.from({ length: 10 }, (_, i) => body(i + 7))].join("\n\n");
    expect(splitIntoParts(text, 1000)).toHaveLength(2);
  });

  it("fills each part to the bound when asked", () => {
    const text = Array.from({ length: 10 }, (_, i) => paragraph(`p${i}`, 100)).join("\n\n");
    expect(splitIntoParts(text, 700, { fill: true }).map((part) => part.length)).toEqual([610, 406]);
  });

  it("balances without ever taking more parts than filling to the bound", () => {
    // Deterministic layouts of sentence paragraphs and headings of varied sizes.
    let seed = 7;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    for (let layout = 0; layout < 300; layout += 1) {
      const bound = 600 + Math.floor(next() * 1400);
      const paragraphs = Array.from({ length: 10 + Math.floor(next() * 60) }, (_, i) =>
        next() < 0.15 ? `Heading ${i}` : paragraph(`p${i}`, 20 + Math.floor(next() * bound * 0.6)),
      );
      const text = paragraphs.join("\n\n");
      const balanced = splitIntoParts(text, bound);
      expect(balanced).toHaveLength(splitIntoParts(text, bound, { fill: true }).length);
      expect(balanced.every((part) => part.length <= bound)).toBe(true);
      expect(balanced.join("\n\n")).toBe(text);
    }
  });

  it("does not treat a short sentence as a heading", () => {
    const body = (i: number) => paragraph(`p${i}`, 100);
    const text = [body(0), body(1), body(2), body(3), "It rained.", body(4), body(5), body(6), body(7), body(8)].join("\n\n");
    expect(splitIntoParts(text, 700).some((part) => part.startsWith("It rained."))).toBe(false);
  });

  it("keeps a short paragraph with the oversized one after it", () => {
    const parts = splitIntoParts(`Label\n\n${"x".repeat(250)}`, 100);
    expect(parts[0]).toBe(`Label\n\n${"x".repeat(93)}`);
    expect(parts.join("")).toBe(`Label\n\n${"x".repeat(250)}`);
  });

  it("cuts only a paragraph larger than a whole part", () => {
    const text = ["a".repeat(50), "b".repeat(250), "c".repeat(50)].join("\n\n");
    const parts = splitIntoParts(text, 100);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(100);
    }
    expect(parts.join("").replace(/\n/g, "")).toBe(text.replace(/\n/g, ""));
    // 50 characters is no short label at this bound: it keeps its own part.
    expect(parts[0]).toBe("a".repeat(50));
  });

  it("rejects a non-positive bound", () => {
    expect(() => splitIntoParts("text", 0)).toThrow(RangeError);
  });
});

describe("splitIntoSpans", () => {
  /** Every span ends where its part's last characters are in the text, and the parts' texts are splitIntoParts'. */
  function expectEnds(text: string, maxChars: number, fill = false): void {
    const spans = splitIntoSpans(text, maxChars, { fill });
    expect(spans.map((span) => span.text)).toEqual(splitIntoParts(text, maxChars, { fill }));
    let previous = 0;
    for (const span of spans) {
      expect(span.end).toBeGreaterThan(previous);
      // A part's tail (after any blank line joining a cut paragraph's pieces) ends exactly at `end`.
      const tail = span.text.split("\n\n").at(-1) ?? "";
      expect(text.slice(span.end - tail.length, span.end)).toBe(tail);
      previous = span.end;
    }
    expect(spans.at(-1)?.end).toBe(text.length);
  }

  it("ends one part that fits at the text's end", () => {
    expect(splitIntoSpans("short", 100)).toEqual([{ text: "short", end: 5 }]);
  });

  it("ends each part where its last paragraph ends", () => {
    const text = ["a".repeat(40), "b".repeat(40), "c".repeat(40), "d".repeat(40)].join("\n\n");
    const spans = splitIntoSpans(text, 90);
    expect(spans.map((span) => span.end)).toEqual([82, text.length]);
    expect(text.slice(0, spans[0]?.end)).toBe(spans[0]?.text);
    expectEnds(text, 90);
  });

  it("ends the pieces of a cut paragraph, and a lead that rides with one, where they are in the text", () => {
    const text = `Intro paragraph.\n\nLabel\n\n${"x".repeat(250)}\n\nTail paragraph.`;
    expectEnds(text, 100);
    expectEnds(text, 100, true);
    const single = "y".repeat(1_000);
    expect(splitIntoSpans(single, 300, { fill: true }).map((span) => span.end)).toEqual([300, 600, 900, 1_000]);
  });

  it("keeps the ends right through blank runs and empty paragraphs", () => {
    expectEnds(`one\n\n\n\ntwo\n\n\nthree ${"z".repeat(120)}\n\nfour`, 60);
  });
});
