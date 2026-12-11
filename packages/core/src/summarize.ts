// Plans and runs one summary over an engine. An article that fits the
// model's budget is one request, exactly as before parts existed. A longer
// one is split into parts that each fit, each part becomes notes (collected,
// not streamed), and one last request combines the notes into the summary
// in the user's format, which is the only pass that streams.
//
// Every run is bounded: at most MAX_PARTS + 1 model calls. Instead of
// reducing notes again when they overflow, each part's notes get an even
// share of the combining pass's budget and are trimmed to it, so the joined
// notes always fit and no part drops out of the summary.

import type { ExtractedArticle, SummarizationEngine, SummaryFormat } from "./index";
import { fitLines, fitToBudget, MAX_PARTS, planBudget, splitIntoParts } from "./chunk";

/** Notes on one part never ask for more than this; it also sizes the parts, so a part and its notes fit the context. */
export const MAX_NOTE_WORDS = 250;

/** Notes on one part never ask for less than this, even when a page has many parts. */
export const MIN_NOTE_WORDS = 40;

/** Below this many characters a part would be too small to say anything; the run falls back to one truncated pass. */
export const MIN_PART_CHARS = 2_000;

/** Conservative characters per word of notes (words plus spaces and bullet markers), to turn a share of characters into a word cap. */
const NOTE_CHARS_PER_WORD = 7;

export interface SummaryPlanInput {
  /** The article's full extracted text. */
  text: string;
  /** Context length of the loaded model in tokens; null when the runtime does not report it. */
  contextTokens: number | null;
  maxWords: number;
  /** Whether the model may spend output tokens reasoning (default: assume it may). */
  reasoning?: boolean;
}

export type SummaryPlan =
  | {
      kind: "single";
      /** The article text to send, fitted to the budget. */
      text: string;
      /** Whether text was dropped to fit. */
      truncated: boolean;
      outputTokens: number;
    }
  | {
      kind: "parts";
      /** Article text for each notes pass, in order. */
      parts: string[];
      /** Whether text past MAX_PARTS was dropped. */
      truncated: boolean;
      /** Output cap for the combining pass. */
      outputTokens: number;
      /** Output cap for each notes pass. */
      partOutputTokens: number;
      /** Words each part's notes are asked to stay under. */
      noteWords: number;
      /** Characters each part's notes are trimmed to, so the joined notes fit the combining pass. */
      noteChars: number;
    };

export function planSummary({ text, contextTokens, maxWords, reasoning = true }: SummaryPlanInput): SummaryPlan {
  const final = planBudget({ contextTokens, maxWords, reasoning });
  if (text.length <= final.inputChars) {
    return { kind: "single", text, truncated: false, outputTokens: final.outputTokens };
  }

  const notes = planBudget({ contextTokens, maxWords: MAX_NOTE_WORDS, reasoning });
  if (notes.inputChars < MIN_PART_CHARS || final.inputChars < MIN_PART_CHARS) {
    // A context this small cannot hold a useful part: summarize the opening, as before parts existed.
    const fitted = fitToBudget(text, final.inputChars);
    return { kind: "single", text: fitted.text, truncated: fitted.truncated, outputTokens: final.outputTokens };
  }

  // Parts are sized for a notes pass, and never larger than the final pass
  // takes: with a word cap above MAX_NOTE_WORDS the final budget is the
  // smaller one, and a text over it must still make at least two parts.
  const partChars = Math.min(notes.inputChars, final.inputChars);
  // Past MAX_PARTS, the text is cut to what the parts can hold and each part
  // is filled to the bound, so only the overflow is dropped, not a part's
  // worth lost to balancing across parts that would never run.
  const capacity = fitToBudget(text, partChars * MAX_PARTS);
  const all = splitIntoParts(capacity.text, partChars, { fill: capacity.truncated });
  const parts = all.slice(0, MAX_PARTS);
  const labels = parts.reduce((sum, _, index) => sum + partLabel(index + 1, parts.length).length, 0);
  const separators = (parts.length - 1) * 2;
  const noteChars = Math.floor((final.inputChars - labels - separators) / parts.length);
  const noteWords = Math.min(MAX_NOTE_WORDS, Math.max(MIN_NOTE_WORDS, Math.floor(noteChars / NOTE_CHARS_PER_WORD)));
  return {
    kind: "parts",
    parts,
    truncated: capacity.truncated || all.length > parts.length,
    outputTokens: final.outputTokens,
    partOutputTokens: notes.outputTokens,
    noteWords,
    noteChars,
  };
}

/** The article text that reached the model: what a summary can be held to. */
export function sentText(plan: SummaryPlan): string {
  return plan.kind === "single" ? plan.text : plan.parts.join("\n\n");
}

/** Where a long run is: a part's notes, or the combining pass. */
export type SummaryProgress = { kind: "part"; part: number; parts: number } | { kind: "combine"; parts: number };

export interface SummaryRun {
  /** The article; its text is replaced by the plan's for each pass. */
  article: ExtractedArticle;
  format: SummaryFormat;
  maxWords: number;
  plan: SummaryPlan;
  /** Called before each pass of a long run; never for a single pass. */
  onProgress?: (progress: SummaryProgress) => void;
}

/**
 * The summary's text as it streams. For a long article the notes passes run
 * first, silently; an aborted signal stops the run between passes, and each
 * engine call gets it too. Yields nothing when every part's notes came back
 * empty, which callers treat like any empty summary.
 */
export async function* runSummary(engine: SummarizationEngine, run: SummaryRun, signal?: AbortSignal): AsyncIterable<string> {
  const { article, format, maxWords, plan, onProgress } = run;
  if (plan.kind === "single") {
    yield* engine.summarize({ article: { ...article, text: plan.text }, format, maxWords, maxOutputTokens: plan.outputTokens }, signal);
    return;
  }

  const total = plan.parts.length;
  const notes: string[] = [];
  for (const [index, text] of plan.parts.entries()) {
    if (signal?.aborted) {
      return;
    }
    const part = index + 1;
    onProgress?.({ kind: "part", part, parts: total });
    let written = "";
    for await (const chunk of engine.summarize(
      {
        article: { ...article, text },
        format,
        maxWords,
        maxOutputTokens: plan.partOutputTokens,
        pass: { kind: "notes", part, parts: total, words: plan.noteWords },
      },
      signal,
    )) {
      written += chunk;
    }
    const trimmed = fitLines(written.trim(), plan.noteChars).text.trim();
    if (trimmed.length > 0) {
      notes.push(`${partLabel(part, total)}${trimmed}`);
    }
  }
  if (signal?.aborted || notes.length === 0) {
    return;
  }

  onProgress?.({ kind: "combine", parts: total });
  yield* engine.summarize(
    {
      article: { ...article, text: notes.join("\n\n") },
      format,
      maxWords,
      maxOutputTokens: plan.outputTokens,
      pass: { kind: "combine", parts: total },
    },
    signal,
  );
}

function partLabel(part: number, parts: number): string {
  return `Part ${part} of ${parts}:\n`;
}
