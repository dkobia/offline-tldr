import { describe, expect, it } from "vitest";
import { buildPrompt } from "./prompt";
import type { SummaryRequest } from "./index";

const baseRequest: SummaryRequest = {
  article: { title: "Test Article", text: "Body text about a topic." },
  format: "bullets",
  maxWords: 150,
};

describe("buildPrompt", () => {
  it("includes the title, the article text, and the word cap", () => {
    const { system, user } = buildPrompt(baseRequest);
    expect(system).toContain("summarization assistant");
    expect(user).toContain("Title: Test Article");
    expect(user).toContain("Article:\nBody text about a topic.");
    expect(user).toContain("150 words");
    expect(user).toContain("bullet points");
  });

  it("omits the title line when the article has none", () => {
    const { user } = buildPrompt({ ...baseRequest, article: { title: "", text: "Body." } });
    expect(user).not.toContain("Title:");
  });

  it("varies the instruction per format", () => {
    expect(buildPrompt({ ...baseRequest, format: "executive" }).user).toContain("paragraph");
    expect(buildPrompt({ ...baseRequest, format: "one-liner" }).user).toContain("one single sentence");
  });

  it("asks the executive summary for a bold takeaway and spaced paragraphs", () => {
    const { user } = buildPrompt({ ...baseRequest, format: "executive" });
    expect(user).toContain("bold sentence");
    expect(user).toContain("separated by blank lines");
    expect(user).toContain("2 to 4 short paragraphs");
  });

  it("scales the executive paragraph count down for small word budgets", () => {
    const { user } = buildPrompt({ ...baseRequest, format: "executive", maxWords: 80 });
    expect(user).toContain("1 or 2 short paragraphs");
  });

  it("permits a comparison table for bullets and executive but not one-liner", () => {
    expect(buildPrompt({ ...baseRequest, format: "bullets" }).user).toContain("Markdown table");
    expect(buildPrompt({ ...baseRequest, format: "executive" }).user).toContain("Markdown table");
    expect(buildPrompt({ ...baseRequest, format: "one-liner" }).user).not.toContain("table");
  });

  it("caps the one-liner at 40 words even with a larger maxWords", () => {
    const { user } = buildPrompt({ ...baseRequest, format: "one-liner", maxWords: 400 });
    expect(user).toContain("40 words");
  });

  it("keeps the single-pass prompt exactly as recorded evals expect it", () => {
    const { user } = buildPrompt({ ...baseRequest, format: "one-liner" });
    expect(user).toBe("Summarize the article below in one single sentence of at most 40 words.\n\nTitle: Test Article\n\nArticle:\nBody text about a topic.");
  });
});

describe("buildPrompt for a long article's passes", () => {
  it("asks for notes on one part only, in order, within the word cap", () => {
    const { system, user } = buildPrompt({ ...baseRequest, pass: { kind: "notes", part: 2, parts: 4, words: 120 } });
    expect(system).toBe(buildPrompt(baseRequest).system);
    expect(user).toContain("part 2 of 4 of a long article");
    expect(user).toContain("this part only");
    expect(user).toContain("at most 5 Markdown bullet points");
    expect(user).toContain("at most 120 words in all");
    expect(user).toContain("stated as the text states them");
    expect(user).toContain("Leave out routine and repeated detail");
    expect(user).toContain("Title: Test Article");
    expect(user).toContain("Article part 2 of 4:\nBody text about a topic.");
    expect(user).not.toContain("150 words");
  });

  it("condenses several parts' notes, in order, within the word cap", () => {
    const { system, user } = buildPrompt({ ...baseRequest, pass: { kind: "condense", first: 3, last: 5, parts: 8, words: 180 } });
    expect(system).toBe(buildPrompt(baseRequest).system);
    expect(user).toContain("parts 3 to 5 of a long article of 8 parts, in order");
    expect(user).toContain("shorter notes");
    expect(user).toContain("at most 7 Markdown bullet points");
    expect(user).toContain("at most 180 words in all");
    expect(user).toContain("stated as the notes state them");
    const single = buildPrompt({ ...baseRequest, pass: { kind: "condense", first: 4, last: 4, parts: 8, words: 180 } });
    expect(single.user).toContain("taken from part 4 of a long article of 8 parts");
    expect(user).toContain("Notes:\nBody text about a topic.");
    expect(user).not.toContain("150 words");
  });

  it("combines the notes in the user's format and word cap", () => {
    const { system, user } = buildPrompt({ ...baseRequest, format: "executive", pass: { kind: "combine", parts: 3 } });
    expect(system).toBe(buildPrompt(baseRequest).system);
    expect(user).toContain("taken from the 3 parts of one long article, in order");
    expect(user).toContain("Summarize the whole article, from these notes, as an executive summary of at most 150 words");
    expect(user).toContain("Notes:\nBody text about a topic.");
    expect(user).not.toContain("Article:");
  });
});
