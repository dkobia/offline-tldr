// Writes the authored PDF fixtures: node scripts/write-fixture-pdfs.mjs
//
// Each `*.txt` source in fixtures/pdfs and evals/fixtures/pdfs becomes the
// `.pdf` beside it: plain text laid out on A4 pages in Helvetica, with a
// running header and footer, page numbers, headings, and words hyphenated at
// line ends, so the tests and evals read a real PDF with pdf.js, made only
// from text written for them (never a real document). The output is
// deterministic, so the committed PDFs always match their sources.
//
// Source format, one directive or paragraph line per line:
//   % comment            kept out of the text (the leading ones go into the PDF as comments)
//   @title Text          the document's metadata title (none without it)
//   @header Text         a running header on every page
//   @footer Text         a running footer; {page} and {pages} are replaced
//   @page                start a new page
//   # Heading            a large heading; ## a smaller one
//   other lines          paragraph text; a blank line ends the paragraph

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIRECTORIES = ["fixtures/pdfs", "evals/fixtures/pdfs"];

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN_X = 72;
const TOP = 770;
const BOTTOM = 80;
const HEADER_Y = 805;
const FOOTER_Y = 40;
const BODY = { size: 10.5, leading: 14, font: "F1", after: 7 };
const H1 = { size: 20, leading: 26, font: "F2", after: 10 };
const H2 = { size: 13, leading: 18, font: "F2", after: 4 };

// Helvetica's advance widths (per 1000 units of the font size), printable ASCII from the space.
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];

function textWidth(text, size, font) {
  let units = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 32;
    units += code >= 32 && code <= 126 ? WIDTHS[code - 32] : 556;
  }
  return (units / 1000) * size * (font === "F2" ? 1.05 : 1);
}

// WinAnsiEncoding for the few characters outside Latin-1 an authored text uses.
const WIN_ANSI = new Map([
  ["€", 0x80], ["‚", 0x82], ["„", 0x84], ["…", 0x85], ["‘", 0x91], ["’", 0x92], ["“", 0x93], ["”", 0x94], ["•", 0x95], ["–", 0x96],
]);

function pdfString(text) {
  let out = "(";
  for (const char of text) {
    const code = WIN_ANSI.get(char) ?? char.codePointAt(0) ?? 63;
    if (char === "(" || char === ")" || char === "\\") {
      out += `\\${char}`;
    } else if (code >= 32 && code <= 126) {
      out += char;
    } else if (code <= 255) {
      out += `\\${code.toString(8).padStart(3, "0")}`;
    } else {
      throw new Error(`character ${JSON.stringify(char)} has no WinAnsi code`);
    }
  }
  return `${out})`;
}

/** Greedy wrap; a long lowercase word that does not fit is hyphenated when enough of it does. */
function wrap(text, style, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, style.size, style.font) <= width) {
      line = candidate;
      continue;
    }
    if (line && /^[a-z]{8,}[,.;:]?$/.test(word)) {
      let split = 0;
      for (let at = 4; at <= word.replace(/[,.;:]$/, "").length - 3; at += 1) {
        if (textWidth(`${line} ${word.slice(0, at)}-`, style.size, style.font) <= width) {
          split = at;
        }
      }
      if (split > 0) {
        lines.push(`${line} ${word.slice(0, split)}-`);
        line = word.slice(split);
        continue;
      }
    }
    if (line) {
      lines.push(line);
    }
    line = word;
  }
  if (line) {
    lines.push(line);
  }
  return lines;
}

function parseSource(source) {
  const doc = { comments: [], title: null, header: null, footer: null, blocks: [] };
  let paragraph = [];
  let leading = true;
  const flush = () => {
    if (paragraph.length > 0) {
      doc.blocks.push({ kind: "p", text: paragraph.join(" ") });
      paragraph = [];
    }
  };
  for (const raw of source.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("%")) {
      if (leading) {
        doc.comments.push(line);
      }
      continue;
    }
    leading = false;
    if (line.startsWith("@title ")) doc.title = line.slice(7).trim();
    else if (line.startsWith("@header ")) doc.header = line.slice(8).trim();
    else if (line.startsWith("@footer ")) doc.footer = line.slice(8).trim();
    else if (line === "@page") {
      flush();
      doc.blocks.push({ kind: "page" });
    } else if (line.startsWith("## ")) {
      flush();
      doc.blocks.push({ kind: "h2", text: line.slice(3).trim() });
    } else if (line.startsWith("# ")) {
      flush();
      doc.blocks.push({ kind: "h1", text: line.slice(2).trim() });
    } else if (line.trim() === "") flush();
    else paragraph.push(line.trim());
  }
  flush();
  return doc;
}

/** Lays the blocks out on pages: each page a list of drawn lines. */
function layout(doc) {
  const pages = [[]];
  let y = TOP;
  const width = PAGE_WIDTH - 2 * MARGIN_X;
  const newPage = () => {
    pages.push([]);
    y = TOP;
  };
  for (const block of doc.blocks) {
    if (block.kind === "page") {
      if (pages.at(-1).length > 0) newPage();
      continue;
    }
    const style = block.kind === "h1" ? H1 : block.kind === "h2" ? H2 : BODY;
    const lines = wrap(block.text, style, width);
    // A heading never ends a page alone.
    if (block.kind !== "p" && y - style.leading * (lines.length + 2) < BOTTOM) newPage();
    for (const text of lines) {
      if (y - style.leading < BOTTOM) newPage();
      y -= style.leading;
      pages.at(-1).push({ text, x: MARGIN_X, y, style });
    }
    y -= style.after;
  }
  return pages;
}

function contentStream(lines, header, footer) {
  const ops = [];
  const draw = (text, x, y, font, size) => ops.push(`BT /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(text)} Tj ET`);
  if (header) draw(header, MARGIN_X, HEADER_Y, "F1", 8);
  for (const { text, x, y, style } of lines) draw(text, x, y, style.font, style.size);
  if (footer) draw(footer, PAGE_WIDTH / 2 - textWidth(footer, 8, "F1") / 2, FOOTER_Y, "F1", 8);
  return ops.join("\n");
}

function writePdf(doc) {
  const pages = layout(doc);
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add(null);
  const pagesId = add(null);
  const regular = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const info = add(doc.title ? `<< /Title ${pdfString(doc.title)} /Producer (offline-tldr fixture writer) >>` : "<< /Producer (offline-tldr fixture writer) >>");
  const kids = [];
  pages.forEach((lines, index) => {
    const footer = doc.footer?.replaceAll("{page}", String(index + 1)).replaceAll("{pages}", String(pages.length));
    const stream = contentStream(lines, doc.header, footer);
    const content = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`),
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  let out = `%PDF-1.4\n${doc.comments.map((line) => `${line}\n`).join("")}`;
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

for (const directory of DIRECTORIES) {
  const dir = path.join(root, directory);
  let names;
  try {
    names = await readdir(dir);
  } catch {
    continue;
  }
  for (const name of names.filter((file) => file.endsWith(".txt")).sort()) {
    const source = await readFile(path.join(dir, name), "utf8");
    const output = path.join(dir, name.replace(/\.txt$/, ".pdf"));
    await writeFile(output, writePdf(parseSource(source)));
    console.log(`wrote ${path.relative(root, output)}`);
  }
}
