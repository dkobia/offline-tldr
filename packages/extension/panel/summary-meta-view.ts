// The quiet line under a finished summary: how long the source was (and how
// much of it the model read, when a long page was cut), the reading time the
// summary saves, the format, and the model that wrote it
// ("1,840 words · saves about 7 min · Bullet points · gemma-4-e4b").
// The saving counts only the words the model read: a summary of a cut page
// saves no reading of the part it never saw. Each
// part shows only when known, so an entry from an older version, which knows
// none of them, shows no line. Pure; main.ts only paints it.

import type { SummaryMeta } from "@offline-tldr/shared";

/** An adult's average silent reading speed for nonfiction, in words a minute. */
export const READING_WORDS_PER_MINUTE = 238;

/** Minutes of reading the summary saves over its source, rounded; 0 when that is under a whole minute. */
export function minutesSaved(sourceWords: number, summaryWords: number): number {
  const minutes = (sourceWords - summaryWords) / READING_WORDS_PER_MINUTE;
  return minutes < 1 ? 0 : Math.round(minutes);
}

/** A count as the panel writes numbers: "1,840". */
export function formatCount(count: number): string {
  return count.toLocaleString("en-US");
}

/** The model's name as the line shows it: a server's "vendor/model" by its last part, which names it. */
export function shortModelName(model: string): string {
  const last = model.split("/").at(-1)?.trim() ?? "";
  return last.length > 0 ? last : model;
}

export interface MetaLine {
  /** The line itself. */
  text: string;
  /** Its hover title: the same, with the model's whole name. */
  title: string;
}

/**
 * The line for a finished summary, or null when nothing about it is known.
 * `summaryWords` is the summary's own length, which the saving leaves out;
 * a selection's words are "selected words".
 */
export function metaLine(meta: SummaryMeta, { selection, summaryWords }: { selection: boolean; summaryWords: number }): MetaLine | null {
  const parts: string[] = [];
  if (meta.sourceWords !== undefined) {
    const noun = meta.sourceWords === 1 ? "word" : "words";
    const read = meta.readWords !== undefined && meta.readWords < meta.sourceWords ? meta.readWords : meta.sourceWords;
    parts.push(
      read < meta.sourceWords
        ? `${formatCount(read)} of ${formatCount(meta.sourceWords)} ${selection ? `selected ${noun}` : noun} read`
        : `${formatCount(meta.sourceWords)} ${selection ? `selected ${noun}` : noun}`,
    );
    const saved = minutesSaved(read, summaryWords);
    if (saved >= 1) {
      parts.push(`saves about ${formatCount(saved)} min`);
    }
  }
  if (meta.format !== undefined && meta.format.length > 0) {
    parts.push(meta.format);
  }
  const hover = [...parts];
  if (meta.model !== undefined && meta.model.length > 0) {
    parts.push(shortModelName(meta.model));
    hover.push(meta.model);
  }
  return parts.length === 0 ? null : { text: parts.join(" · "), title: hover.join(" · ") };
}
