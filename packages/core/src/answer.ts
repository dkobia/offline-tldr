// Plans one answer to a reader's question about the page: what of the page,
// the summary, and the conversation so far goes into the request, within the
// same budget a summary gets. The question is reserved first, then the most
// recent turns (within a fixed share), then the page: whole when it fits,
// otherwise the summary (which covers the whole page) plus the passages that
// best match the question. Every section is measured as the prompt writes it
// (answerSections in prompt.ts), labels and separators included.

import type { AnswerPass, ChatExchange } from "./index";
import { fitLines, planBudget } from "./chunk";
import { selectPassages } from "./passages";
import {
  ANSWER_SECTION_SEPARATOR,
  answerHistorySection,
  answerPageSection,
  answerQuestionSection,
  answerSummarySection,
} from "./prompt";

/** The most of the input budget earlier turns may take. */
export const ANSWER_HISTORY_SHARE = 0.25;

/** The most of the input budget the summary may take when the page is excerpted. */
export const ANSWER_SUMMARY_SHARE = 0.25;

/** The longest question the background accepts; the panel's box enforces it too. */
export const MAX_QUESTION_CHARS = 1_000;

export interface AnswerPlanInput {
  /** The page's extracted text. */
  text: string;
  /** The tab's finished summary (Markdown). */
  summary: string;
  /** Finished turns, oldest first. */
  history: readonly ChatExchange[];
  question: string;
  /** Context length of the loaded model in tokens; null when the runtime does not report it. */
  contextTokens: number | null;
  maxWords: number;
  /** Whether the model may spend output tokens reasoning (default: assume it may). */
  reasoning?: boolean;
}

export interface AnswerPlan {
  /** The article text to send: the whole page, or the selected passages. */
  text: string;
  /** The request's pass: the question, the turns that fit, and the summary when the page is excerpted. */
  pass: AnswerPass;
  outputTokens: number;
}

export function planAnswer({ text, summary, history, question, contextTokens, maxWords, reasoning = true }: AnswerPlanInput): AnswerPlan {
  const budget = planBudget({ contextTokens, maxWords, reasoning });
  const limit = budget.inputChars;
  let remaining = limit - cost(answerQuestionSection(question));

  const turns = fitHistory(history, Math.min(Math.floor(limit * ANSWER_HISTORY_SHARE), remaining));
  if (turns.length > 0) {
    remaining -= cost(answerHistorySection(turns));
  }

  if (cost(answerPageSection(text, false)) <= remaining) {
    return { text, pass: { kind: "answer", question, history: turns, excerpted: false }, outputTokens: budget.outputTokens };
  }

  const pass: AnswerPass = { kind: "answer", question, history: turns, excerpted: true };
  const summaryRoom = Math.min(Math.floor(limit * ANSWER_SUMMARY_SHARE), remaining) - cost(answerSummarySection(""));
  const fitted = summaryRoom > 0 ? fitLines(summary.trim(), summaryRoom).text.trim() : "";
  if (fitted.length > 0) {
    pass.summary = fitted;
    remaining -= cost(answerSummarySection(fitted));
  }
  // A follow-up ("and the second one?") names little itself: the question
  // before it joins the query, so the passages stay near its referent.
  const query = [history.at(-1)?.question, question].filter((part) => part !== undefined).join("\n");
  const passages = selectPassages(text, query, remaining - cost(answerPageSection("", true)));
  return { text: passages, pass, outputTokens: budget.outputTokens };
}

/** A section's share of the user message: its text and the blank line that joins it to the one before. */
function cost(section: string): number {
  return section.length + ANSWER_SECTION_SEPARATOR.length;
}

/**
 * The most recent turns whose history section fits `room`, oldest first. A
 * turn goes in whole or not at all, and the turns kept are consecutive up to
 * the newest, so a referent is never skipped over; only the newest turn,
 * when it alone is too long, goes in with its answer trimmed.
 */
function fitHistory(history: readonly ChatExchange[], room: number): ChatExchange[] {
  const turns = history.map(({ question, answer }) => ({ question, answer: compact(answer) }));
  const kept: ChatExchange[] = [];
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn) {
      break;
    }
    const candidate = [turn, ...kept];
    if (cost(answerHistorySection(candidate)) <= room) {
      kept.unshift(turn);
      continue;
    }
    if (kept.length === 0) {
      // The newest turn alone is too long: keep its question and as much of its answer as fits.
      const overhead = cost(answerHistorySection([{ question: turn.question, answer: "" }]));
      const answer = room > overhead ? fitLines(turn.answer, room - overhead).text.trim() : "";
      if (answer.length > 0) {
        kept.push({ question: turn.question, answer });
      }
    }
    break;
  }
  return kept;
}

/** An answer as one history entry: trimmed, blank lines dropped so turns stay separated by the only blank lines. */
function compact(answer: string): string {
  return answer.trim().replace(/\n\s*\n/g, "\n");
}
