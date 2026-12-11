import { describe, expect, it } from "vitest";
import { PASSAGE_GAP, selectPassages } from "./passages";

/** A filler paragraph that matches no question below, unique per index. */
function filler(index: number): string {
  return `Routine note ${index}: the team recorded the weather and the flow on arrival and photographed the bank from the fixed point.`;
}

function page(paragraphs: readonly string[]): string {
  return paragraphs.join("\n\n");
}

describe("selectPassages", () => {
  const paragraphs = [
    "Opening: this report sets out what the trust found along the river.",
    ...Array.from({ length: 20 }, (_, i) => filler(i + 1)),
    "A fish pass at the old weir would cost about 400,000 pounds but would help far fewer fish.",
    ...Array.from({ length: 20 }, (_, i) => filler(i + 21)),
    "Otters were recorded at 14 sites, up from 3 in 2012.",
    ...Array.from({ length: 5 }, (_, i) => filler(i + 41)),
  ];
  const text = page(paragraphs);

  it("returns text that fits unchanged", () => {
    expect(selectPassages(text, "fish pass", text.length)).toBe(text);
    expect(selectPassages("short", "anything", 10)).toBe("short");
  });

  it("returns nothing when there is no room", () => {
    expect(selectPassages(text, "fish pass", 0)).toBe("");
  });

  it("ranks the paragraph that matches the question first, then fills from the opening", () => {
    const selected = selectPassages(text, "What would a fish pass cost?", 600);
    expect(selected).toContain("fish pass at the old weir");
    expect(selected.startsWith(paragraphs[0] ?? "")).toBe(true);
    expect(selected).not.toContain("Otters");
    expect(selected.length).toBeLessThanOrEqual(600);
  });

  it("returns passages in page order with a gap marker between ones that were not adjacent", () => {
    const selected = selectPassages(text, "otters and the fish pass", 400);
    const fish = selected.indexOf("fish pass");
    const otters = selected.indexOf("Otters");
    expect(fish).toBeGreaterThanOrEqual(0);
    expect(otters).toBeGreaterThan(fish);
    const blocks = selected.split("\n\n");
    expect(blocks).toContain(PASSAGE_GAP);
    // Never a gap between two neighbours, never two gaps in a row.
    for (const [index, block] of blocks.entries()) {
      if (block === PASSAGE_GAP) {
        expect(blocks[index + 1]).not.toBe(PASSAGE_GAP);
        expect(index).toBeGreaterThan(0);
      }
    }
  });

  it("joins adjacent paragraphs without a gap marker", () => {
    const selected = selectPassages(text, "nothing matches xyzzy", 600);
    expect(selected).not.toContain(PASSAGE_GAP);
    expect(selected.startsWith(`${paragraphs[0]}\n\n${paragraphs[1]}`)).toBe(true);
  });

  it("falls back to the opening when no term matches, or the question is all framing words", () => {
    for (const query of ["xyzzy plugh", "What is this page about?", ""]) {
      const selected = selectPassages(text, query, 500);
      expect(selected.startsWith(paragraphs[0] ?? "")).toBe(true);
      expect(selected).not.toContain(PASSAGE_GAP);
    }
  });

  it("matches a number in the question verbatim, like a rare term", () => {
    const selected = selectPassages(text, "What happened in 2012?", 300);
    expect(selected).toContain("Otters");
    // A longer number containing the digits is not a match.
    const decoy = page(["Opening.", ...Array.from({ length: 10 }, (_, i) => filler(i)), "In 20125 nothing happened.", "Logged in 2012 for the first time."]);
    expect(selectPassages(decoy, "2012", 120)).toContain("Logged in 2012");
    expect(selectPassages(decoy, "2012", 120)).not.toContain("20125");
  });

  it("meets word forms through the crude stem", () => {
    const forms = page(["Opening.", ...Array.from({ length: 10 }, (_, i) => filler(i)), "Removing the weir is the first recommendation."]);
    expect(selectPassages(forms, "Why remove it?", 120)).toContain("Removing the weir");
  });

  it("never exceeds the budget, whatever the budget", () => {
    for (let budget = 1; budget < 2_000; budget += 37) {
      for (const query of ["fish pass", "otters 2012", "weather flow", "xyzzy"]) {
        expect(selectPassages(text, query, budget).length).toBeLessThanOrEqual(budget);
      }
    }
  });

  it("cuts an oversized paragraph so it never takes the whole budget", () => {
    const sentences = Array.from({ length: 40 }, (_, i) => `Sentence ${i} is about nothing in particular.`);
    sentences[30] = "The sensors cost 600,000 pounds.";
    const oversized = page(["Opening paragraph.", sentences.join(" ")]);
    const selected = selectPassages(oversized, "What did the sensors cost?", 400);
    expect(selected).toContain("The sensors cost 600,000 pounds.");
    expect(selected.startsWith("Opening paragraph.")).toBe(true);
    expect(selected.length).toBeLessThanOrEqual(400);
  });

  it("hard-cuts a paragraph with no line or sentence breaks", () => {
    const blob = page(["Opening.", "x".repeat(5_000)]);
    const selected = selectPassages(blob, "anything", 1_000);
    expect(selected.length).toBeLessThanOrEqual(1_000);
    expect(selected.startsWith("Opening.")).toBe(true);
  });
});
