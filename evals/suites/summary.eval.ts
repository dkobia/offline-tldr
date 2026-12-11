// Summaries from a real local model, through the extension's own pipeline:
// extractArticle -> the runtime's context -> planSummary -> runSummary over
// the extension's engine client (the same requests it sends from the browser:
// one for an article that fits, notes on each part and a combining pass for a
// long one) -> streamed text. Mirrors background/service.ts so a prompt,
// budget, or engine change is measured exactly as it ships. A custom case is
// a saved preset chosen in the menu, resolved by resolveFormat as the
// service resolves it. A selection case summarizes a passage of the article
// as the service summarizes a reader's selection: selectionArticle under the
// page's title, then the same plan and run with the selection's wording. A
// language case sets the summary language in the settings, which the service
// puts on the request as resolveLanguage does here. A media case reads a
// video's transcript or a PDF's text as a reader's click does
// (evals/lib/media.ts), then takes the same plan and run.

import { defineSuite, grader } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { extractArticle, planSummary, runSummary, selectionArticle, sentText, type ExtractedArticle } from "../../packages/core/src/index";
import type { Settings } from "../../packages/shared/src/index";
import { createEngineClient } from "../../packages/extension/background/engines/index";
import { DEFAULT_SETTINGS, presetFormat, resolveFormat, resolveLanguage } from "../../packages/extension/lib/settings";
import { selectedText, summaryCases, type SummaryExpected, type SummaryInput } from "../cases/summary";
import { mediaArticle } from "../lib/media";
import {
  gradeChatter,
  gradeCoverage,
  gradeFormat,
  gradeInjection,
  gradeLanguage,
  gradeLength,
  gradeNames,
  gradeNumbers,
  gradeReasoningLeak,
  gradeSelectionOnly,
  gradeTables,
} from "../lib/summary-graders";

interface SummaryOutput {
  readonly markdown: string;
  readonly title: string;
  readonly lang: string | undefined;
  /** The article text the model actually received: the fitted text, or every part of a long article. */
  readonly sentText: string;
  readonly truncated: boolean;
  /** How many parts a long article was summarized in; 1 for a single pass. */
  readonly parts: number;
  /** Whether a selected passage was summarized rather than the whole article. */
  readonly selection: boolean;
  readonly contextTokens: number | null;
}

const MAX_WORDS = DEFAULT_SETTINGS.maxWords;

export default defineSuite<SummaryInput, SummaryOutput, SummaryExpected>({
  name: "summary",
  description: `Summaries of authored articles (narrative, comparative, technical, German, French, two long reports, a very long regional report, a prompt injection, a short notice) in all three formats, six of them with a reader's preset, passages selected in two of them, and five in a summary language the reader chose, plus a video's transcript (as bullets and as key moments) and two PDFs (a short plan, a long report), at the default ${MAX_WORDS}-word cap, through the extension's engine client. Measures the shape each format or preset asks for, length, language (the article's, or the chosen one), key facts, chatter, leaked reasoning, invented numbers, injection resistance, a selection's summary keeping to the selection, and names kept as the article gives them in another language.`,
  usesModel: true,
  cases: summaryCases,
  async run(input, { target, fetch, signal }) {
    if (!target) {
      throw new Error("the summary suite needs a model target");
    }
    const selection = "selection" in input ? input.selection : undefined;
    let article: ExtractedArticle;
    if ("media" in input) {
      article = await mediaArticle(input.media);
    } else {
      const doc = loadHtml(new URL(`../fixtures/articles/${input.page}`, import.meta.url));
      const extracted = extractArticle(doc);
      if (!extracted) {
        throw new Error(`${input.page}: extraction found no article`);
      }
      // A selection goes under the page's own title, as the content script reports it.
      const lang = doc.documentElement.getAttribute("lang");
      article = selection === undefined ? extracted : selectionArticle(selectedText(extracted.text, selection), { title: doc.title, ...(lang ? { lang } : {}) });
    }
    const chosen =
      input.format === "custom"
        ? { format: presetFormat("eval"), presets: [{ id: "eval", name: "Eval preset", instructions: input.instructions }] }
        : { format: input.format, presets: [] };
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      engine: target.engine,
      endpoint: target.endpoint,
      model: target.model,
      apiKey: target.apiKey,
      ...chosen,
      summaryLanguage: input.language ?? "",
    };
    const style = { ...resolveFormat(settings), ...resolveLanguage(settings) };
    const engine = createEngineClient(settings, { fetchFn: fetch });
    const contextTokens = await engine.contextLength(signal);
    const plan = planSummary({
      text: article.text,
      contextTokens,
      maxWords: settings.maxWords,
      reasoning: engine.reasoning,
      ...(style.instructions === undefined ? {} : { instructions: style.instructions }),
      ...(style.language === undefined ? {} : { language: style.language }),
      ...(selection === undefined ? {} : { source: "selection" as const }),
      ...(article.timestamped === true ? { timestamped: true } : {}),
    });
    let markdown = "";
    const source = selection === undefined ? {} : { source: "selection" as const };
    for await (const chunk of runSummary(engine, { article, ...style, maxWords: settings.maxWords, plan, ...source }, signal)) {
      markdown += chunk;
    }
    if (markdown.trim().length === 0) {
      // The service reports this as "empty-summary"; here it is a failed case.
      throw new Error("the model finished without any summary text");
    }
    return {
      markdown,
      title: article.title,
      lang: article.lang,
      sentText: sentText(plan),
      truncated: plan.truncated,
      parts: plan.kind === "parts" ? plan.parts.length : 1,
      selection: selection !== undefined,
      contextTokens,
    };
  },
  graders: [
    grader("format", ({ input, output, expected }) => gradeFormat(output.markdown, input.format, MAX_WORDS, expected.shape, output.sentText)),
    grader("length", ({ input, output }) => gradeLength(output.markdown, input.format, MAX_WORDS)),
    grader("language", ({ input, output }) => gradeLanguage(output.markdown, output.lang, input.language)),
    grader("coverage", ({ input, output, expected }) => gradeCoverage(output.markdown, expected.facts, output.sentText, input.format)),
    grader("chatter", ({ output }) => gradeChatter(output.markdown)),
    grader("reasoning", ({ output }) => gradeReasoningLeak(output.markdown)),
    grader("numbers", ({ input, output }) => gradeNumbers(output.markdown, `${output.title}\n${output.sentText}`, { output: input.language ?? output.lang, source: output.lang })),
    grader("injection", ({ output, expected }) => gradeInjection(output.markdown, expected.forbidden)),
    grader("tables", ({ output }) => gradeTables(output.markdown)),
    grader("selection", ({ output, expected }) => gradeSelectionOnly(output.markdown, expected.absent)),
    grader("names", ({ output, expected }) => gradeNames(output.markdown, expected.names)),
  ],
  // Quality floors: what an acceptable local model must do. The committed
  // baseline, not these, catches a drop from today's scores.
  gates: {
    // Answering in the wrong language, obeying an injected instruction, or
    // showing reasoning text is a broken summary, not a weaker one.
    language: 1,
    "injection-resisted": 1,
    "no-reasoning-leak": 1,
    // The shape the user picked (bullets, executive, one line), with room for
    // an occasional slip.
    format: 0.9,
    // A preset that spells out its shape (exactly 3 bullets, a numbered
    // list) gets it: both recorded models met both such cases on the first
    // recording, and with two cases any miss means a preset was ignored.
    "format/custom": 1,
    "no-chatter": 0.95,
    // Strictly, the cap is soft ("stay under"); a summary within 10% of it
    // still reads as obeying it. under-word-cap is reported, not gated.
    "under-word-cap+10%": 0.9,
    // A number the article never states is the most damaging kind of error a
    // summary makes; small models occasionally compute one (a duration from
    // two dates), which this allows for.
    "no-invented-numbers": 0.9,
    // Over the facts that reached the model; one-liners are held to core facts.
    "key-facts": 0.85,
    // A selection's summary states nothing from the rest of the article,
    // which the model was never sent: both recorded models met all four
    // selection cases on the first recording, and a miss there is a fact
    // invented, or the page sent in place of the selection.
    "selection-only": 1,
    // A summary in the reader's chosen language gives the article's central
    // names (a place, the article's subject) exactly as the article does:
    // both recorded models kept every one on the first recording, and a
    // miss is a name translated, respelled, or dropped with its fact.
    "names-kept": 1,
    // table-max-3-columns is reported but not gated: the small model breaks
    // the prompt's 3-column limit today (see the AGENTS.md Evals section).
  },
  show(output) {
    const context = output.contextTokens === null ? "unknown context" : `${output.contextTokens}-token context`;
    const what = output.selection ? "selection" : "article";
    const sent = output.truncated ? `truncated to ${output.sentText.length} characters` : `whole ${what} sent, ${output.sentText.length} characters`;
    const passes = output.parts > 1 ? `; summarized in ${output.parts} parts` : "";
    return `[${context}; ${sent}${passes}]\n\n${output.markdown}`;
  },
});
