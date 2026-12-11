import { describe, expect, it } from "vitest";
import { SELECTION_NOTE, localDay, summaryDocument, summaryFileName, summaryMarkdown, yamlString } from "./summary-export";

const SOURCE = { title: "River survey", url: "https://example.com/river", markdown: "- The weir blocks salmon.\n- Removing it costs 1.2 million.\n", selection: false };
const DAY = new Date(2026, 11, 11, 23, 30);

describe("summaryMarkdown", () => {
  it("puts the title as a heading and the address above the summary", () => {
    expect(summaryMarkdown(SOURCE)).toBe("# River survey\n\nhttps://example.com/river\n\n- The weir blocks salmon.\n- Removing it costs 1.2 million.\n");
  });

  it("says a selection summary is of a selection, under the address", () => {
    expect(summaryMarkdown({ ...SOURCE, selection: true })).toBe(`# River survey\n\nhttps://example.com/river\n\n${SELECTION_NOTE}\n\n- The weir blocks salmon.\n- Removing it costs 1.2 million.\n`);
  });

  it("keeps the heading one line, and gives a page without a title one", () => {
    expect(summaryMarkdown({ ...SOURCE, title: "Two\nlines\t here " }).split("\n")[0]).toBe("# Two lines here");
    expect(summaryMarkdown({ ...SOURCE, title: "  " }).split("\n")[0]).toBe("# Summary");
  });
});

describe("summaryDocument", () => {
  it("adds frontmatter with the title, address, day, format, and model", () => {
    expect(summaryDocument(SOURCE, { format: "Bullet points", model: "google/gemma-4-e4b", date: DAY })).toBe(
      [
        "---",
        'title: "River survey"',
        'url: "https://example.com/river"',
        "date: 2026-12-11",
        'format: "Bullet points"',
        'model: "google/gemma-4-e4b"',
        "---",
        "",
        summaryMarkdown(SOURCE),
      ].join("\n"),
    );
  });

  it("leaves out what an older entry does not know", () => {
    expect(summaryDocument(SOURCE, { date: DAY }).split("---")[1]).toBe('\ntitle: "River survey"\nurl: "https://example.com/river"\ndate: 2026-12-11\n');
  });

  it("keeps a hostile title one quoted value, so it cannot add or end frontmatter", () => {
    const title = 'Breaking: "quotes" \\ back\nslash\n---\nmodel: injected';
    const document = summaryDocument({ ...SOURCE, title }, { format: 'Preset "x"\nformat: y', date: DAY });
    const frontmatter = document.split("\n---\n")[0]?.split("\n") ?? [];
    expect(frontmatter.map((line) => line.split(":")[0])).toEqual(["---", "title", "url", "date", "format"]);
    expect(frontmatter[1]).toBe('title: "Breaking: \\"quotes\\" \\\\ back slash --- model: injected"');
    expect(frontmatter[4]).toBe('format: "Preset \\"x\\"\\nformat: y"');
  });
});

describe("yamlString", () => {
  it("escapes the quote, the backslash, and line breaks", () => {
    expect(yamlString('a "b" \\c\nd\re\tf')).toBe('"a \\"b\\" \\\\c\\nd\\re\\tf"');
  });

  it("escapes controls, NEL, the line and paragraph separators, a BOM, and noncharacters by their code", () => {
    expect(yamlString("a\u0000b\u0007c\u001bd\u007fe\u0085f\u2028g\u2029h\ufeffi\uffff")).toBe('"a\\u0000b\\u0007c\\u001bd\\u007fe\\u0085f\\u2028g\\u2029h\\ufeffi\\uffff"');
  });

  it("keeps printable text of any script as it is, and turns a lone surrogate into U+FFFD", () => {
    expect(yamlString("Größe: 東京 😀 #1 - 'ok'")).toBe("\"Größe: 東京 😀 #1 - 'ok'\"");
    expect(yamlString("bad\ud800end")).toBe('"bad\ufffdend"');
  });
});

describe("summaryFileName", () => {
  it("names the file from the title in lowercase words joined by hyphens", () => {
    expect(summaryFileName("River survey: What the weir costs (2026)")).toBe("river-survey-what-the-weir-costs-2026.md");
  });

  it("drops accents from Latin letters and keeps letters of other scripts", () => {
    expect(summaryFileName("Café Müller, São Paulo")).toBe("cafe-muller-sao-paulo.md");
    expect(summaryFileName("東京の天気 ガイド")).toBe("東京の天気-ガイド.md");
  });

  it("falls back to summary when the title leaves nothing, and never takes a name Windows keeps", () => {
    expect(summaryFileName("")).toBe("summary.md");
    expect(summaryFileName("*** / ***")).toBe("summary.md");
    expect(summaryFileName("CON")).toBe("con-summary.md");
  });

  it("cuts a long title at a hyphen within the limit, never inside path or drive characters", () => {
    const name = summaryFileName(`${"word ".repeat(40)}end`);
    expect(name.length).toBeLessThanOrEqual(83);
    expect(name).toMatch(/^word(-word)+\.md$/);
    expect(summaryFileName("../../etc/passwd")).toBe("etc-passwd.md");
    expect(summaryFileName("C:\\Users\\a.md")).toBe("c-users-a-md.md");
  });
});

describe("localDay", () => {
  it("gives the reader's own calendar day", () => {
    expect(localDay(DAY)).toBe("2026-12-11");
    expect(localDay(new Date(2027, 0, 5))).toBe("2027-01-05");
  });
});
