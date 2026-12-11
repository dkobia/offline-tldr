import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { isPdfViewer, joinLines, pdfArticle, pdfFileName, pdfPageLines, pdfPagesNote, type PdfContent, type PdfLine, type PdfTextItem } from "./pdf";

/** An item the way pdf.js reports one: a run of text at (x, y), its width, its font size. */
function item(str: string, x: number, y: number, size = 10, width = str.length * size * 0.5): PdfTextItem {
  return { str, x, y, width, height: size };
}

/** Lines laid out top-down as a page would draw them: 14 units apart, body text 10 high, ending near x = 500 unless short. */
function page(...rows: (string | { text: string; size?: number; gap?: number; end?: number })[]): PdfLine[] {
  let y = 800;
  return rows.map((row) => {
    const { text, size = 10, gap = 14, end = 500 } = typeof row === "string" ? { text: row } : row;
    y -= gap;
    return { text, x: 72, end, y, size };
  });
}

describe("pdfPageLines", () => {
  it("joins runs on one baseline into a line, with a space only where there is a gap", () => {
    const lines = pdfPageLines([
      item("Water", 72, 700, 10, 30),
      item("butts", 105, 700, 10, 25),
      item("Uncov", 72, 686, 10, 30),
      item("ered", 102, 686, 10, 20),
      item(" containers", 122, 686, 10, 55),
    ]);
    expect(lines.map((line) => line.text)).toEqual(["Water butts", "Uncovered containers"]);
    expect(lines[1]).toMatchObject({ x: 72, end: 177, y: 686, size: 10 });
  });

  it("keeps a superscript on its line, and starts a new line when the text moves back left or down", () => {
    const lines = pdfPageLines([item("E = mc", 72, 700, 10, 30), item("2", 102, 703, 6, 3), item(" holds.", 105, 700, 10, 30), item("Next line", 72, 686)]);
    expect(lines.map((line) => line.text)).toEqual(["E = mc2 holds.", "Next line"]);
  });

  it("keeps the PDF's drawing order, so a second column follows the first instead of interleaving with it", () => {
    const lines = pdfPageLines([item("Left one", 72, 700), item("Left two", 72, 686), item("Right one", 320, 700), item("Right two", 320, 686)]);
    expect(lines.map((line) => line.text)).toEqual(["Left one", "Left two", "Right one", "Right two"]);
  });

  it("drops empty and whitespace-only runs", () => {
    expect(pdfPageLines([item("", 72, 700), item("   ", 72, 690), item("Text", 72, 680)]).map((line) => line.text)).toEqual(["Text"]);
  });
});

describe("joinLines", () => {
  it("puts a word broken at the line end back together, and spaces anything else", () => {
    expect(joinLines("Uncovered contain-", "ers will be emptied")).toBe("Uncovered containers will be emptied");
    expect(joinLines("a soft­", "hyphen")).toBe("a softhyphen");
    expect(joinLines("north-", "East")).toBe("north- East");
    expect(joinLines("pages 10-", "12")).toBe("pages 10- 12");
    expect(joinLines("one line", "and the next")).toBe("one line and the next");
  });
});

describe("pdfArticle", () => {
  const header = { text: "Millbrook Allotment Association · Members' notice", size: 8 };

  function content(pages: PdfLine[][], extra: Partial<PdfContent> = {}): PdfContent {
    return { pages, numPages: pages.length, ...extra };
  }

  it("drops running headers, footers, and page numbers, joins lines into paragraphs, and undoes line-end hyphens", () => {
    const article = pdfArticle(
      content(
        [
          page(header, { text: "Water and Plot Rules", size: 20, gap: 30 }, { text: "Hoses may be used before nine in the morning or after seven in", gap: 30 }, { text: "the evening. Watering cans may be used at any time.", end: 300 }, { text: "Each plot may keep three water butts with lids. Uncovered contain-", gap: 21 }, "ers will be emptied by the committee.", { text: "Page 1 of 3", size: 8, gap: 200 }),
          page(header, "Plots will be walked in May, July, and September, and a plot left", "uncultivated will get a written reminder.", { text: "Page 2 of 3", size: 8, gap: 300 }),
          page(header, { text: "Sheds must stand half a metre from a boundary.", end: 320 }, { text: "- 3 -", size: 8, gap: 300 }),
        ],
        { title: "Millbrook Allotments: Water and Plot Rules 2026" },
      ),
      "https://example.org/files/notice.pdf",
    );
    expect(article).toEqual({
      title: "Millbrook Allotments: Water and Plot Rules 2026",
      text: [
        "Water and Plot Rules",
        "Hoses may be used before nine in the morning or after seven in the evening. Watering cans may be used at any time.",
        "Each plot may keep three water butts with lids. Uncovered containers will be emptied by the committee.",
        "Plots will be walked in May, July, and September, and a plot left uncultivated will get a written reminder.",
        "Sheds must stand half a metre from a boundary.",
      ].join("\n\n"),
    });
  });

  it("joins a paragraph that runs on to the next page", () => {
    const article = pdfArticle(content([page("The committee agreed that the water", "supply on the far side of the site"), page("will be improved before summer.")]), "https://example.org/a.pdf");
    expect(article?.text).toBe("The committee agreed that the water supply on the far side of the site will be improved before summer.");
  });

  it("keeps a margin line that does not repeat, and a running line on a one-page PDF", () => {
    const article = pdfArticle(
      content([page({ text: "Introduction to the site", size: 10 }, "Body text on page one that is long enough to read."), page({ text: "A different opening line", size: 10 }, "Body text on page two that is long enough to read.")]),
      "https://example.org/a.pdf",
    );
    expect(article?.text).toContain("Introduction to the site");
    expect(article?.text).toContain("A different opening line");
    const single = pdfArticle(content([page(header, "The only page of a short notice, long enough to read.")]), "https://example.org/a.pdf");
    expect(single?.text).toContain("Members' notice");
  });

  it("takes the title from the metadata, else the first prominent line, else the file's name", () => {
    const body = page({ text: "Water and Plot Rules", size: 20 }, "Body text that is long enough to be read as an article.");
    expect(pdfArticle(content([body], { title: "  The Notice  " }), "https://example.org/x.pdf")?.title).toBe("The Notice");
    for (const placeholder of ["notice.docx", "Microsoft Word - notice", "untitled", "ab"]) {
      expect(pdfArticle(content([body], { title: placeholder }), "https://example.org/x.pdf")?.title, placeholder).toBe("Water and Plot Rules");
    }
    const plain = page("Body text that is long enough to be read as an article.", "And a second line.");
    expect(pdfArticle(content([plain]), "https://example.org/files/water_rules%202026.pdf")?.title).toBe("water rules 2026");
  });

  it("is null for a PDF with no text to read (scanned pages)", () => {
    expect(pdfArticle(content([[], []]), "https://example.org/scan.pdf")).toBeNull();
    expect(pdfArticle(content([page("3"), page("4")]), "https://example.org/scan.pdf")).toBeNull();
  });
});

describe("pdfFileName", () => {
  it("is the file's name without .pdf, or PDF when there is none", () => {
    expect(pdfFileName("https://example.org/files/Annual%20Report.PDF")).toBe("Annual Report");
    expect(pdfFileName("file:///Users/someone/Documents/notes_2026.pdf")).toBe("notes 2026");
    expect(pdfFileName("https://example.org/")).toBe("PDF");
    expect(pdfFileName("nonsense")).toBe("PDF");
  });
});

describe("pdfPagesNote", () => {
  it("says how much of a long PDF was read, and nothing when all of it was", () => {
    expect(pdfPagesNote({ pages: [[], []], numPages: 412 })).toBe("This PDF has 412 pages; only the first 2 were read.");
    expect(pdfPagesNote({ pages: [[], []], numPages: 2 })).toBeNull();
  });
});

describe("isPdfViewer", () => {
  function doc(html: string): Document {
    return parseHTML(html).document as unknown as Document;
  }

  it("recognizes the browser's viewer page: one <embed> of a PDF and nothing else", () => {
    expect(isPdfViewer(doc('<html><body><embed type="application/pdf" src="about:blank"></body></html>'))).toBe(true);
    expect(isPdfViewer(doc('<html><body><embed type="application/pdf"></body></html>'))).toBe(true);
  });

  it("is false for a web page that embeds a PDF among other content, or embeds another file", () => {
    expect(isPdfViewer(doc('<html><body><p>Read our report:</p><embed type="application/pdf" src="/report.pdf"></body></html>'))).toBe(false);
    expect(isPdfViewer(doc('<html><body><embed type="application/pdf" src="https://example.org/other.pdf"></body></html>'))).toBe(false);
    expect(isPdfViewer(doc('<html><body><embed type="image/svg+xml" src="about:blank"></body></html>'))).toBe(false);
    expect(isPdfViewer(doc("<html><body><article>Text</article></body></html>"))).toBe(false);
  });
});
