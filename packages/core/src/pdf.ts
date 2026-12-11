// A PDF as an article, from the text pdf.js finds on its pages: items joined
// into lines by position, lines into paragraphs, a word broken across a line
// end put back together, running headers, footers, and page numbers dropped,
// and a title from the document's metadata, its first prominent line, or the
// file's name. Pure: the extension fetches and parses the PDF, this only
// assembles what pdf.js reports.

import type { ExtractedArticle } from "./index";

/** The most of a PDF the extension downloads, in bytes; a larger one is not read. */
export const MAX_PDF_BYTES = 25 * 1024 * 1024;

/** The most pages read; a longer PDF is summarized from its first pages, with a note saying so. */
export const MAX_PDF_PAGES = 300;

/**
 * Whether the document is the browser's viewer showing a PDF at the tab's
 * own address: a document of type application/pdf, or one whose body is only
 * the viewer's `<embed type="application/pdf">` of this address (Chrome's
 * viewer page), not a web page that embeds some other PDF.
 */
export function isPdfViewer(document: Document): boolean {
  if (document.contentType === "application/pdf") {
    return true;
  }
  const body = document.body;
  const only = body !== null && body.children.length === 1 ? body.firstElementChild : null;
  if (only === null || only.tagName.toLowerCase() !== "embed" || only.getAttribute("type") !== "application/pdf") {
    return false;
  }
  const src = only.getAttribute("src") ?? "";
  return src === "" || src === "about:blank" || src === document.URL;
}

/** One run of text as pdf.js reports it, in PDF units (y grows upward from the page's bottom). */
export interface PdfTextItem {
  str: string;
  /** Where the run starts (the item's transform[4] and transform[5]). */
  x: number;
  y: number;
  width: number;
  /** The font's size (the item's height). */
  height: number;
}

/** One line of a page, in reading order. */
export interface PdfLine {
  text: string;
  x: number;
  /** Where the line ends on the right. */
  end: number;
  y: number;
  /** The line's font size (its tallest run). */
  size: number;
}

/** What the extension's PDF reader hands back: each page read, as lines. */
export interface PdfContent {
  /** The pages read, first to last (at most MAX_PDF_PAGES). */
  pages: PdfLine[][];
  /** How many pages the PDF has. */
  numPages: number;
  /** The document's own title (its metadata), when it has one. */
  title?: string;
}

/**
 * A page's text items as lines, in the order the PDF draws them (which is
 * reading order for most PDFs, columns included): an item joins the line
 * before it when it sits on the same baseline to the right of it, with a
 * space when there is a gap between them.
 */
export function pdfPageLines(items: readonly PdfTextItem[]): PdfLine[] {
  const lines: PdfLine[] = [];
  let line: PdfLine | null = null;
  for (const item of items) {
    const size = Math.abs(item.height);
    if (item.str.length === 0 || !Number.isFinite(item.x) || !Number.isFinite(item.y)) {
      continue;
    }
    const tolerance = Math.max(1, Math.min(size, line?.size ?? size) * 0.5);
    if (line !== null && Math.abs(item.y - line.y) <= tolerance && item.x >= line.end - Math.max(1, size)) {
      const gap = item.x - line.end;
      const spaced = /\s$/.test(line.text) || /^\s/.test(item.str);
      line.text += !spaced && gap > Math.max(size, line.size) * 0.15 ? ` ${item.str}` : item.str;
      line.end = Math.max(line.end, item.x + Math.abs(item.width));
      line.size = Math.max(line.size, size);
      continue;
    }
    if (line !== null) {
      pushLine(lines, line);
    }
    line = { text: item.str, x: item.x, end: item.x + Math.abs(item.width), y: item.y, size };
  }
  if (line !== null) {
    pushLine(lines, line);
  }
  return lines;
}

function pushLine(lines: PdfLine[], line: PdfLine): void {
  const text = line.text.replace(/\s+/g, " ").trim();
  if (text.length > 0) {
    lines.push({ ...line, text });
  }
}

/** A line that only numbers its page: "7", "- 7 -", "Page 7", "7 of 12", "vii". */
const PAGE_NUMBER = /^(?:[-\u2013\u2014\s]*(?:page|p\.|seite|página|pagina)?\s*(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:of|\/|von|de|sur)\s*\d{1,4})?[-\u2013\u2014\s]*)$/i;

/** How many lines at each end of a page can be a running header or footer. */
const MARGIN_LINES = 2;

/** A margin line's identity across pages: its text with its numbers taken out, so "Page 3 of 9" matches "Page 4 of 9". */
function marginKey(text: string): string {
  return text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
}

/**
 * Running headers and footers: margin lines (the first and last two of a
 * page) whose text, numbers aside, recurs in the margins of at least half
 * the pages (and at least two). One page has none.
 */
function runningLines(pages: readonly PdfLine[][]): Set<string> {
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const keys = new Set([...lines.slice(0, MARGIN_LINES), ...lines.slice(-MARGIN_LINES)].map((line) => marginKey(line.text)));
    for (const key of keys) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const threshold = Math.max(2, Math.ceil(pages.length / 2));
  return new Set([...counts].filter(([, count]) => count >= threshold).map(([key]) => key));
}

/** The page's lines without its running header, footer, and page number. */
function bodyLines(lines: readonly PdfLine[], running: ReadonlySet<string>): PdfLine[] {
  return lines.filter((line, index) => {
    const margin = index < MARGIN_LINES || index >= lines.length - MARGIN_LINES;
    return !(margin && (running.has(marginKey(line.text)) || PAGE_NUMBER.test(line.text)));
  });
}

function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

const SENTENCE_END = /[.!?:;…]["”’)\]]?$/;

/**
 * One page's body lines as paragraphs. A line continues the paragraph
 * before it unless the gap above it is clearly wider than the page's usual
 * line spacing, its size differs (a heading), or the line before it ended a
 * sentence well short of the right margin (a paragraph's last line).
 */
function pageParagraphs(lines: readonly PdfLine[]): string[] {
  const paragraphs: string[] = [];
  const gaps: number[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const above = lines[index - 1];
    const line = lines[index];
    if (above && line && Math.abs(above.size - line.size) < 0.5 && above.y > line.y) {
      gaps.push(above.y - line.y);
    }
  }
  const spacing = median(gaps);
  const rightEdge = Math.max(...lines.map((line) => line.end));
  const bodySize = median(lines.map((line) => line.size));
  let current = "";
  lines.forEach((line, index) => {
    const above = index > 0 ? lines[index - 1] : undefined;
    const breaks =
      above === undefined ||
      (spacing > 0 && above.y - line.y > spacing * 1.4) ||
      above.y < line.y ||
      Math.abs(above.size - line.size) > Math.max(1, bodySize * 0.15) ||
      (SENTENCE_END.test(above.text) && above.end < rightEdge - Math.max(line.size, bodySize) * 4);
    if (breaks) {
      if (current.length > 0) {
        paragraphs.push(current);
      }
      current = line.text;
    } else {
      current = joinLines(current, line.text);
    }
  });
  if (current.length > 0) {
    paragraphs.push(current);
  }
  return paragraphs;
}

/**
 * Two lines of one paragraph as one: a word broken at the line end with a
 * hyphen ("trans-" then "port") is put back together, a soft hyphen goes,
 * and anything else gets a space.
 */
export function joinLines(before: string, after: string): string {
  const soft = before.endsWith("­");
  if (soft || (/\p{Ll}-$/u.test(before) && /^\p{Ll}/u.test(after))) {
    return before.slice(0, -1) + after;
  }
  return `${before} ${after}`;
}

/** A metadata title that is no title: empty, a file name, or a word processor's placeholder. */
function usableTitle(title: string | undefined): string | null {
  const trimmed = (title ?? "").replace(/\s+/g, " ").trim();
  if (trimmed.length < 3 || /\.(pdf|docx?|odt|rtf|txt|pages|indd|tex)$/i.test(trimmed) || /^(untitled|microsoft word - |document\d*$|title$)/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/** The first page's first prominent line (clearly larger than its body text, near the top), when it has one. */
function prominentLine(lines: readonly PdfLine[]): string | null {
  const bodySize = median(lines.map((line) => line.size));
  for (const line of lines.slice(0, 10)) {
    if (line.size >= bodySize * 1.2 && line.text.length >= 3 && line.text.length <= 200 && /\p{L}/u.test(line.text)) {
      return line.text;
    }
  }
  return null;
}

/** The file's name from its URL, without ".pdf"; "PDF" when it has none. */
export function pdfFileName(url: string): string {
  let name = "";
  try {
    const path = new URL(url).pathname;
    name = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  } catch {
    name = "";
  }
  name = name.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim();
  return name.length > 0 ? name : "PDF";
}

/**
 * The PDF as an article: its pages' paragraphs in order (a paragraph that
 * runs on to the next page joined back up), without running headers,
 * footers, or page numbers. The title is the metadata's, else the first
 * page's first prominent line, else the file's name. Null when the PDF has
 * no text to read (scanned pages are images).
 */
export function pdfArticle(content: PdfContent, url: string): ExtractedArticle | null {
  const running = content.pages.length > 1 ? runningLines(content.pages) : new Set<string>();
  const pages = content.pages.map((lines) => bodyLines(lines, running));
  const paragraphs: string[] = [];
  for (const lines of pages) {
    const onPage = pageParagraphs(lines);
    const first = onPage[0];
    const last = paragraphs.at(-1);
    if (first !== undefined && last !== undefined && !SENTENCE_END.test(last) && /^\p{Ll}/u.test(first)) {
      // The paragraph runs on from the page before.
      paragraphs[paragraphs.length - 1] = joinLines(last, first);
      onPage.shift();
    }
    paragraphs.push(...onPage);
  }
  const text = paragraphs.join("\n\n");
  if (text.replace(/[\s\p{P}\d]/gu, "").length < 20) {
    return null;
  }
  const title = usableTitle(content.title) ?? prominentLine(pages[0] ?? []) ?? pdfFileName(url);
  return { title, text };
}

/**
 * The note for a PDF longer than the pages read; null when every page was
 * read. It says only what was read, not what the summary covers: a long
 * read may also be cut to fit the model, which the summary's own note says.
 */
export function pdfPagesNote(content: Pick<PdfContent, "pages" | "numPages">): string | null {
  return content.numPages > content.pages.length ? `This PDF has ${content.numPages} pages; only the first ${content.pages.length} were read.` : null;
}
