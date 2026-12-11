import { describe, expect, it } from "vitest";
import { mentions } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { extractArticle } from "../../packages/core/src/index";
import { STARTER_PROMPTS } from "../../packages/extension/panel/chat-view";
import { chatCases } from "./chat";

function pageText(page: string): string {
  const article = extractArticle(loadHtml(new URL(`../fixtures/articles/${page}`, import.meta.url)));
  if (!article) {
    throw new Error(`${page}: no article`);
  }
  return `${article.title}\n${article.text}`;
}

describe("chat cases", () => {
  it("have unique ids, and either facts to state or a question to decline", () => {
    expect(new Set(chatCases.map((c) => c.id)).size).toBe(chatCases.length);
    for (const c of chatCases) {
      expect(c.expected.decline ? c.expected.facts.length === 0 && c.expected.unanswered.length > 0 : c.expected.facts.length > 0).toBe(true);
    }
  });

  it("anchor every fact in the page as extracted", () => {
    for (const c of chatCases) {
      const text = pageText(c.input.page);
      for (const fact of c.expected.facts) {
        expect(text, `${c.id}: "${fact.anchor}"`).toContain(fact.anchor);
      }
    }
  });

  it("ask decline questions the page truly does not answer", () => {
    for (const c of chatCases.filter((c) => c.expected.decline)) {
      const text = pageText(c.input.page).toLowerCase();
      for (const word of c.expected.unanswered) {
        expect(text, `${c.id}: the page says "${word}"`).not.toContain(word.toLowerCase());
      }
    }
  });

  it("keep a retrieval case's answer out of its summary, so the passages are what is measured", () => {
    for (const c of chatCases.filter((c) => c.tags?.includes("retrieval"))) {
      for (const fact of c.expected.facts) {
        expect(mentions(c.input.summary, fact.says), `${c.id}: summary states ${fact.says[0]}`).toBe(false);
      }
    }
  });

  it("ask the starter prompts exactly as the panel sends them", () => {
    const starters = new Set(STARTER_PROMPTS.map((starter) => starter.question));
    const used = chatCases.filter((c) => c.tags?.includes("starter")).map((c) => c.input.question);
    expect(used.length).toBe(3);
    for (const question of used) {
      expect(starters.has(question)).toBe(true);
    }
  });
});
