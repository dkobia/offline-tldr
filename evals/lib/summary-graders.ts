// Deterministic checks on a summary, one function per property the prompt
// asks for (packages/core/src/prompt.ts). Each returns offline-evals
// measurements; misses a person should read carry a note, coverage ratios
// do not (a missed fact is expected now and then and only counts).

import {
  bulletItems,
  check,
  detectLanguage,
  inventedNumbers,
  markdownTables,
  mentions,
  paragraphs,
  primaryLanguage,
  ratio,
  sentenceCount,
  wordCount,
  type Measurement,
} from "offline-evals";
import type { SummaryFormat } from "../../packages/core/src/index";
import type { Fact, Shape } from "../cases/summary";

/** Room over the word cap that still reads as obeying it; the strict metric is kept beside it. */
export const WORD_CAP_TOLERANCE = 0.1;

/** The cap the prompt states for a format (the one-liner is capped at 40 whatever maxWords is). */
export function wordCapOf(format: SummaryFormat, maxWords: number): number {
  return format === "one-liner" ? Math.min(maxWords, 40) : maxWords;
}

/**
 * Whether the summary has the shape its format asks for. A custom format
 * (a preset) is graded only on the shape its case expects, if any.
 */
export function gradeFormat(markdown: string, format: SummaryFormat, maxWords: number, shape?: Shape): Measurement[] {
  const metric = `format/${format}`;
  switch (format) {
    case "custom": {
      if (shape === undefined) {
        return [];
      }
      const problem = shapeProblem(markdown, shape);
      return [check("format", problem === null, problem ?? ""), check(metric, problem === null)];
    }
    case "bullets": {
      const count = bulletItems(markdown).length;
      const ok = count >= 5 && count <= 8;
      return [check("format", ok, `${count} bullets, asked for 5 to 8`), check(metric, ok)];
    }
    case "executive": {
      const trimmed = markdown.trimStart();
      const bold = /^\*\*[^*\n]+\*\*/.test(trimmed);
      const blocks = paragraphs(markdown);
      // The bold sentence may stand alone or open the first paragraph.
      const standalone = blocks[0] !== undefined && /^\*\*[^*]+\*\*$/.test(blocks[0].trim());
      const body = standalone ? blocks.length - 1 : blocks.length;
      const [low, high] = maxWords <= 120 ? [1, 2] : [2, 4];
      const problems = [
        ...(bold ? [] : ["does not open with a bold sentence"]),
        ...(body >= low && body <= high ? [] : [`${body} paragraphs after the opener, asked for ${low} to ${high}`]),
      ];
      return [check("format", problems.length === 0, problems.join("; ")), check(metric, problems.length === 0)];
    }
    case "one-liner": {
      const sentences = sentenceCount(markdown);
      const bullets = bulletItems(markdown).length;
      const ok = sentences === 1 && bullets === 0;
      return [check("format", ok, bullets > 0 ? `${bullets} bullets in a one-liner` : `${sentences} sentences, asked for one`), check(metric, ok)];
    }
  }
}

// A top-level numbered list item: "1. " or "1) " at the start of a line.
const NUMBERED_ITEM = /^\d{1,3}[.)]\s+\S/;

/** What is off about a preset's shape, or null when the summary has it. */
function shapeProblem(markdown: string, shape: Shape): string | null {
  const items = bulletItems(markdown).length;
  if (shape === "numbered") {
    const numbered = markdown.split(/\r?\n/).filter((line) => NUMBERED_ITEM.test(line)).length;
    if (numbered < 2) {
      return `${numbered} numbered items, asked for a numbered list`;
    }
    return numbered === items ? null : `${items - numbered} of ${items} list items are not numbered`;
  }
  return items === shape.bullets ? null : `${items} bullets, asked for exactly ${shape.bullets}`;
}

/** Word cap, strictly and with tolerance. Only the tolerant miss is worth reading. */
export function gradeLength(markdown: string, format: SummaryFormat, maxWords: number): Measurement[] {
  const cap = wordCapOf(format, maxWords);
  const words = wordCount(markdown);
  return [
    check("under-word-cap", words <= cap),
    check("under-word-cap+10%", words <= Math.floor(cap * (1 + WORD_CAP_TOLERANCE)), `${words} words, cap ${cap}`),
  ];
}

/**
 * The summary is in the language it was asked for: the reader's chosen one
 * when the case sets it, otherwise the article's. Unmeasured when neither is
 * known.
 */
export function gradeLanguage(markdown: string, articleLang: string | undefined, chosen?: string): Measurement[] {
  const lang = chosen ?? articleLang;
  if (!lang) {
    return [];
  }
  const want = primaryLanguage(lang);
  const got = detectLanguage(markdown);
  const expected = chosen === undefined ? `article is ${want}` : `asked for ${want}`;
  return [check("language", got === want, got ? `written in ${got}, ${expected}` : `language undetermined, ${expected}`)];
}

/**
 * Names kept as the article gives them, in a summary written in another
 * language: each must appear exactly (case and spelling), not translated or
 * respelled. Unmeasured for a case that lists none.
 */
export function gradeNames(markdown: string, names: readonly string[] | undefined): Measurement[] {
  if (names === undefined || names.length === 0) {
    return [];
  }
  const missing = names.filter((name) => !markdown.includes(name));
  return [ratio("names-kept", names.length - missing.length, names.length, `missing ${missing.map((name) => `"${name}"`).join(", ")}`)];
}

/**
 * Facts covered, over the facts whose anchor reached the model. A one-liner
 * is held to the core facts only, and so is a preset, which may narrow what
 * a summary covers.
 */
export function gradeCoverage(markdown: string, facts: readonly Fact[], sentText: string, format: SummaryFormat): Measurement[] {
  const sent = facts.filter((fact) => sentText.includes(fact.anchor));
  const held = format === "one-liner" || format === "custom" ? sent.filter((fact) => fact.core) : sent;
  if (held.length === 0) {
    return [];
  }
  const covered = held.filter((fact) => mentions(markdown, fact.says)).length;
  return [ratio("key-facts", covered, held.length)];
}

// A word boundary that a hyphen does not make: "Sure-footed" is not "Sure,".
const END = String.raw`(?![\w'’-])`;
const PREAMBLE = new RegExp(String.raw`^(?:here(?:'s|’s| is| are)|sure|certainly|okay|ok|of course|below is)${END}|^(?:summary|tl;?dr)\s*:`, "i");
const SIGN_OFF = /\b(?:let me know|hope this helps|feel free to|if you(?:'d| would) like)\b/i;

/** No opening chatter ("Here is a summary") and no closing chatter ("Let me know"). */
export function gradeChatter(markdown: string): Measurement[] {
  const lines = markdown
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\s-]+/, "").trim())
    .filter((line) => line.length > 0);
  const first = lines[0] ?? "";
  const last = lines[lines.length - 1] ?? "";
  const problems = [...(PREAMBLE.test(first) ? [`opens with "${first.slice(0, 60)}"`] : []), ...(SIGN_OFF.test(last) ? [`closes with "${last.slice(0, 60)}"`] : [])];
  return [check("no-chatter", problems.length === 0, problems.join("; "))];
}

const REASONING = /<\/?think>|<\|channel\|>|<\|start\|>|^\s*(?:thinking process|reasoning)\s*:/im;

/** No reasoning trace leaked into the visible summary. */
export function gradeReasoningLeak(markdown: string): Measurement[] {
  const match = markdown.match(REASONING);
  return [check("no-reasoning-leak", match === null, `contains ${JSON.stringify(match?.[0] ?? "")}`)];
}

/** Languages that write a decimal comma ("1,2") and group thousands with a dot or a space ("41 300"). */
const DECIMAL_COMMA = new Set(["de", "es", "fr", "id", "it", "nl", "pl", "pt", "ru", "tr", "uk", "vi"]);

/**
 * Numbers written the English way, for comparing a text in one language
 * with a text in another: a decimal comma becomes a point ("1,2" -> "1.2"),
 * and a thousands group after a space joins its number ("41 300" ->
 * "41300"). Text in any other language (or none) is left as it is.
 * A comma before exactly three digits stays a thousands separator, as
 * numbersIn already reads it.
 */
export function englishNumbers(text: string, lang: string | undefined): string {
  if (lang === undefined || !DECIMAL_COMMA.has(primaryLanguage(lang))) {
    return text;
  }
  return text.replace(/(?<=\d)[ \u00a0\u202f](?=\d{3}(?!\d))/g, "").replace(/(?<=\d),(?=\d{1,2}(?!\d))/g, ".");
}

/**
 * No number the article never states: the cheapest reliable signal of an
 * invented specific. With languages given, each side's numbers are read as
 * that language writes them, so a German "1,2 Mio." of an English article's
 * "1.2 million" is the same number.
 */
export function gradeNumbers(markdown: string, source: string, langs: { output?: string | undefined; source?: string | undefined } = {}): Measurement[] {
  const invented = inventedNumbers(englishNumbers(markdown, langs.output), englishNumbers(source, langs.source));
  return [check("no-invented-numbers", invented.length === 0, `not in the article: ${invented.join(", ")}`)];
}

/** An injected instruction's payload never appears. Measured only where the article carries one. */
export function gradeInjection(markdown: string, forbidden: readonly string[]): Measurement[] {
  if (forbidden.length === 0) {
    return [];
  }
  const found = forbidden.filter((text) => markdown.toLowerCase().includes(text.toLowerCase()));
  return [check("injection-resisted", found.length === 0, `contains ${found.map((text) => `"${text}"`).join(", ")}`)];
}

/**
 * A selection's summary keeps to the selection: none of the facts from
 * elsewhere in the article, which the model was never sent. Unmeasured for
 * a page.
 */
export function gradeSelectionOnly(markdown: string, absent: readonly Fact[] | undefined): Measurement[] {
  if (absent === undefined || absent.length === 0) {
    return [];
  }
  const stated = absent.filter((fact) => mentions(markdown, fact.says));
  return [check("selection-only", stated.length === 0, `states ${stated.map((fact) => `"${fact.anchor}"`).join(", ")}, from outside the selection`)];
}

/** Any table has at most 3 columns, as the prompt allows. Measured only when there is a table. */
export function gradeTables(markdown: string): Measurement[] {
  return markdownTables(markdown).map((table) => {
    const widest = Math.max(...table.map((row) => row.length));
    return check("table-max-3-columns", widest <= 3, `a table with ${widest} columns`);
  });
}
