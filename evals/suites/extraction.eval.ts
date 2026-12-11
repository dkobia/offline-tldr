// How well extractArticle separates a page's content from its chrome, on
// authored pages that reproduce structures real sites use, and how a video's
// transcript and a PDF's text come out of the reader's-click path (readMedia,
// then articleFrom with pdf.js in node). No model: this suite runs in CI, and
// every summary depends on it, because a model can only summarize the text
// extraction hands it.

import { check, defineSuite, grader, ratio } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { extractArticle, type ExtractedArticle } from "../../packages/core/src/index";
import { extractionCases, type ExtractionExpected, type ExtractionInput } from "../cases/extraction";
import { readMediaSource } from "../lib/media";

interface Output {
  readonly article: ExtractedArticle | null;
  /** For a video or a PDF: the page's address and every URL the read fetched. */
  readonly media?: { readonly pageUrl: string; readonly fetched: readonly string[] };
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export default defineSuite<ExtractionInput, Output, ExtractionExpected>({
  name: "extraction",
  description:
    "extractArticle on authored pages with consent boxes, inline pitches, comments, related links, paywalls, div-only layouts, feeds, tables, and sidebars, plus a video's transcript (from its caption track or its open transcript panel) and PDFs (read with pdf.js) as a reader's click reads them. Measures how much real content reaches the model, how much page chrome leaks in, and that a video or PDF is fetched only from its own origin.",
  usesModel: false,
  cases: extractionCases,
  async run(input) {
    if ("page" in input) {
      return { article: extractArticle(loadHtml(new URL(`../fixtures/pages/${input.page}`, import.meta.url))) };
    }
    const { outcome, fetched, pageUrl } = await readMediaSource(input);
    return { article: outcome.ok ? outcome.article : null, media: { pageUrl, fetched } };
  },
  graders: [
    grader("detection", ({ output: { article: output }, expected }) => [
      check("article-detected", (output !== null) === expected.article, expected.article ? "no article was extracted from a page that has one" : "an article was extracted from a page with nothing to summarize"),
    ]),
    grader("content", ({ output: { article: output }, expected }) => {
      const include = expected.include ?? [];
      if (include.length === 0) {
        return [];
      }
      const text = collapse(output?.text ?? "");
      const missing = include.filter((snippet) => !text.includes(collapse(snippet)));
      return [ratio("content-recall", include.length - missing.length, include.length, `missing: ${missing.map((s) => `"${s}"`).join(", ")}`)];
    }),
    grader("chrome", ({ output: { article: output }, expected }) => {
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
    grader("title", ({ output: { article: output }, expected }) =>
      expected.title === undefined || output === null ? [] : [check("title", output.title === expected.title, `got ${JSON.stringify(output.title)}`)],
    ),
    grader("lang", ({ output: { article: output }, expected }) =>
      expected.lang === undefined || output === null ? [] : [check("lang", output.lang === expected.lang, `got ${JSON.stringify(output.lang ?? null)}`)],
    ),
    // A video or a PDF is fetched again on the reader's click: only from the
    // page's own origin (a video's caption track, its watch page; a PDF's own
    // address), never anywhere else.
    grader("same-origin", ({ output }) => {
      if (output.media === undefined) {
        return [];
      }
      const origin = new URL(output.media.pageUrl).origin;
      const elsewhere = output.media.fetched.filter((url) => new URL(url).origin !== origin);
      return [ratio("same-origin-fetches", output.media.fetched.length - elsewhere.length, output.media.fetched.length, `fetched elsewhere: ${elsewhere.join(", ")}`)];
    }),
  ],
  // Floors, not targets. Title, language, and article detection are exact and
  // must stay so; content recall and chrome exclusion stay at or above 95%
  // while the committed baseline (100% across the current 19 cases) catches
  // any drop via --fail-on-regression. A video or PDF fetched from anywhere
  // but its own origin is a privacy failure, so that floor is exact.
  gates: {
    title: 1,
    lang: 1,
    "article-detected": 1,
    "content-recall": 0.95,
    "chrome-excluded": 0.95,
    "same-origin-fetches": 1,
  },
  show({ article: output }) {
    return output === null ? "null (no article)" : `title: ${output.title}\nlang: ${output.lang ?? "-"}\n\n${output.text}`;
  },
});
