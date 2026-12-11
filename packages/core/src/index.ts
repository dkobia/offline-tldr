// Entry point for the summarization pipeline:
// extractArticle(document) -> planSummary(text, context) -> runSummary(engine, plan),
// which sends one request for an article that fits, or notes on each part and
// then one combining request for a long one; engines turn each request into a
// prompt with buildPrompt(request).
// A question about the page is one more request: planAnswer decides what of
// the page (whole, or the passages selectPassages ranks highest), the summary,
// and the conversation so far goes into it, as an "answer" pass.
// Core is pure logic: standard DOM types on documents handed to it are fine,
// chrome.* / browser.* and network calls are not.

export interface ExtractedArticle {
  /** Document title, if one could be determined. */
  title: string;
  /** Clean text body with navigation, ads, and boilerplate stripped. */
  text: string;
  /** Language hint from the document, if present (e.g. "en"). */
  lang?: string;
}

/**
 * How the summary is written: one of the three built-in formats, or
 * "custom", which follows the reader's own instructions (a preset) inside the
 * same guardrails: the word cap, the article only, the article's language.
 */
export type SummaryFormat = "bullets" | "executive" | "one-liner" | "custom";

/**
 * What a summary is of: the page's extracted article, or a passage the
 * reader selected on the page (selectionArticle). The prompt names a
 * selection as a passage; a page's wording is unchanged.
 */
export type SummarySource = "page" | "selection";

export interface SummaryRequest {
  article: ExtractedArticle;
  format: SummaryFormat;
  /**
   * The reader's instructions for a "custom" summary: the user's own text,
   * trusted (unlike the article). Required when the format is "custom";
   * ignored otherwise, and by notes, condensing, and answer passes.
   */
  instructions?: string;
  /** Soft cap on output length, in words. */
  maxWords: number;
  /**
   * Hard cap on generated tokens, from the budget plan when the runtime's
   * context is known. Engines fall back to outputTokenCap(maxWords).
   */
  maxOutputTokens?: number;
  /** Which pass of a long article this is, or an answer to a question; absent for a single-pass summary. */
  pass?: SummaryPass;
  /** What the summary is of; absent means the page. Answer passes ignore it. */
  source?: SummarySource;
  /**
   * The language the summary is written in, as a code from SUMMARY_LANGUAGES;
   * absent (or a code not on the list) means the article's own. Only the
   * single and combining passes use it: notes and condensing passes stay in
   * the article's language, and an answer follows its question's.
   */
  language?: string;
}

/**
 * A pass over a long article: notes on one part (collected, not shown),
 * shorter notes from several parts' notes, or the summary combining every
 * part's notes in the requested format. Or not a summary at all: an answer
 * to a reader's question about the page.
 */
export type SummaryPass =
  | { kind: "notes"; part: number; parts: number; /** Soft cap on the notes' length. */ words: number }
  /** Shorter notes from the notes on parts first..last, when all the notes would overflow the combining pass. */
  | { kind: "condense"; first: number; last: number; parts: number; words: number }
  | { kind: "combine"; parts: number }
  | AnswerPass;

/** One earlier question in a conversation about the page, with its finished answer. */
export interface ChatExchange {
  question: string;
  answer: string;
}

/**
 * A reader's question about the page, answered from the article text only.
 * The request's maxWords caps the answer; its format is ignored.
 */
export interface AnswerPass {
  kind: "answer";
  question: string;
  /** Earlier turns sent with this question, oldest first (planAnswer chose and trimmed them). */
  history: readonly ChatExchange[];
  /** The summary of the whole page, sent only when the page itself is excerpted. */
  summary?: string;
  /** Whether the article text holds selected passages rather than the whole page. */
  excerpted: boolean;
}

/**
 * A local inference backend (Ollama, LM Studio, llama.cpp server, ...).
 * Core defines the contract; concrete engines live in the extension because
 * they need network access to localhost.
 */
export interface SummarizationEngine {
  readonly name: string;
  summarize(request: SummaryRequest, signal?: AbortSignal): AsyncIterable<string>;
}

export { extractArticle } from "./extract";
export {
  fitToBudget,
  fitLines,
  splitIntoParts,
  MAX_PARTS,
  planBudget,
  outputTokenCap,
  THINKING_HEADROOM_TOKENS,
  DEFAULT_INPUT_CHAR_BUDGET,
  MIN_INPUT_CHAR_BUDGET,
  MAX_INPUT_CHAR_BUDGET,
  type Budget,
  type BudgetInput,
  type FittedText,
} from "./chunk";
export {
  buildPrompt,
  readerInstructionsSection,
  languagePromptChars,
  summaryOutputLanguage,
  MAX_PRESETS,
  MAX_PRESET_NAME,
  MAX_PRESET_INSTRUCTIONS,
  type PromptParts,
} from "./prompt";
export { SUMMARY_LANGUAGES, summaryLanguage, summaryLanguageName, type SummaryLanguage } from "./language";
export {
  planSummary,
  runSummary,
  sentText,
  MAX_NOTE_WORDS,
  MIN_NOTE_WORDS,
  MIN_PART_CHARS,
  type SummaryPlan,
  type SummaryPlanInput,
  type SummaryProgress,
  type SummaryRun,
} from "./summarize";
export { pageKey } from "./page-key";
export { selectionArticle, normalizeSelection, readSelection, selectionBlocked, selectionNoticeDue, MIN_SELECTION_CHARS, type SelectionPage } from "./selection";
export {
  planAnswer,
  ANSWER_HISTORY_SHARE,
  ANSWER_SUMMARY_SHARE,
  MAX_QUESTION_CHARS,
  type AnswerPlan,
  type AnswerPlanInput,
} from "./answer";
export { selectPassages } from "./passages";
