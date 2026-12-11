// Plans and runs one summary over an engine. An article that fits the
// model's budget is one request, exactly as before parts existed. A longer
// one is split into parts that each fit, each part becomes notes (collected,
// not streamed), and one last request combines the notes into the summary
// in the user's format, which is the only pass that streams.
//
// Notes that fit the combining pass go in whole. When they do not (a small
// model often writes more than the notes prompt asks for), they are grouped
// into a few condensing passes first, each shrinking a run of parts' notes
// to an even share of the combining pass; only a condensed group that still
// runs over is trimmed. Every run is bounded: at most 2 * MAX_PARTS + 1
// model calls, and every pass fits the model's context.

import type { ExtractedArticle, SummarizationEngine, SummaryFormat, SummarySource } from "./index";
import { fitLines, fitToBudget, MAX_PARTS, planBudget, splitIntoParts, splitIntoSpans } from "./chunk";
import { languagePromptChars, readerInstructionsSection, timestampPromptChars } from "./prompt";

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
  /**
   * The reader's instructions a custom summary sends with the single or the
   * combining pass; their room comes out of the article's (or the notes').
   * Absent for a built-in format, which plans exactly as before.
   */
  instructions?: string;
  /**
   * The language the summary is written in (a code from SUMMARY_LANGUAGES);
   * its line in the single or combining pass takes room the same way.
   * Absent (or not on the list), the plan is exactly as before.
   */
  language?: string;
  /** What the text is; a selection's language line names a passage. */
  source?: SummarySource;
  /**
   * The text is a transcript whose paragraphs open with their times: its
   * notes and condensing passes ask to keep them, and their parts leave
   * room for that. Absent, the plan is exactly as before.
   */
  timestamped?: boolean;
}

export type SummaryPlan =
  | {
      kind: "single";
      /** The article text to send, fitted to the budget. */
      text: string;
      /** Whether text was dropped to fit. */
      truncated: boolean;
      /** How much of the article text the model is given: all of it, or where the fitted text stops. */
      readChars: number;
      outputTokens: number;
    }
  | {
      kind: "parts";
      /** Article text for each notes pass, in order. */
      parts: string[];
      /** Whether text past MAX_PARTS was dropped. */
      truncated: boolean;
      /** How much of the article text the notes passes are given: all of it, or where the last part kept ends. */
      readChars: number;
      /** Output cap for the combining pass. */
      outputTokens: number;
      /** Output cap for each notes pass. */
      partOutputTokens: number;
      /** Words each part's notes are asked to stay under. */
      noteWords: number;
      /** Characters a notes or condensing pass may be given: a part, or a group of notes. */
      partChars: number;
      /** Characters of notes the combining pass can take. */
      combineChars: number;
    };

export function planSummary({ text, contextTokens, maxWords, reasoning = true, instructions, language, source, timestamped = false }: SummaryPlanInput): SummaryPlan {
  const budget = planBudget({ contextTokens, maxWords, reasoning });
  // The prompt's fixed overhead covers the built-in instructions; a reader's
  // own (up to MAX_PRESET_INSTRUCTIONS) are measured as sent, with the blank
  // line that joins them to the format instruction, and so is a chosen
  // language's line.
  const reserved = (instructions === undefined ? 0 : readerInstructionsSection(instructions).length + 2) + languagePromptChars(language, source);
  // Never below zero: a context too small for the instructions sends no page, not a page cut from the end.
  const final = { ...budget, inputChars: Math.max(0, budget.inputChars - reserved) };
  if (text.length <= final.inputChars) {
    return { kind: "single", text, truncated: false, readChars: text.length, outputTokens: final.outputTokens };
  }

  const notes = planBudget({ contextTokens, maxWords: MAX_NOTE_WORDS, reasoning });
  if (notes.inputChars < MIN_PART_CHARS || final.inputChars < MIN_PART_CHARS) {
    // A context this small cannot hold a useful part: summarize the opening, as before parts existed.
    // The fitted text is always the article's opening, so its length is where the model stops reading.
    const fitted = fitToBudget(text, final.inputChars);
    return { kind: "single", text: fitted.text, truncated: fitted.truncated, readChars: fitted.text.length, outputTokens: final.outputTokens };
  }

  // Parts are sized for a notes pass, and never larger than the final pass
  // takes: with a word cap above MAX_NOTE_WORDS the final budget is the
  // smaller one, and a text over it must still make at least two parts.
  // A transcript's notes and condensing passes carry one more sentence (keep the times).
  const partChars = Math.min(notes.inputChars - (timestamped ? timestampPromptChars() : 0), final.inputChars);
  // When the page needs more parts than a run takes, each kept part is
  // filled to the bound instead, so only the overflow is dropped, not a
  // part's worth lost to balancing across parts that would never run.
  let all = splitIntoSpans(text, partChars);
  if (all.length > MAX_PARTS) {
    all = splitIntoSpans(text, partChars, { fill: true });
  }
  const kept = all.slice(0, MAX_PARTS);
  const parts = kept.map((span) => span.text);
  const labels = parts.map((_, index) => notesLabel(index + 1, index + 1, parts.length));
  const noteWords = wordsFor(evenShare(final.inputChars, labels));
  return {
    kind: "parts",
    parts,
    truncated: all.length > parts.length,
    readChars: kept.at(-1)?.end ?? 0,
    outputTokens: final.outputTokens,
    partOutputTokens: notes.outputTokens,
    noteWords,
    partChars,
    combineChars: final.inputChars,
  };
}

/** The article text that reached the model: what a summary can be held to. */
export function sentText(plan: SummaryPlan): string {
  return plan.kind === "single" ? plan.text : plan.parts.join("\n\n");
}

/** Where a long run is: a part's notes, condensing a group of notes, or the combining pass. */
export type SummaryProgress =
  | { kind: "part"; part: number; parts: number }
  | { kind: "condense"; group: number; groups: number }
  | { kind: "combine"; parts: number };

export interface SummaryRun {
  /** The article; its text is replaced by the plan's for each pass. */
  article: ExtractedArticle;
  format: SummaryFormat;
  /** The reader's instructions, for a custom format; planSummary must have been given the same. */
  instructions?: string;
  maxWords: number;
  plan: SummaryPlan;
  /** What the article is: a selection is named as a passage in every pass; absent (or "page") sends a page's requests as before. */
  source?: SummarySource;
  /** The language the summary is written in; planSummary must have been given the same. Absent sends every request as before. */
  language?: string;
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
  // Every request carries the format and, for a custom one, the reader's
  // instructions, and a chosen language; the prompt uses them only in the
  // single and combining passes. A page's requests carry no source at all,
  // and a run without a language none either, so they stay exactly as recorded.
  const style = {
    format,
    ...(run.instructions === undefined ? {} : { instructions: run.instructions }),
    ...(run.source === "selection" ? { source: run.source } : {}),
    ...(run.language === undefined || run.language === "" ? {} : { language: run.language }),
  };
  if (plan.kind === "single") {
    yield* engine.summarize({ article: { ...article, text: plan.text }, ...style, maxWords, maxOutputTokens: plan.outputTokens }, signal);
    return;
  }

  const total = plan.parts.length;
  // Each part's notes, labeled, as one block with no blank line inside, so
  // grouping keeps a block whole; a block never exceeds what one pass takes.
  let blocks: { first: number; last: number; text: string }[] = [];
  for (const [index, text] of plan.parts.entries()) {
    if (signal?.aborted) {
      return;
    }
    const part = index + 1;
    onProgress?.({ kind: "part", part, parts: total });
    const written = await collect(
      engine.summarize(
        {
          article: { ...article, text },
          ...style,
          maxWords,
          maxOutputTokens: plan.partOutputTokens,
          pass: { kind: "notes", part, parts: total, words: plan.noteWords },
        },
        signal,
      ),
    );
    const label = notesLabel(part, part, total);
    const notes = fitLines(compact(written), plan.partChars - label.length).text;
    if (notes.length > 0) {
      blocks.push({ first: part, last: part, text: `${label}${notes}` });
    }
  }
  if (signal?.aborted || blocks.length === 0) {
    return;
  }

  if (joinedLength(blocks) > plan.combineChars) {
    blocks = await condense(blocks);
    if (signal?.aborted || blocks.length === 0) {
      return;
    }
  }

  onProgress?.({ kind: "combine", parts: total });
  yield* engine.summarize(
    {
      article: { ...article, text: blocks.map((block) => block.text).join("\n\n") },
      ...style,
      maxWords,
      maxOutputTokens: plan.outputTokens,
      pass: { kind: "combine", parts: total },
    },
    signal,
  );

  /**
   * Shrinks notes that overflow the combining pass: consecutive blocks are
   * grouped into passes that each fit, every group is rewritten as shorter
   * notes within an even share of the combining pass, and a group that
   * still runs over is trimmed to its share as the last resort.
   */
  async function condense(notes: typeof blocks): Promise<typeof blocks> {
    if (plan.kind !== "parts") {
      return notes;
    }
    const grouped = splitIntoParts(notes.map((block) => block.text).join("\n\n"), plan.partChars);
    const groups: (typeof blocks)[] = [];
    let next = 0;
    for (const group of grouped) {
      const count = group.split("\n\n").length;
      groups.push(notes.slice(next, next + count));
      next += count;
    }
    const labels = groups.map((group) => notesLabel(group[0]?.first ?? 1, group.at(-1)?.last ?? total, total));
    const share = evenShare(plan.combineChars, labels);
    const condensed: typeof blocks = [];
    for (const [index, group] of groups.entries()) {
      if (signal?.aborted) {
        return [];
      }
      onProgress?.({ kind: "condense", group: index + 1, groups: groups.length });
      const first = group[0]?.first ?? 1;
      const last = group.at(-1)?.last ?? total;
      const written = await collect(
        engine.summarize(
          {
            article: { ...article, text: group.map((block) => block.text).join("\n\n") },
            ...style,
            maxWords,
            maxOutputTokens: plan.partOutputTokens,
            pass: { kind: "condense", first, last, parts: total, words: wordsFor(share) },
          },
          signal,
        ),
      );
      const label = labels[index] ?? notesLabel(first, last, total);
      // A condensing pass that writes nothing (a thinking model can spend its
      // whole output on reasoning) must not take the group's notes with it:
      // the notes it was given go in instead, trimmed to the group's share.
      const source = compact(written) || group.map((block) => block.text.slice(block.text.indexOf("\n") + 1)).join("\n");
      const text = fitLines(source, share).text;
      if (text.length > 0) {
        condensed.push({ first, last, text: `${label}${text}` });
      }
    }
    return condensed;
  }
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of stream) {
    text += chunk;
  }
  return text;
}

/** Notes as one block: trimmed, blank lines between bullets dropped. */
function compact(notes: string): string {
  return notes.trim().replace(/\n\s*\n/g, "\n");
}

function joinedLength(blocks: readonly { text: string }[]): number {
  return blocks.reduce((sum, block) => sum + block.text.length, 0) + Math.max(0, blocks.length - 1) * 2;
}

/** Characters of notes each block may hold so all of them fit a budget, after their labels and the blank lines between them. */
function evenShare(budget: number, labels: readonly string[]): number {
  const overhead = labels.reduce((sum, label) => sum + label.length, 0) + Math.max(0, labels.length - 1) * 2;
  return Math.floor((budget - overhead) / Math.max(1, labels.length));
}

function wordsFor(chars: number): number {
  return Math.min(MAX_NOTE_WORDS, Math.max(MIN_NOTE_WORDS, Math.floor(chars / NOTE_CHARS_PER_WORD)));
}

function notesLabel(first: number, last: number, parts: number): string {
  return first === last ? `Part ${first} of ${parts}:\n` : `Parts ${first} to ${last} of ${parts}:\n`;
}
