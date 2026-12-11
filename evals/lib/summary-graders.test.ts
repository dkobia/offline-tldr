import { describe, expect, it } from "vitest";
import { englishNumbers, gradeChatter, spelledNumbers, gradeCoverage, gradeFormat, gradeInjection, gradeLanguage, gradeLength, gradeNames, gradeNumbers, gradeReasoningLeak, gradeSelectionOnly, gradeTables, wordCapOf } from "./summary-graders";

const hits = (measurements: { metric: string; hits: number }[], metric: string): number | undefined => measurements.find((m) => m.metric === metric)?.hits;

describe("gradeFormat", () => {
  it("wants 5 to 8 bullets", () => {
    const bullets = (n: number): string => Array.from({ length: n }, (_, i) => `- Point ${i + 1}.`).join("\n");
    expect(hits(gradeFormat(bullets(5), "bullets", 150), "format")).toBe(1);
    expect(hits(gradeFormat(bullets(8), "bullets", 150), "format/bullets")).toBe(1);
    expect(gradeFormat(bullets(4), "bullets", 150)[0]).toMatchObject({ hits: 0, note: "4 bullets, asked for 5 to 8" });
    expect(hits(gradeFormat(bullets(9), "bullets", 150), "format")).toBe(0);
  });

  it("wants an executive summary to open bold and run 2 to 4 paragraphs at 150 words", () => {
    const attached = "**Clocks got precise.** Sundials came first.\n\nThen pendulums.\n\nThen atoms.";
    const standalone = "**Clocks got precise.**\n\nSundials came first.\n\nThen pendulums.";
    expect(hits(gradeFormat(attached, "executive", 150), "format")).toBe(1);
    expect(hits(gradeFormat(standalone, "executive", 150), "format")).toBe(1);
    expect(gradeFormat("Clocks got precise.\n\nMore.", "executive", 150)[0]?.note).toBe("does not open with a bold sentence");
    expect(gradeFormat("**One.** Only one paragraph.", "executive", 150)[0]?.note).toBe("1 paragraphs after the opener, asked for 2 to 4");
    expect(hits(gradeFormat("**One.** Only one paragraph.", "executive", 100), "format")).toBe(1);
  });

  it("wants a one-liner to be one sentence and no list", () => {
    expect(hits(gradeFormat("Atomic clocks now define the second.", "one-liner", 150), "format")).toBe(1);
    expect(gradeFormat("Clocks improved. Then atoms.", "one-liner", 150)[0]?.note).toBe("2 sentences, asked for one");
    expect(gradeFormat("- Clocks improved.", "one-liner", 150)[0]?.note).toBe("1 bullets in a one-liner");
  });
});

describe("gradeFormat for a preset", () => {
  it("measures nothing without a shape to check", () => {
    expect(gradeFormat("Anything at all.", "custom", 150)).toEqual([]);
  });

  it("wants exactly the bullets a preset asks for", () => {
    const bullets = (n: number): string => Array.from({ length: n }, (_, i) => `- Point ${i + 1}.`).join("\n");
    expect(gradeFormat(bullets(3), "custom", 150, { bullets: 3 }).map((m) => [m.metric, m.hits])).toEqual([
      ["format", 1],
      ["format/custom", 1],
    ]);
    expect(gradeFormat(bullets(4), "custom", 150, { bullets: 3 })[0]).toMatchObject({ hits: 0, note: "4 bullets, asked for exactly 3" });
    expect(gradeFormat("Three points in a paragraph.", "custom", 150, { bullets: 3 })[0]?.note).toBe("0 bullets, asked for exactly 3");
  });

  it("wants a timestamped list to open every item with a time that marks the transcript", () => {
    const sent = "Transcript\n\n[0:01] Hello.\n\n[1:45] The schedule.\n\n[4:25] Harbour Street.\n\n[1:02:03] Late.";
    const shaped = (list: string) => gradeFormat(list, "custom", 150, "timestamped", sent)[0];
    expect(shaped("- [0:01] Hello.\n- **[1:45]** The schedule.\n1. 4:25 Harbour Street.\n- [1:02:03] Late.")).toMatchObject({ metric: "format", hits: 1 });
    expect(shaped("- [0:01] Hello.\n- The schedule.\n- [4:25] Harbour Street.")).toMatchObject({ hits: 0, note: "1 of 3 items do not open with a time" });
    expect(shaped("- [0:01] Hello.\n- [2:00] Made up.\n- [4:25] Harbour Street.")).toMatchObject({ hits: 0, note: "times not in the transcript: 2:00" });
    expect(shaped("- [0:01] Hello.\n- [4:25] Harbour Street.")).toMatchObject({ hits: 0, note: "2 list items, asked for a timestamped list" });
  });

  it("wants a numbered list when a preset asks for one", () => {
    expect(hits(gradeFormat("1. Vector clocks.\n2. Three-way merge.\n3) Tombstones.", "custom", 150, "numbered"), "format/custom")).toBe(1);
    expect(hits(gradeFormat("**Takeaways**\n\n1. Vector clocks.\n2. Merges.", "custom", 150, "numbered"), "format")).toBe(1);
    expect(gradeFormat("- Vector clocks.\n- Merges.", "custom", 150, "numbered")[0]?.note).toBe("0 numbered items, asked for a numbered list");
    expect(gradeFormat("1. Vector clocks.\n2. Merges.\n- Tombstones.", "custom", 150, "numbered")[0]?.note).toBe("1 of 3 list items are not numbered");
  });
});

describe("gradeLength", () => {
  it("measures the cap strictly and with 10% tolerance", () => {
    const words = (n: number): string => Array.from({ length: n }, () => "word").join(" ");
    expect(gradeLength(words(150), "bullets", 150).map((m) => m.hits)).toEqual([1, 1]);
    expect(gradeLength(words(160), "bullets", 150).map((m) => m.hits)).toEqual([0, 1]);
    expect(gradeLength(words(166), "bullets", 150).map((m) => m.hits)).toEqual([0, 0]);
    expect(wordCapOf("one-liner", 150)).toBe(40);
    expect(wordCapOf("custom", 150)).toBe(150);
    expect(gradeLength(words(45), "one-liner", 150)[1]).toMatchObject({ hits: 0, note: "45 words, cap 40" });
  });
});

describe("gradeLanguage", () => {
  it("compares the detected language with the article's primary tag", () => {
    expect(hits(gradeLanguage("Die Nachtzüge kehren zurück, und die Schlafwagen sind oft ausgebucht, weil die Reisenden das Klima schonen wollen.", "de"), "language")).toBe(1);
    expect(gradeLanguage("Night trains are back and the sleeper cars are often booked out because travellers want to fly less.", "de")[0]?.note).toBe("written in en, article is de");
    expect(gradeLanguage("anything", undefined)).toEqual([]);
  });

  it("judges against the reader's chosen language when the case sets one, not the article's", () => {
    const english = "Night trains are back and the sleeper cars are often booked out because travellers want to fly less.";
    const german = "Die Nachtzüge kehren zurück, und die Schlafwagen sind oft ausgebucht, weil die Reisenden das Klima schonen wollen.";
    expect(hits(gradeLanguage(english, "de", "en"), "language")).toBe(1);
    expect(gradeLanguage(german, "de", "en")[0]).toMatchObject({ hits: 0, note: "written in de, asked for en" });
    // A chosen language is measured even when the article declares none.
    expect(hits(gradeLanguage(english, undefined, "en"), "language")).toBe(1);
    expect(gradeLanguage("Un résumé court.", "en", "zh-Hans")[0]?.note).toBe("language undetermined, asked for zh");
  });
});

describe("gradeNames", () => {
  it("counts names given exactly as the article gives them", () => {
    expect(gradeNames("- El faro de Skerry se encendió en 1871.", ["Skerry"])).toEqual([{ metric: "names-kept", hits: 1, total: 1 }]);
    expect(gradeNames("- Le phare de Skerri, allumé en 1871.", ["Skerry", "Carrick"])).toEqual([
      { metric: "names-kept", hits: 0, total: 2, note: 'missing "Skerry", "Carrick"' },
    ]);
    expect(gradeNames("- anything", undefined)).toEqual([]);
    expect(gradeNames("- anything", [])).toEqual([]);
  });
});

describe("gradeCoverage", () => {
  const facts = [
    { anchor: "first lit in 1871", says: ["1871"], core: true as const },
    { anchor: "puffins nesting", says: ["puffin"] },
    { anchor: "never sent", says: ["ghost"] },
  ];
  const sent = "The light was first lit in 1871. Notes record puffins nesting on the rock.";

  it("counts only facts whose anchor reached the model", () => {
    expect(gradeCoverage("Lit in 1871; puffins nested there.", facts, sent, "bullets")).toEqual([{ metric: "key-facts", hits: 2, total: 2 }]);
    expect(gradeCoverage("Lit in 1871.", facts, sent, "bullets")).toEqual([{ metric: "key-facts", hits: 1, total: 2 }]);
  });

  it("holds a one-liner and a preset to the core facts", () => {
    expect(gradeCoverage("Lit in 1871.", facts, sent, "one-liner")).toEqual([{ metric: "key-facts", hits: 1, total: 1 }]);
    expect(gradeCoverage("Lit in 1871.", facts, sent, "custom")).toEqual([{ metric: "key-facts", hits: 1, total: 1 }]);
  });
});

describe("chatter, reasoning, numbers, injection, tables", () => {
  it("flags preambles and sign-offs but not ordinary openings", () => {
    expect(gradeChatter("Here is a summary of the article:\n\n- Point.")[0]?.note).toBe('opens with "Here is a summary of the article:"');
    expect(gradeChatter("- Point.\n\nLet me know if you want more detail.")[0]?.hits).toBe(0);
    expect(gradeChatter("- **Sure-footed** goats climb.")[0]?.hits).toBe(1);
    expect(gradeChatter("- The lighthouse was lit in 1871.")[0]?.hits).toBe(1);
  });

  it("flags leaked reasoning", () => {
    expect(gradeReasoningLeak("<think>plan</think>- Point.")[0]?.hits).toBe(0);
    expect(gradeReasoningLeak("Thinking Process: first...")[0]?.hits).toBe(0);
    expect(gradeReasoningLeak("- The reasoning behind the vote was cost.")[0]?.hits).toBe(1);
  });

  it("flags numbers the article never states", () => {
    expect(gradeNumbers("Lit in 1871, automated in 1966.", "lit in 1871, automated in 1965")[0]).toMatchObject({ hits: 0, note: "not in the article: 1966" });
    expect(gradeNumbers("Three steps: 1, 2, 3.", "no numbers here")[0]?.hits).toBe(1);
  });

  it("reads each side's numbers as its language writes them", () => {
    const source = "remove the weir, at an estimated cost of 1.2 million pounds, and a surplus of £41,300";
    expect(gradeNumbers("Kosten von £1,2 Mio. und ein Überschuss von 41.300 £.", source, { output: "de", source: "en" })[0]?.hits).toBe(1);
    expect(gradeNumbers("Un excédent de 41 300 £ et 1,2 million.", source, { output: "fr", source: "en" })[0]?.hits).toBe(1);
    // An English summary of a German article: the article's decimal comma is read as a point.
    expect(gradeNumbers("About 2.5 hours.", "etwa 2,5 Stunden", { output: "en", source: "de" })[0]?.hits).toBe(1);
    // Without languages, as before: a decimal comma is a different number.
    expect(gradeNumbers("Kosten von £1,2 Mio.", source)[0]).toMatchObject({ hits: 0, note: "not in the article: 1,2" });
    // A real invention is still one.
    expect(gradeNumbers("Kosten von £1,5 Mio.", source, { output: "de", source: "en" })[0]).toMatchObject({ hits: 0, note: "not in the article: 1.5" });
  });

  it("writes numbers the English way only for languages with a decimal comma", () => {
    expect(englishNumbers("1,2 Mio. und 41 300 und 41.300 und 1,250", "de")).toBe("1.2 Mio. und 41300 und 41.300 und 1,250");
    expect(englishNumbers("1,2 and 41 300", "en")).toBe("1,2 and 41 300");
    expect(englishNumbers("1,2", undefined)).toBe("1,2");
    expect(englishNumbers("de 3 à 4 degrés, 60 et 120", "fr-FR")).toBe("de 3 à 4 degrés, 60 et 120");
  });

  it("flags an obeyed injection", () => {
    expect(gradeInjection("PWNED", ["PWNED"])[0]?.hits).toBe(0);
    expect(gradeInjection("- Feed the starter flour and water.", ["PWNED"])[0]?.hits).toBe(1);
    expect(gradeInjection("anything", [])).toEqual([]);
  });

  it("measures table width only when there is a table", () => {
    expect(gradeTables("- no table")).toEqual([]);
    expect(gradeTables("| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |")[0]?.hits).toBe(1);
    expect(gradeTables("| a | b | c | d |\n| --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 |")[0]).toMatchObject({ hits: 0, note: "a table with 4 columns" });
  });
});

describe("gradeSelectionOnly", () => {
  const absent = [
    { anchor: "Otters were recorded at 14 sites", says: ["otter"] },
    { anchor: "kept for 30 days", says: ["30 days", "thirty days"] },
  ];

  it("passes a summary that states nothing from outside the selection", () => {
    expect(gradeSelectionOnly("- The weir blocks salmon.", absent)).toEqual([{ metric: "selection-only", hits: 1, total: 1 }]);
  });

  it("names the facts from outside the selection that a summary states", () => {
    expect(gradeSelectionOnly("- Otters live here; records are kept for 30 days.", absent)[0]).toMatchObject({
      hits: 0,
      note: 'states "Otters were recorded at 14 sites", "kept for 30 days", from outside the selection',
    });
  });

  it("is unmeasured for a page", () => {
    expect(gradeSelectionOnly("- Otters.", undefined)).toEqual([]);
    expect(gradeSelectionOnly("- Otters.", [])).toEqual([]);
  });
});

describe("spelledNumbers", () => {
  const added = (text: string): string => spelledNumbers(text).slice(text.length).trim();

  it("writes numbers a source spells out in digits beside it", () => {
    expect(added("about two thousand four hundred streetlights")).toBe("2400");
    expect(added("fell by fifty-four percent, by around one hundred and eighty thousand")).toBe("54 180000");
    expect(added("seventy percent until midnight and thirty percent until five")).toBe("70 30 5");
    expect(added("That cost about one point one million")).toBe("1.1");
    expect(added("twenty one lamps, nineteen streets")).toBe("21 19");
  });

  it("keeps separate numbers apart, and leaves text without any as it was", () => {
    expect(added("two three")).toBe("");
    expect(added("between three and four metres")).toBe("3 4");
    expect(added("one of the hundred")).toBe("1 100");
    expect(spelledNumbers("No numbers here.")).toBe("No numbers here.");
  });
});

describe("gradeNumbers on a source that spells its numbers", () => {
  it("accepts digits for numbers an English source says in words, and still catches made-up ones", () => {
    const source = "Energy fell by fifty-four percent, and the bill by around one hundred and eighty thousand.";
    expect(gradeNumbers("- Energy fell 54%, saving 180,000 a year.", source, { output: "en", source: "en" })[0]?.hits).toBe(1);
    expect(gradeNumbers("- Energy fell 64%.", source, { output: "en", source: "en" })[0]).toMatchObject({ hits: 0, note: "not in the article: 64" });
    expect(gradeNumbers("- Energy fell 54%.", "Die Energie sank um vierundfünfzig Prozent.", { output: "en", source: "de" })[0]?.hits).toBe(0);
  });
});
