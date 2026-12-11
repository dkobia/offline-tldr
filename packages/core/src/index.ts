// Entry point for the summarization pipeline:
// extractArticle(document) -> planSummary(text, context) -> runSummary(engine, plan),
// which sends one request for an article that fits, or notes on each part and
// then one combining request for a long one; engines turn each request into a
// prompt with buildPrompt(request).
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

export type SummaryFormat = "bullets" | "executive" | "one-liner";

export interface SummaryRequest {
  article: ExtractedArticle;
  format: SummaryFormat;
  /** Soft cap on output length, in words. */
  maxWords: number;
  /**
   * Hard cap on generated tokens, from the budget plan when the runtime's
   * context is known. Engines fall back to outputTokenCap(maxWords).
   */
  maxOutputTokens?: number;
  /** Which pass of a long article this is; absent for a single-pass summary. */
  pass?: SummaryPass;
}

/**
 * A pass over a long article: notes on one part (collected, not shown),
 * shorter notes from several parts' notes, or the summary combining every
 * part's notes in the requested format.
 */
export type SummaryPass =
  | { kind: "notes"; part: number; parts: number; /** Soft cap on the notes' length. */ words: number }
  /** Shorter notes from the notes on parts first..last, when all the notes would overflow the combining pass. */
  | { kind: "condense"; first: number; last: number; parts: number; words: number }
  | { kind: "combine"; parts: number };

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
export { buildPrompt, type PromptParts } from "./prompt";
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
