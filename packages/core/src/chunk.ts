// Fits article text into a model's context budget: planBudget splits a known
// context between article and generation, fitToBudget drops what does not
// fit on a paragraph boundary, and splitIntoParts cuts a long article into
// parts that each fit one pass (see summarize.ts for how they are used).

/** Conservative for English prose; measured ~4.65 on a long news feature with the gemma tokenizer. */
const CHARS_PER_TOKEN = 4;

/** System prompt, format instruction, title, and chat template. */
const PROMPT_OVERHEAD_TOKENS = 256;

/** Fallback when the runtime cannot report its context: ~5k tokens, safe for common 8k-context local models. */
export const DEFAULT_INPUT_CHAR_BUDGET = 20_000;

/** A tiny context has no room for the generation cap; send ~1k tokens of article rather than nothing. */
export const MIN_INPUT_CHAR_BUDGET = 4_000;

/** ~40k tokens: keeps prompt processing on a laptop within tens of seconds. Longer pages are summarized in parts. */
export const MAX_INPUT_CHAR_BUDGET = 160_000;

/**
 * Flat extra on the generation cap for models that cannot disable thinking
 * and would otherwise spend the whole budget reasoning. A model known not to
 * think (the browser's built-in one) gets none, so a small context is not
 * mostly reserved for reasoning that never happens.
 */
export const THINKING_HEADROOM_TOKENS = 4096;

/**
 * Ceiling on generated tokens: words-to-tokens headroom so a runaway
 * generation cannot go on forever, plus the thinking headroom.
 */
export function outputTokenCap(maxWords: number, headroom: number = THINKING_HEADROOM_TOKENS): number {
  return maxWords * 4 + headroom;
}

/** Below this the model cannot finish even a one-liner; a context this small is unusable anyway. */
const MIN_OUTPUT_TOKENS = 256;

export interface BudgetInput {
  /** Context length of the loaded model in tokens; null when the runtime does not report it. */
  contextTokens: number | null;
  maxWords: number;
  /** Whether the model may spend output tokens reasoning before the summary (default: assume it may). */
  reasoning?: boolean;
}

export interface Budget {
  /** Characters of article text to send. */
  inputChars: number;
  /** Cap on generated tokens to request; never overlaps the input inside a known context. */
  outputTokens: number;
}

/**
 * Splits a known context between article text and generation so the two
 * never overlap: the article gets what is left after the full generation cap,
 * and when the context is too small for that (the floor kicks in) the cap
 * shrinks to what remains instead. Unknown contexts get the fixed defaults.
 */
export function planBudget({ contextTokens, maxWords, reasoning = true }: BudgetInput): Budget {
  const cap = outputTokenCap(maxWords, reasoning ? THINKING_HEADROOM_TOKENS : 0);
  if (contextTokens === null || !Number.isFinite(contextTokens)) {
    return { inputChars: DEFAULT_INPUT_CHAR_BUDGET, outputTokens: cap };
  }
  const available = (contextTokens - cap - PROMPT_OVERHEAD_TOKENS) * CHARS_PER_TOKEN;
  const inputChars = Math.min(MAX_INPUT_CHAR_BUDGET, Math.max(MIN_INPUT_CHAR_BUDGET, Math.floor(available)));
  const remaining = contextTokens - PROMPT_OVERHEAD_TOKENS - Math.ceil(inputChars / CHARS_PER_TOKEN);
  if (remaining >= MIN_OUTPUT_TOKENS) {
    return { inputChars, outputTokens: Math.min(cap, remaining) };
  }
  // Too small even for the input floor plus the output floor: the input
  // yields, down to nothing, so the request still fits the context.
  const inputTokens = Math.max(0, contextTokens - PROMPT_OVERHEAD_TOKENS - MIN_OUTPUT_TOKENS);
  return { inputChars: inputTokens * CHARS_PER_TOKEN, outputTokens: MIN_OUTPUT_TOKENS };
}

export interface FittedText {
  text: string;
  truncated: boolean;
}

export function fitToBudget(text: string, maxChars: number = DEFAULT_INPUT_CHAR_BUDGET): FittedText {
  return fitOnBoundary(text, maxChars, "\n\n");
}

/** Like fitToBudget, on line boundaries: for notes, whose bullets are one per line. */
export function fitLines(text: string, maxChars: number): FittedText {
  return fitOnBoundary(text, maxChars, "\n");
}

function fitOnBoundary(text: string, maxChars: number, separator: string): FittedText {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }

  const blocks = text.split(separator);
  const kept: string[] = [];
  let used = 0;
  for (const block of blocks) {
    const cost = block.length + (kept.length > 0 ? separator.length : 0);
    if (used + cost > maxChars) {
      break;
    }
    kept.push(block);
    used += cost;
  }

  // A single block larger than the whole budget: hard-cut it.
  if (kept.length === 0) {
    // slice(0, negative) would count from the end and keep nearly everything.
    return { text: text.slice(0, Math.max(0, maxChars)), truncated: true };
  }
  return { text: kept.join(separator), truncated: true };
}

/** The most parts one run summarizes; text past them is dropped. Each part is a full model call. */
export const MAX_PARTS = 8;

/** A heading as extraction emits it: a short paragraph that does not end like a sentence. */
const HEADING_MAX_CHARS = 100;

/** How far from a part's even share a break may move to land before a heading. */
const HEADING_WINDOW = 0.25;

function looksLikeHeading(paragraph: string): boolean {
  const trimmed = paragraph.trim();
  return trimmed.length > 0 && trimmed.length <= HEADING_MAX_CHARS && !/[.!?:;,…"”'’)\]]$/.test(trimmed);
}

/**
 * Cuts text into parts of at most maxChars, in order, packing whole
 * paragraphs. It uses as few parts as the bound allows (the count a greedy
 * fill gives, which is the minimum for parts kept in order) and balances
 * them: each break lands near an even share of what is left, moving up to a
 * quarter of a share to fall before a heading, so parts tend to follow
 * sections, but never where the rest would need more parts than remain.
 * Only a paragraph larger than maxChars is cut, into maxChars pieces. Text
 * that fits comes back as one part.
 *
 * With `fill`, each part instead takes as much as the bound allows: for a
 * text longer than the parts that will be kept, so they carry the most.
 */
export function splitIntoParts(text: string, maxChars: number, options: { fill?: boolean } = {}): string[] {
  return splitIntoSpans(text, maxChars, options).map((span) => span.text);
}

/** One part of a text, and where it ends in that text. */
export interface PartSpan {
  text: string;
  /**
   * The offset in the original text just past the part's last character, so
   * `text.slice(0, end)` is everything up to and including this part. A part
   * is not always a plain slice (the pieces of a paragraph cut at the bound
   * are joined by a blank line), but where it ends always is.
   */
  end: number;
}

/** splitIntoParts, with where each part ends in the original text: how much of it a run that stops at a part has read. */
export function splitIntoSpans(text: string, maxChars: number, { fill = false }: { fill?: boolean } = {}): PartSpan[] {
  if (maxChars <= 0) {
    throw new RangeError("maxChars must be positive");
  }
  if (text.length <= maxChars) {
    return [{ text, end: text.length }];
  }

  // Each unit's end in the original text, beside it.
  const paragraphs: string[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const paragraph of text.split("\n\n")) {
    const start = offset;
    offset += paragraph.length + 2;
    if (paragraph.length <= maxChars) {
      paragraphs.push(paragraph);
      ends.push(start + paragraph.length);
      continue;
    }
    // An oversized paragraph is cut at the bound. A short paragraph right
    // before it (a heading, a label) goes into its first piece rather than
    // making a part of its own, which would spend a model call on it.
    const previous = paragraphs.at(-1);
    const leads = previous !== undefined && previous.length < maxChars / 4;
    const lead = leads ? `${paragraphs.pop()}\n\n` : "";
    if (leads) {
      ends.pop();
    }
    // The lead is the unit just before, which ends where this paragraph's separator starts.
    const wholeStart = start - lead.length;
    const whole = lead + paragraph;
    for (let at = 0; at < whole.length; at += maxChars) {
      paragraphs.push(whole.slice(at, at + maxChars));
      ends.push(wholeStart + Math.min(at + maxChars, whole.length));
    }
  }
  const count = paragraphs.length;

  // furthest[i]: where a part starting at paragraph i ends when filled to
  // the bound. needed[i]: how many parts the paragraphs from i on take when
  // each is filled that way, the fewest possible.
  const furthest = new Array<number>(count);
  let end = 0;
  let length = 0;
  for (let first = 0; first < count; first += 1) {
    if (end <= first) {
      end = first + 1;
      length = paragraphs[first]?.length ?? 0;
    }
    while (end < count && length + 2 + (paragraphs[end]?.length ?? 0) <= maxChars) {
      length += 2 + (paragraphs[end]?.length ?? 0);
      end += 1;
    }
    furthest[first] = end;
    length -= (paragraphs[first]?.length ?? 0) + (end > first + 1 ? 2 : 0);
  }
  const needed = new Array<number>(count + 1).fill(0);
  for (let first = count - 1; first >= 0; first -= 1) {
    needed[first] = 1 + (needed[furthest[first] ?? count] ?? 0);
  }

  const parts: PartSpan[] = [];
  let first = 0;
  while (first < count) {
    const last = furthest[first] ?? count;
    let best = last;
    if (!fill && last < count) {
      // Every break that keeps the rest within the parts left, scored by
      // distance from the even share; a break before a heading near the
      // share wins. Filling to the bound is always one of them.
      const remaining = needed[first] ?? 1;
      const share = joinedLength(paragraphs.slice(first)) / remaining;
      let bestScore = Number.POSITIVE_INFINITY;
      let partLength = paragraphs[first]?.length ?? 0;
      for (let cut = first + 1; cut <= last; cut += 1) {
        if ((needed[cut] ?? 0) <= remaining - 1) {
          const distance = Math.abs(partLength - share);
          const atHeading = looksLikeHeading(paragraphs[cut] ?? "") && distance <= share * HEADING_WINDOW;
          const score = atHeading ? distance - share : distance;
          if (score < bestScore) {
            best = cut;
            bestScore = score;
          }
        }
        partLength += 2 + (paragraphs[cut]?.length ?? 0);
      }
    }
    parts.push({ text: paragraphs.slice(first, best).join("\n\n"), end: ends[best - 1] ?? text.length });
    first = best;
  }
  return parts;
}

function joinedLength(paragraphs: readonly string[]): number {
  return paragraphs.reduce((sum, paragraph) => sum + paragraph.length, 0) + Math.max(0, paragraphs.length - 1) * 2;
}
