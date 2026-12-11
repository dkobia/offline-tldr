// What "Copy as Markdown" and "Download .md" hand the reader: the summary
// under its page's title and address, and for a download the same with YAML
// frontmatter, in a file named from the title. Pure, so the quoting and the
// naming are unit-tested; main.ts only copies or downloads the result.

/** The summary and where it came from. */
export interface SummarySource {
  /** The page's title; may be empty. */
  title: string;
  /** The page's address. */
  url: string;
  /** The summary's Markdown. */
  markdown: string;
  /** The summary is of the reader's selection, not the whole page. */
  selection: boolean;
}

/** What a download's frontmatter adds; absent fields are left out. */
export interface SummaryDetails {
  /** The format as the menu shows it. */
  format?: string;
  /** The model that wrote it. */
  model?: string;
  /** When it is saved; the frontmatter gives the reader's local day. */
  date: Date;
}

/** The line under a selection summary's address, so it never reads as the page's. */
export const SELECTION_NOTE = "From a selection of the page.";

/** The heading when the page has no title. */
const UNTITLED = "Summary";

/** The summary as Markdown: the title as a heading, the address, then the summary. */
export function summaryMarkdown({ title, url, markdown, selection }: SummarySource): string {
  const blocks = [`# ${oneLine(title) || UNTITLED}`];
  if (url.length > 0) {
    blocks.push(oneLine(url));
  }
  if (selection) {
    blocks.push(SELECTION_NOTE);
  }
  blocks.push(markdown.trim());
  return `${blocks.join("\n\n")}\n`;
}

/** The Markdown file a download saves: frontmatter (title, url, date, format, model), then summaryMarkdown. */
export function summaryDocument(source: SummarySource, { format, model, date }: SummaryDetails): string {
  const fields: [string, string][] = [["title", yamlString(oneLine(source.title) || UNTITLED)]];
  if (source.url.length > 0) {
    fields.push(["url", yamlString(oneLine(source.url))]);
  }
  fields.push(["date", localDay(date)]);
  if (format !== undefined && format.length > 0) {
    fields.push(["format", yamlString(format)]);
  }
  if (model !== undefined && model.length > 0) {
    fields.push(["model", yamlString(model)]);
  }
  const frontmatter = ["---", ...fields.map(([key, value]) => `${key}: ${value}`), "---"].join("\n");
  return `${frontmatter}\n\n${summaryMarkdown(source)}`;
}

/**
 * A YAML double-quoted scalar of any text: backslash and quote escaped, and
 * every character YAML would read as a line break or does not allow raw
 * (controls, NEL, the Unicode line and paragraph separators, a BOM,
 * noncharacters) escaped by its code; a lone surrogate, which no YAML can
 * hold, becomes U+FFFD. Whatever a page's title holds, it stays one value.
 */
export function yamlString(value: string): string {
  let quoted = '"';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '"') {
      quoted += '\\"';
    } else if (char === "\\") {
      quoted += "\\\\";
    } else if (char === "\n") {
      quoted += "\\n";
    } else if (char === "\r") {
      quoted += "\\r";
    } else if (char === "\t") {
      quoted += "\\t";
    } else if (code >= 0xd800 && code <= 0xdfff) {
      quoted += "�";
    } else if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 || code === 0xfeff || code === 0xfffe || code === 0xffff) {
      quoted += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      quoted += char;
    }
  }
  return `${quoted}"`;
}

/** The longest file name a download gets, before ".md", in characters. */
const MAX_FILE_NAME = 80;

/** Names Windows keeps for devices, which a file may not take. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * A file name from the title: lowercase words joined by hyphens, accents
 * dropped from Latin letters, letters of any script kept, at most
 * MAX_FILE_NAME characters (cut at a hyphen when there is one), or
 * "summary" when the title leaves nothing.
 */
export function summaryFileName(title: string): string {
  let slug = title
    .normalize("NFKD")
    .replace(/([A-Za-z])\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  const chars = [...slug];
  if (chars.length > MAX_FILE_NAME) {
    const cut = chars.slice(0, MAX_FILE_NAME).join("");
    const hyphen = cut.lastIndexOf("-");
    slug = (hyphen > MAX_FILE_NAME / 2 ? cut.slice(0, hyphen) : cut).replace(/-+$/, "");
  }
  if (slug.length === 0) {
    slug = "summary";
  } else if (RESERVED_NAMES.test(slug)) {
    slug = `${slug}-summary`;
  }
  return `${slug}.md`;
}

/** The reader's calendar day, as an ISO date (2026-12-11). */
export function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Text on one line, its runs of whitespace (line breaks included) made single spaces. */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}
