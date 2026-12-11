// Builds the system/user message pair for a summarization request.
// Pure string assembly; engines decide how the pair maps onto their API.

import type { SummaryFormat, SummaryRequest } from "./index";

export interface PromptParts {
  system: string;
  user: string;
}

const SYSTEM_PROMPT = [
  "You are a precise summarization assistant.",
  "Summarize strictly from the provided article text; never add outside facts or speculation.",
  "Respond in the same language as the article.",
  "Answer in plain Markdown with no preamble and no closing remarks.",
].join(" ");

export function buildPrompt(request: SummaryRequest): PromptParts {
  const { article, format, maxWords, pass } = request;
  const parts: string[] = [];
  let label = "Article";
  switch (pass?.kind) {
    case undefined:
      parts.push(formatInstruction(format, maxWords, "the article below"));
      break;
    case "notes":
      parts.push(notesInstruction(pass.part, pass.parts, pass.words));
      label = `Article part ${pass.part} of ${pass.parts}`;
      break;
    case "condense":
      parts.push(condenseInstruction(pass.first, pass.last, pass.parts, pass.words));
      label = "Notes";
      break;
    case "combine":
      parts.push(
        `The notes below were taken from the ${pass.parts} parts of one long article, in order. ${formatInstruction(format, maxWords, "the whole article, from these notes,")} Give each part its due weight.`,
      );
      label = "Notes";
      break;
  }
  if (article.title) {
    parts.push(`Title: ${article.title}`);
  }
  parts.push(`${label}:\n${article.text}`);
  return { system: SYSTEM_PROMPT, user: parts.join("\n\n") };
}

/**
 * Notes on one part of a long article: dense, in the text's order, in its
 * words (so numbers and names survive into the final summary), and only on
 * this part (so the combining pass sees no repeated or invented overview).
 */
function notesInstruction(part: number, parts: number, words: number): string {
  return `This is part ${part} of ${parts} of a long article. Write notes on this part only: at most ${noteBullets(words)} Markdown bullet points, in the order the text gives them, using at most ${words} words in all. ${notesFocus("text")} Write only the notes.`;
}

/**
 * What notes keep and what they leave out. Without it, a small model lists a
 * long part item by item (every site visit of a survey) far past the word
 * cap, and the one finding in the part is lost among the routine ones.
 */
function notesFocus(source: "text" | "notes"): string {
  return `Keep what a reader would need from it: findings, events, decisions, recommendations, and their names, numbers, and dates, stated as the ${source === "text" ? "text states" : "notes state"} them. Leave out routine and repeated detail, such as a series of similar observations, unless the series itself is the point.`;
}

/** A bullet count to go with a word cap: small models keep to a count far better than to a number of words. */
function noteBullets(words: number): number {
  return Math.max(3, Math.min(10, Math.round(words / 25)));
}

// Permits (never requests) a table: most articles are not comparative, and the
// panel is narrow, so tables stay an exception for genuinely tabular content.
const TABLE_ALLOWANCE =
  "If the article's key content compares several items along shared attributes (plans, specs, results), you may present that comparison as one small Markdown table with at most 3 columns.";

/**
 * Shorter notes from several parts' notes, when all of them would not fit
 * the combining pass: same order, same facts, fewer words, nothing new.
 */
function condenseInstruction(first: number, last: number, parts: number, words: number): string {
  return `The notes below were taken from ${first === last ? `part ${first}` : `parts ${first} to ${last}`} of a long article of ${parts} parts, in order. Rewrite them as shorter notes: at most ${noteBullets(words)} Markdown bullet points, in the same order, using at most ${words} words in all. ${notesFocus("notes")} Write only the notes.`;
}

/** The user's format, said of `subject` ("the article below" for a single pass, byte for byte as before). */
function formatInstruction(format: SummaryFormat, maxWords: number, subject: string): string {
  switch (format) {
    case "bullets":
      return `Summarize ${subject} as 5 to 8 short Markdown bullet points covering the key takeaways. Stay under ${maxWords} words in total. ${TABLE_ALLOWANCE}`;
    case "executive": {
      const paragraphs = maxWords <= 120 ? "1 or 2" : "2 to 4";
      return `Summarize ${subject} as an executive summary of at most ${maxWords} words. Open with one bold sentence (**like this**) stating the single most important takeaway, then continue in ${paragraphs} short paragraphs, each covering one theme, separated by blank lines. ${TABLE_ALLOWANCE}`;
    }
    case "one-liner":
      return `Summarize ${subject} in one single sentence of at most ${Math.min(maxWords, 40)} words.`;
  }
}
