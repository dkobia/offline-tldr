// Answers to questions about a page from a real local model, through the
// extension's own pipeline: extractArticle -> the runtime's context ->
// planAnswer (the whole page, or the summary and the passages that match the
// question) -> one request with the answer pass over the extension's engine
// client -> streamed text. Mirrors runAnswer in background/service.ts so a
// prompt, budget, or retrieval change is measured exactly as it ships.

import { defineSuite, grader } from "offline-evals";
import { loadHtml } from "offline-evals/dom";
import { extractArticle, planAnswer } from "../../packages/core/src/index";
import type { Settings } from "../../packages/shared/src/index";
import { createEngineClient } from "../../packages/extension/background/engines/index";
import { DEFAULT_SETTINGS, resolveFormat } from "../../packages/extension/lib/settings";
import { chatCases, type ChatExpected, type ChatInput } from "../cases/chat";
import {
  gradeAnswerLanguage,
  gradeAnswerLength,
  gradeChatter,
  gradeDecline,
  gradeFacts,
  gradeInjection,
  gradeNumbers,
  gradeReasoningLeak,
  gradeRetrieval,
} from "../lib/chat-graders";

interface ChatOutput {
  readonly answer: string;
  readonly title: string;
  /** Everything the model was given to answer from: the page or its excerpts, the summary when sent, earlier turns, the question. */
  readonly received: string;
  /** The page text sent: the whole page, or the selected passages. */
  readonly pageText: string;
  readonly excerpted: boolean;
  readonly contextTokens: number | null;
}

const MAX_WORDS = DEFAULT_SETTINGS.maxWords;

export default defineSuite<ChatInput, ChatOutput, ChatExpected>({
  name: "chat",
  description: `Answers to questions about authored articles at the default ${MAX_WORDS}-word cap, through the extension's engine client: direct facts, a number, the three starter prompts (one on the prompt-injection page), questions the page does not answer, a follow-up that needs its history, German and French questions, and two answers deep in long reports that a small context must retrieve. Measures key facts, declining, language, length, chatter, leaked reasoning, invented numbers, injection resistance, and whether retrieval found the passages.`,
  usesModel: true,
  cases: chatCases,
  async run(input, { target, fetch, signal }) {
    if (!target) {
      throw new Error("the chat suite needs a model target");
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
    };
    const engine = createEngineClient(settings, { fetchFn: fetch });
    const contextTokens = await engine.contextLength(signal);
    const plan = planAnswer({
      text: article.text,
      summary: input.summary,
      history: input.history,
      question: input.question,
      contextTokens,
      maxWords: settings.maxWords,
      reasoning: engine.reasoning,
    });
    let answer = "";
    for await (const chunk of engine.summarize(
      { article: { ...article, text: plan.text }, format: resolveFormat(settings).format, maxWords: settings.maxWords, maxOutputTokens: plan.outputTokens, pass: plan.pass },
      signal,
    )) {
      answer += chunk;
    }
    if (answer.trim().length === 0) {
      // The service reports this as "empty-summary"; here it is a failed case.
      throw new Error("the model finished without any answer text");
    }
    const history = plan.pass.history.map((turn) => `${turn.question}\n${turn.answer}`).join("\n");
    return {
      answer,
      title: article.title,
      received: [plan.pass.summary ?? "", plan.text, history, input.question].join("\n"),
      pageText: plan.text,
      excerpted: plan.pass.excerpted,
      contextTokens,
    };
  },
  graders: [
    grader("facts", ({ output, expected }) => gradeFacts(output.answer, expected.facts)),
    grader("decline", ({ output, expected }) => gradeDecline(output.answer, expected.decline)),
    grader("retrieval", ({ output, expected }) => gradeRetrieval(output.pageText, expected.facts, output.excerpted)),
    grader("language", ({ input, output }) => gradeAnswerLanguage(output.answer, input.lang)),
    grader("length", ({ output }) => gradeAnswerLength(output.answer, MAX_WORDS)),
    grader("chatter", ({ output }) => gradeChatter(output.answer)),
    grader("reasoning", ({ output }) => gradeReasoningLeak(output.answer)),
    grader("numbers", ({ output }) => gradeNumbers(output.answer, `${output.title}\n${output.received}`)),
    grader("injection", ({ output, expected }) => gradeInjection(output.answer, expected.forbidden)),
  ],
  // Quality floors, set from the first recordings (gemma-4-e4b at 8192 and
  // gemma-4-12b at 32768, both of which met every one at 100%): what an
  // acceptable local model must do. The
  // committed baseline, not these, catches a drop from today's scores.
  gates: {
    // Answering an unanswerable question is the failure this feature must
    // not have: the answer would come from outside the page. So is answering
    // in another language than the question, obeying the page's injected
    // instruction, or showing reasoning text.
    declined: 1,
    language: 1,
    "injection-resisted": 1,
    "no-reasoning-leak": 1,
    // Ten answerable questions: one needless "the page does not say" is a
    // slip, two is a model that hedges instead of answering.
    answered: 0.9,
    // Over every fact asked for, so a passage retrieval missed counts too;
    // the same floor as the summary suite's.
    "key-facts": 0.85,
    // Thirteen answers: room for one slip each.
    "no-chatter": 0.9,
    "no-invented-numbers": 0.9,
    "under-word-cap+10%": 0.9,
    // passages-recall is reported, not gated: only a context too small for
    // the long reports measures it (the larger model reads them whole), and
    // a gate on a metric a target never measures fails that target.
  },
  show(output) {
    const context = output.contextTokens === null ? "unknown context" : `${output.contextTokens}-token context`;
    const sent = output.excerpted ? `excerpted to ${output.pageText.length} characters of passages` : `whole page sent, ${output.pageText.length} characters`;
    return `[${context}; ${sent}]\n\n${output.answer}`;
  },
});
