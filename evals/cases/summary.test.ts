import { describe, expect, it } from "vitest";
import { mentions } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { MIN_SELECTION_CHARS, extractArticle, normalizeSelection, summaryLanguageName } from "../../packages/core/src/index";
import { selectedText, summaryCases } from "./summary";

function articleText(page: string): string {
  const article = extractArticle(loadHtml(new URL(`../fixtures/articles/${page}`, import.meta.url)));
  if (!article) {
    throw new Error(`${page}: no article`);
  }
  return article.text;
}

describe("summary cases", () => {
  it("have unique ids, and anchor every fact in the article as extracted", () => {
    expect(new Set(summaryCases.map((c) => c.id)).size).toBe(summaryCases.length);
    for (const c of summaryCases) {
      const text = articleText(c.input.page);
      for (const fact of [...c.expected.facts, ...(c.expected.absent ?? [])]) {
        expect(text, `${c.id}: "${fact.anchor}"`).toContain(fact.anchor);
      }
    }
  });

  const languages = summaryCases.filter((c) => c.tags?.includes("summary-language"));

  it("set a language from the list on every summary-language case, never the article's own, with each name in the article's title or text", () => {
    expect(languages.length).toBeGreaterThanOrEqual(5);
    expect(new Set(languages.map((c) => c.input.format))).toEqual(new Set(["bullets", "one-liner", "custom"]));
    for (const c of languages) {
      const language = c.input.language;
      expect(summaryLanguageName(language), c.id).toBeDefined();
      const doc = loadHtml(new URL(`../fixtures/articles/${c.input.page}`, import.meta.url));
      expect(doc.documentElement.getAttribute("lang")?.split("-")[0], c.id).not.toBe(language);
      expect(c.expected.facts.some((fact) => fact.core), c.id).toBe(true);
      // A name may be in the title, which every prompt sends with the text.
      const extracted = extractArticle(doc);
      for (const name of c.expected.names ?? []) {
        expect(`${extracted?.title}\n${extracted?.text}`, `${c.id}: "${name}"`).toContain(name);
      }
    }
    // Every other case asks for the article's own language, as before the setting existed.
    expect(summaryCases.filter((c) => c.input.language !== undefined).every((c) => c.tags?.includes("summary-language"))).toBe(true);
  });

  const selections = summaryCases.flatMap((c) => ("selection" in c.input && c.input.selection ? [{ c, selection: c.input.selection }] : []));

  it("select passages a reader could summarize, holding at least one core fact and normalized as a selection is", () => {
    expect(selections.length).toBeGreaterThanOrEqual(4);
    for (const { c, selection } of selections) {
      const passage = selectedText(articleText(c.input.page), selection);
      expect(passage.length, c.id).toBeGreaterThanOrEqual(MIN_SELECTION_CHARS);
      expect(normalizeSelection(passage), c.id).toBe(passage);
      expect(c.expected.facts.some((fact) => fact.core && passage.includes(fact.anchor)), c.id).toBe(true);
    }
  });

  it("hold a selection's summary only to absent facts from outside it, in words the selection never uses", () => {
    for (const { c, selection } of selections) {
      const passage = selectedText(articleText(c.input.page), selection);
      expect(c.expected.absent?.length, c.id).toBeGreaterThan(0);
      for (const fact of c.expected.absent ?? []) {
        expect(passage, `${c.id}: "${fact.anchor}"`).not.toContain(fact.anchor);
        expect(mentions(passage, fact.says), `${c.id}: the selection says one of ${fact.says.join(", ")}`).toBe(false);
      }
    }
  });
});
