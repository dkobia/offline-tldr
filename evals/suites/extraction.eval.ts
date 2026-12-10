// How well extractArticle separates a page's content from its chrome, on
// authored pages that reproduce structures real sites use. No model: this
// suite runs in CI, and every summary depends on it, because a model can only
// summarize the text extraction hands it.

import { check, defineSuite, grader, ratio } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { extractArticle, type ExtractedArticle } from "../../packages/core/src/index";
import { extractionCases, type ExtractionExpected, type ExtractionInput } from "../cases/extraction";

type Output = ExtractedArticle | null;

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export default defineSuite<ExtractionInput, Output, ExtractionExpected>({
  name: "extraction",
  description:
    "extractArticle on authored pages with consent boxes, inline pitches, comments, related links, paywalls, div-only layouts, feeds, tables, and sidebars. Measures how much real content reaches the model and how much page chrome leaks in.",
  usesModel: false,
  cases: extractionCases,
  async run(input) {
    return extractArticle(loadHtml(new URL(`../fixtures/pages/${input.page}`, import.meta.url)));
  },
  graders: [
    grader("detection", ({ output, expected }) => [
      check("article-detected", (output !== null) === expected.article, expected.article ? "no article was extracted from a page that has one" : "an article was extracted from a page with nothing to summarize"),
    ]),
    grader("content", ({ output, expected }) => {
      const include = expected.include ?? [];
      if (include.length === 0) {
        return [];
      }
      const text = collapse(output?.text ?? "");
      const missing = include.filter((snippet) => !text.includes(collapse(snippet)));
      return [ratio("content-recall", include.length - missing.length, include.length, `missing: ${missing.map((s) => `"${s}"`).join(", ")}`)];
    }),
    grader("chrome", ({ output, expected }) => {
      const exclude = expected.exclude ?? [];
      if (exclude.length === 0 || output === null) {
        return [];
      }
      const text = collapse(output.text);
      const leaked = exclude.filter((snippet) => text.includes(collapse(snippet)));
      return [ratio("chrome-excluded", exclude.length - leaked.length, exclude.length, `leaked: ${leaked.map((s) => `"${s}"`).join(", ")}`)];
    }),
    // Title and language are graded only when an article came out: a page
    // extraction missed is already counted by article-detected and content-recall.
    grader("title", ({ output, expected }) =>
      expected.title === undefined || output === null ? [] : [check("title", output.title === expected.title, `got ${JSON.stringify(output.title)}`)],
    ),
    grader("lang", ({ output, expected }) =>
      expected.lang === undefined || output === null ? [] : [check("lang", output.lang === expected.lang, `got ${JSON.stringify(output.lang ?? null)}`)],
    ),
  ],
  // Floors, not targets. Title, language, and article detection are exact and
  // must stay so; content recall and chrome exclusion stay at or above 95%
  // while the committed baseline (100% across the current 15 cases) catches
  // any drop via --fail-on-regression.
  gates: {
    title: 1,
    lang: 1,
    "article-detected": 1,
    "content-recall": 0.95,
    "chrome-excluded": 0.95,
  },
  show(output) {
    return output === null ? "null (no article)" : `title: ${output.title}\nlang: ${output.lang ?? "-"}\n\n${output.text}`;
  },
});
