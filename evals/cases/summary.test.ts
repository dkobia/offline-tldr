import { describe, expect, it } from "vitest";
import { mentions } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { MIN_SELECTION_CHARS, extractArticle, normalizeSelection } from "../../packages/core/src/index";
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
