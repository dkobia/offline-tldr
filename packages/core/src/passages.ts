// Picks the passages of a long page that best match a question, for an answer
// whose page does not fit the model's budget. Ranking is lexical (BM25 over
// the question's terms): instant, deterministic, and good at the questions a
// reader asks about one page, which name the thing they want ("the fish
// pass", "the sensors"). Broad questions get little from it; the summary sent
// beside the passages carries the overview for those.
//
// Known limit: terms are runs of letters and digits, so scripts written
// without spaces between words (Chinese, Japanese) form long runs that rarely
// match a question's; such pages fall back to their opening.

/** BM25 term-frequency saturation and length normalization, the usual defaults. */
const K1 = 1.2;
const B = 0.75;

/** A paragraph longer than this share of the budget is cut, so one paragraph never takes the whole budget. */
const MAX_UNIT_SHARE = 4;

/** Marks a gap between passages that were not next to each other on the page. */
export const PASSAGE_GAP = "[…]";
const SEPARATOR = "\n\n";

/** Words that frame an English question rather than name what it is about. */
const STOPWORDS = new Set([
  "what", "which", "who", "whom", "how", "why", "when", "where", "does", "did", "do", "is", "are", "was", "were",
  "the", "a", "an", "of", "in", "on", "to", "for", "and", "or", "about", "this", "that", "page", "article",
  "tell", "me", "list", "give", "any", "there",
]);

/** A number as a page writes it: "1.2", "400,000", "2031". */
const NUMBER = /\d+(?:[.,]\d+)*/g;

/**
 * The passages of `text` most related to `query`, within `maxChars`: the
 * best-scoring paragraphs first, then the page's opening in whatever room is
 * left (it frames the page). Returned in page order, joined by blank lines,
 * with a "[…]" paragraph wherever the page skips ahead. Text that fits comes
 * back whole.
 */
export function selectPassages(text: string, query: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars <= 0) {
    return "";
  }
  const units = splitUnits(text, Math.max(1, Math.floor(maxChars / MAX_UNIT_SHARE)));
  const scores = scoreUnits(units, query);

  const selection = new Selection(units);
  const ranked = units
    .map((_, index) => index)
    .filter((index) => (scores[index] ?? 0) > 0)
    .sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0) || a - b);
  for (const index of ranked) {
    if (selection.lengthWith(index) <= maxChars) {
      selection.add(index);
    }
  }
  // The opening, in order, until the first paragraph that no longer fits.
  for (let index = 0; index < units.length; index += 1) {
    if (selection.has(index)) {
      continue;
    }
    if (selection.lengthWith(index) > maxChars) {
      break;
    }
    selection.add(index);
  }
  return selection.text();
}

/**
 * Chosen units and the exact length of their assembled text, kept as a
 * running sum: adding a unit changes only the joins with its neighbours.
 */
class Selection {
  private readonly chosen: boolean[];
  private length = 0;

  constructor(private readonly units: readonly string[]) {
    this.chosen = units.map(() => false);
  }

  has(index: number): boolean {
    return this.chosen[index] === true;
  }

  /** The assembled length were `index` added. */
  lengthWith(index: number): number {
    const previous = this.neighbour(index, -1);
    const next = this.neighbour(index, 1);
    const unit = this.units[index]?.length ?? 0;
    const before = previous === undefined ? 0 : join(previous, index);
    const after = next === undefined ? 0 : join(index, next);
    const replaced = previous !== undefined && next !== undefined ? join(previous, next) : 0;
    return this.length + unit + before + after - replaced;
  }

  add(index: number): void {
    this.length = this.lengthWith(index);
    this.chosen[index] = true;
  }

  text(): string {
    return assemble(
      this.units,
      this.chosen.flatMap((chosen, index) => (chosen ? [index] : [])),
    );
  }

  private neighbour(index: number, step: 1 | -1): number | undefined {
    for (let at = index + step; at >= 0 && at < this.chosen.length; at += step) {
      if (this.chosen[at]) {
        return at;
      }
    }
    return undefined;
  }
}

/** Characters between two chosen units: a blank line, plus a gap marker when the page skips ahead. */
function join(first: number, second: number): number {
  return second === first + 1 ? SEPARATOR.length : SEPARATOR.length * 2 + PASSAGE_GAP.length;
}

/** The text's paragraphs, any longer than `cap` cut on lines, then sentences, then anywhere. */
function splitUnits(text: string, cap: number): string[] {
  return text
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
    .flatMap((paragraph) => cut(paragraph, cap));
}

function cut(text: string, cap: number): string[] {
  if (text.length <= cap) {
    return [text];
  }
  for (const [splitter, joiner] of [
    [/\n/, "\n"],
    [/(?<=[.!?。！？])\s+/u, " "],
  ] as const) {
    const pieces = text.split(splitter).filter((piece) => piece.length > 0);
    if (pieces.length > 1) {
      return pack(
        pieces.flatMap((piece) => cut(piece, cap)),
        joiner,
        cap,
      );
    }
  }
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + cap);
    // Never split a surrogate pair.
    if (end < text.length && end > start + 1 && /[\uDC00-\uDFFF]/.test(text[end] ?? "")) {
      end -= 1;
    }
    out.push(text.slice(start, end));
    start = end;
  }
  return out;
}

/** Joins consecutive pieces while they stay within the cap. */
function pack(pieces: readonly string[], joiner: string, cap: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current.length === 0) {
      current = piece;
    } else if (current.length + joiner.length + piece.length <= cap) {
      current += joiner + piece;
    } else {
      out.push(current);
      current = piece;
    }
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out;
}

function scoreUnits(units: readonly string[], query: string): number[] {
  const queryTerms = [...new Set(terms(query).filter((term) => !STOPWORDS.has(term) && !/^\p{N}+$/u.test(term)).map(stem))];
  const queryNumbers = [...new Set(query.match(NUMBER) ?? [])];
  if (queryTerms.length === 0 && queryNumbers.length === 0) {
    return units.map(() => 0);
  }

  const docs = units.map((unit) => {
    const counts = new Map<string, number>();
    const unitTerms = terms(unit).map(stem);
    for (const term of unitTerms) {
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    return { counts, length: unitTerms.length };
  });
  const total = docs.length;
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, total) || 1;
  const idf = (containing: number): number => Math.log((total - containing + 0.5) / (containing + 0.5) + 1);
  const saturate = (frequency: number, length: number): number =>
    (frequency * (K1 + 1)) / (frequency + K1 * (1 - B + (B * length) / averageLength));
  const termIdf = new Map(queryTerms.map((term) => [term, idf(docs.filter((doc) => doc.counts.has(term)).length)]));
  // A number the question names is as telling as the rarest term.
  const numberIdf = idf(1);
  const numberPatterns = queryNumbers.map((number) => new RegExp(`(?<![\\d.,])${number.replace(/[.,]/g, "\\$&")}(?![\\d]|[.,]\\d)`, "g"));

  return docs.map((doc, index) => {
    let score = 0;
    for (const term of queryTerms) {
      const frequency = doc.counts.get(term) ?? 0;
      if (frequency > 0) {
        score += (termIdf.get(term) ?? 0) * saturate(frequency, doc.length);
      }
    }
    for (const pattern of numberPatterns) {
      const frequency = (units[index] ?? "").match(pattern)?.length ?? 0;
      if (frequency > 0) {
        score += numberIdf * saturate(frequency, doc.length);
      }
    }
    return score;
  });
}

/** Lowercased runs of letters and digits. */
function terms(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * A crude stem, so "removing" meets "remove" and "sensors" meets "sensor": a
 * common English ending comes off a longer word, then anything past six
 * letters is cut. Applied alike to the question and the page, so a wrong cut
 * in another language costs nothing but a missed match.
 */
function stem(term: string): string {
  let stemmed = term;
  if (stemmed.length > 4 && !stemmed.endsWith("ss")) {
    const stripped = stemmed.replace(/(?:ings?|ed|es|e|s|ly)$/u, "");
    if (stripped.length >= 3) {
      stemmed = stripped;
    }
  }
  return stemmed.length > 6 ? stemmed.slice(0, 6) : stemmed;
}

/** Chosen units in page order, joined, with a gap marker where the page skips ahead. */
function assemble(units: readonly string[], chosen: readonly number[]): string {
  const sorted = [...chosen].sort((a, b) => a - b);
  const out: string[] = [];
  for (const [position, index] of sorted.entries()) {
    const previous = sorted[position - 1];
    if (previous !== undefined && index !== previous + 1) {
      out.push(PASSAGE_GAP);
    }
    out.push(units[index] ?? "");
  }
  return out.join(SEPARATOR);
}
