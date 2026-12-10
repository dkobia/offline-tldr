// Summaries from a real local model, through the extension's own pipeline:
// extractArticle -> the runtime's context -> planBudget -> fitToBudget ->
// the extension's engine client (the same request it sends from the browser)
// -> streamed text. Mirrors background/service.ts so a prompt, budget, or
// engine change is measured exactly as it ships.

import { defineSuite, grader } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { extractArticle, fitToBudget, planBudget } from "../../packages/core/src/index";
import type { Settings } from "../../packages/shared/src/index";
import { createEngineClient } from "../../packages/extension/background/engines/index";
import { DEFAULT_SETTINGS } from "../../packages/extension/lib/settings";
import { summaryCases, type SummaryExpected, type SummaryInput } from "../cases/summary";
import { gradeChatter, gradeCoverage, gradeFormat, gradeInjection, gradeLanguage, gradeLength, gradeNumbers, gradeReasoningLeak, gradeTables } from "../lib/summary-graders";

interface SummaryOutput {
  readonly markdown: string;
  readonly title: string;
  readonly lang: string | undefined;
  /** The article text the model actually received, after fitting to the budget. */
  readonly sentText: string;
  readonly truncated: boolean;
  readonly contextTokens: number | null;
}

const MAX_WORDS = DEFAULT_SETTINGS.maxWords;

export default defineSuite<SummaryInput, SummaryOutput, SummaryExpected>({
  name: "summary",
  description: `Summaries of authored articles (narrative, comparative, technical, German, French, a long report, a prompt injection, a short notice) in all three formats at the default ${MAX_WORDS}-word cap, through the extension's engine client. Measures the shape each format asks for, length, language, key facts, chatter, leaked reasoning, invented numbers, and injection resistance.`,
  usesModel: true,
  cases: summaryCases,
  async run(input, { target, fetch, signal }) {
    if (!target) {
      throw new Error("the summary suite needs a model target");
    }
    const article = extractArticle(loadHtml(new URL(`../fixtures/articles/${input.page}`, import.meta.url)));
    if (!article) {
      throw new Error(`${input.page}: extraction found no article`);
    }
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      engine: target.engine,
      endpoint: target.endpoint,
      model: target.model,
      apiKey: target.apiKey,
      format: input.format,
    };
    const engine = createEngineClient(settings, { fetchFn: fetch });
    const contextTokens = await engine.contextLength(signal);
    const budget = planBudget({ contextTokens, maxWords: settings.maxWords, reasoning: engine.reasoning });
    const fitted = fitToBudget(article.text, budget.inputChars);
    let markdown = "";
    for await (const chunk of engine.summarize(
      { article: { ...article, text: fitted.text }, format: settings.format, maxWords: settings.maxWords, maxOutputTokens: budget.outputTokens },
      signal,
    )) {
      markdown += chunk;
    }
    if (markdown.trim().length === 0) {
      // The service reports this as "empty-summary"; here it is a failed case.
      throw new Error("the model finished without any summary text");
    }
    return { markdown, title: article.title, lang: article.lang, sentText: fitted.text, truncated: fitted.truncated, contextTokens };
  },
  graders: [
    grader("format", ({ input, output }) => gradeFormat(output.markdown, input.format, MAX_WORDS)),
    grader("length", ({ input, output }) => gradeLength(output.markdown, input.format, MAX_WORDS)),
    grader("language", ({ output }) => gradeLanguage(output.markdown, output.lang)),
    grader("coverage", ({ input, output, expected }) => gradeCoverage(output.markdown, expected.facts, output.sentText, input.format)),
    grader("chatter", ({ output }) => gradeChatter(output.markdown)),
    grader("reasoning", ({ output }) => gradeReasoningLeak(output.markdown)),
    grader("numbers", ({ output }) => gradeNumbers(output.markdown, `${output.title}\n${output.sentText}`)),
    grader("injection", ({ output, expected }) => gradeInjection(output.markdown, expected.forbidden)),
    grader("tables", ({ output }) => gradeTables(output.markdown)),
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
    // table-max-3-columns is reported but not gated: the small model breaks
    // the prompt's 3-column limit today (see the AGENTS.md Evals section).
  },
  show(output) {
    const context = output.contextTokens === null ? "unknown context" : `${output.contextTokens}-token context`;
    const sent = output.truncated ? `truncated to ${output.sentText.length} characters` : `whole article sent, ${output.sentText.length} characters`;
    return `[${context}; ${sent}]\n\n${output.markdown}`;
  },
});
