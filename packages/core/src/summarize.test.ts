import { describe, expect, it } from "vitest";
import { MAX_PARTS, planBudget } from "./chunk";
import type { SummarizationEngine, SummaryRequest } from "./index";
import { buildPrompt, languagePromptChars, readerInstructionsSection, timestampPromptChars } from "./prompt";
import { MAX_NOTE_WORDS, MIN_NOTE_WORDS, planSummary, runSummary, sentText, type SummaryPlan, type SummaryProgress } from "./summarize";

/** Paragraphs of about `length` characters, numbered so order is checkable. */
function article(paragraphs: number, length = 500): string {
  return Array.from({ length: paragraphs }, (_, i) => `Paragraph ${i + 1}. ${"word ".repeat(Math.floor(length / 5)).trim()}.`).join("\n\n");
}

class FakeEngine implements SummarizationEngine {
  readonly name = "fake";
  requests: SummaryRequest[] = [];
  constructor(private readonly reply: (request: SummaryRequest) => string[]) {}
  async *summarize(request: SummaryRequest, signal?: AbortSignal): AsyncIterable<string> {
    this.requests.push(request);
    for (const chunk of this.reply(request)) {
      if (signal?.aborted) {
        return;
      }
      yield chunk;
    }
  }
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of stream) {
    text += chunk;
  }
  return text;
}

const meta = { article: { title: "T", text: "unused", lang: "en" }, format: "bullets" as const, maxWords: 150 };

describe("planSummary", () => {
  it("plans one pass, unchanged, for an article that fits", () => {
    const text = article(10);
    const budget = planBudget({ contextTokens: 8192, maxWords: 150 });
    expect(planSummary({ text, contextTokens: 8192, maxWords: 150 })).toEqual({
      kind: "single",
      text,
      truncated: false,
      readChars: text.length,
      outputTokens: budget.outputTokens,
    });
  });

  it("says the model reads all of an article that fits in parts", () => {
    const text = article(80);
    const plan = planSummary({ text, contextTokens: 8192, maxWords: 150 });
    expect(plan.kind).toBe("parts");
    expect(plan.readChars).toBe(text.length);
  });

  it("says where a single truncated pass stops reading", () => {
    // A context too small for parts summarizes the opening in one pass.
    const text = article(40);
    const plan = planSummary({ text, contextTokens: 700, maxWords: 150 });
    if (plan.kind !== "single") throw new Error("expected one pass");
    expect(plan.truncated).toBe(true);
    expect(plan.readChars).toBe(plan.text.length);
    expect(plan.readChars).toBeLessThan(text.length);
    expect(text.slice(0, plan.readChars)).toBe(plan.text);
  });

  it("says where the last part kept stops reading when a page runs past MAX_PARTS", () => {
    const text = article(400);
    const plan = planSummary({ text, contextTokens: 8192, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    expect(plan.truncated).toBe(true);
    const last = plan.parts.at(-1) ?? "";
    expect(text.slice(0, plan.readChars).endsWith(last)).toBe(true);
    // What was not read begins with the first paragraph no part holds.
    const firstUnread = text.slice(plan.readChars).replace(/^\n\n/, "").split("\n\n")[0] ?? "";
    expect(plan.parts.some((part) => part.includes(firstUnread))).toBe(false);
    expect(text.slice(plan.readChars, plan.readChars + 2)).toBe("\n\n");
  });

  it("says where the parts stop in a page that is one paragraph cut at the bound", () => {
    const text = "x".repeat(200_000);
    const plan = planSummary({ text, contextTokens: 8192, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    expect(plan.truncated).toBe(true);
    expect(plan.readChars).toBe(plan.parts.reduce((sum, part) => sum + part.length, 0));
  });

  it("splits a longer article into parts that each fit a notes pass", () => {
    const text = article(80);
    const plan = planSummary({ text, contextTokens: 8192, maxWords: 150 });
    const notes = planBudget({ contextTokens: 8192, maxWords: MAX_NOTE_WORDS });
    expect(plan.kind).toBe("parts");
    if (plan.kind !== "parts") return;
    expect(plan.parts.length).toBeGreaterThan(1);
    expect(plan.parts.length).toBeLessThanOrEqual(MAX_PARTS);
    for (const part of plan.parts) {
      expect(part.length).toBeLessThanOrEqual(notes.inputChars);
    }
    expect(plan.partOutputTokens).toBe(notes.outputTokens);
    expect(plan.outputTokens).toBe(planBudget({ contextTokens: 8192, maxWords: 150 }).outputTokens);
    expect(plan.truncated).toBe(false);
    expect(sentText(plan)).toBe(text);
  });

  it("asks each part for notes that would fit the combining pass together", () => {
    const plan = planSummary({ text: article(80), contextTokens: 8192, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    const final = planBudget({ contextTokens: 8192, maxWords: 150 });
    expect(plan.combineChars).toBe(final.inputChars);
    expect(plan.noteWords * 7 * plan.parts.length).toBeLessThanOrEqual(final.inputChars);
    expect(plan.noteWords).toBeGreaterThanOrEqual(MIN_NOTE_WORDS);
    expect(plan.noteWords).toBeLessThanOrEqual(MAX_NOTE_WORDS);
  });

  it("keeps the first MAX_PARTS parts and marks the rest dropped", () => {
    const plan = planSummary({ text: article(400), contextTokens: 8192, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    expect(plan.parts).toHaveLength(MAX_PARTS);
    expect(plan.truncated).toBe(true);
    expect(plan.parts[0]?.startsWith("Paragraph 1.")).toBe(true);
  });

  it("fills the kept parts to the bound when a page runs past them", () => {
    const notes = planBudget({ contextTokens: 8192, maxWords: MAX_NOTE_WORDS });
    // Just over eight parts' worth: only the overflow is dropped, not a whole balanced part.
    const text = article(Math.ceil((notes.inputChars * MAX_PARTS + 2_000) / 505));
    const plan = planSummary({ text, contextTokens: 8192, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    expect(plan.truncated).toBe(true);
    expect(plan.parts).toHaveLength(MAX_PARTS);
    // Each part loses at most one paragraph (about 505 chars) to packing on paragraph boundaries.
    expect(sentText(plan).length).toBeGreaterThan(notes.inputChars * MAX_PARTS - MAX_PARTS * 510);
  });

  it("cuts an oversized paragraph past the parts' capacity instead of dropping it", () => {
    const text = `Transcript\n\n${"x".repeat(35_000)}`;
    const plan = planSummary({ text, contextTokens: 4096, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    expect(plan.parts).toHaveLength(MAX_PARTS);
    expect(plan.truncated).toBe(true);
    expect(sentText(plan).length).toBeGreaterThan(MAX_PARTS * 3_000);
    // The short label rides with the block it introduces, not in a part of its own.
    expect(plan.parts[0]?.startsWith("Transcript\n\nxxx")).toBe(true);
    expect(plan.parts.every((part) => part.length > 3_000)).toBe(true);
  });

  it("fills the parts when paragraph sizes need more than MAX_PARTS though the characters fit", () => {
    const sentence = `${"w".repeat(98)}.`;
    const bound = planBudget({ contextTokens: 8192, maxWords: MAX_NOTE_WORDS }).inputChars;
    const perPart = Math.floor((bound + 2) / (sentence.length + 2));
    // A few paragraphs past eight full parts: the characters still fit eight parts' bound, the paragraphs do not.
    const text = Array.from({ length: perPart * MAX_PARTS + 3 }, () => sentence).join("\n\n");
    expect(text.length).toBeLessThanOrEqual(bound * MAX_PARTS);
    const plan = planSummary({ text, contextTokens: 8192, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    expect(plan.truncated).toBe(true);
    expect(plan.parts.every((part) => part.split("\n\n").length === perPart)).toBe(true);
  });

  it("makes at least two parts when the word cap is above what notes use", () => {
    const final = planBudget({ contextTokens: 8192, maxWords: 600 });
    const text = article(Math.ceil((final.inputChars + 1_000) / 505));
    const plan = planSummary({ text, contextTokens: 8192, maxWords: 600 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    expect(plan.parts.length).toBeGreaterThanOrEqual(2);
    for (const part of plan.parts) {
      expect(part.length).toBeLessThanOrEqual(final.inputChars);
    }
  });

  it("uses the fixed defaults when the runtime reports no context", () => {
    const plan = planSummary({ text: "x".repeat(30_000), contextTokens: null, maxWords: 150 });
    expect(plan.kind).toBe("parts");
    expect(sentText(plan)).toHaveLength(30_000 + 2);
  });

  it("sends no page, rather than one cut from the end, when the instructions fill a tiny context", () => {
    const instructions = "x".repeat(1000);
    const plan = planSummary({ text: "A sentence of the article. ".repeat(400), contextTokens: 700, maxWords: 150, instructions });
    expect(plan.kind).toBe("single");
    expect(plan.kind === "single" ? plan.text : null).toBe("");
  });

  it("keeps room for a reader's instructions in the single and combining passes", () => {
    const instructions = "Explain it simply. ".repeat(50).trim();
    const reserved = readerInstructionsSection(instructions).length + 2;
    const final = planBudget({ contextTokens: 8192, maxWords: 150 });
    // An article that just fits on its own needs the instructions' room, so it goes in parts.
    const fits = "x".repeat(final.inputChars);
    expect(planSummary({ text: fits, contextTokens: 8192, maxWords: 150 }).kind).toBe("single");
    const custom = planSummary({ text: fits, contextTokens: 8192, maxWords: 150, instructions });
    if (custom.kind !== "parts") throw new Error("expected parts");
    expect(custom.combineChars).toBe(final.inputChars - reserved);
    const short = planSummary({ text: "Short body.", contextTokens: 8192, maxWords: 150, instructions });
    expect(short).toEqual(planSummary({ text: "Short body.", contextTokens: 8192, maxWords: 150 }));
  });

  it("keeps room for a chosen language's line in the single and combining passes", () => {
    const reserved = languagePromptChars("de");
    expect(reserved).toBeGreaterThan(0);
    const final = planBudget({ contextTokens: 8192, maxWords: 150 });
    const fits = "x".repeat(final.inputChars);
    const german = planSummary({ text: fits, contextTokens: 8192, maxWords: 150, language: "de" });
    if (german.kind !== "parts") throw new Error("expected parts");
    expect(german.combineChars).toBe(final.inputChars - reserved);
    // With a preset as well, both take their room.
    const both = planSummary({ text: fits, contextTokens: 8192, maxWords: 150, language: "de", instructions: "Simply." });
    if (both.kind !== "parts") throw new Error("expected parts");
    expect(both.combineChars).toBe(final.inputChars - reserved - readerInstructionsSection("Simply.").length - 2);
    // A selection's line names a passage, which is the same length; measured as sent all the same.
    expect(planSummary({ text: fits, contextTokens: 8192, maxWords: 150, language: "de", source: "selection" })).toEqual(german);
  });

  it("keeps room in a transcript's parts for the line asking its notes to keep their times", () => {
    const text = article(80);
    const page = planSummary({ text, contextTokens: 8192, maxWords: 150 });
    const transcript = planSummary({ text, contextTokens: 8192, maxWords: 150, timestamped: true });
    if (page.kind !== "parts" || transcript.kind !== "parts") throw new Error("expected parts");
    expect(transcript.partChars).toBe(page.partChars - timestampPromptChars());
    for (const part of transcript.parts) {
      expect(part.length).toBeLessThanOrEqual(transcript.partChars);
    }
    // A transcript that fits is one pass, exactly as a page's.
    expect(planSummary({ text: "Short.", contextTokens: 8192, maxWords: 150, timestamped: true })).toEqual(planSummary({ text: "Short.", contextTokens: 8192, maxWords: 150 }));
  });

  it("plans exactly as before without a language, or with an empty or unknown one", () => {
    for (const text of ["Short body.", article(80), "x".repeat(planBudget({ contextTokens: 8192, maxWords: 150 }).inputChars)]) {
      const before = planSummary({ text, contextTokens: 8192, maxWords: 150 });
      expect(planSummary({ text, contextTokens: 8192, maxWords: 150, language: "" })).toEqual(before);
      expect(planSummary({ text, contextTokens: 8192, maxWords: 150, language: "xx" })).toEqual(before);
    }
  });

  it("falls back to one truncated pass when the context cannot hold a useful part", () => {
    const plan = planSummary({ text: article(40), contextTokens: 900, maxWords: 150 });
    expect(plan.kind).toBe("single");
    expect(plan.truncated).toBe(true);
  });
});

describe("runSummary", () => {
  const plan = (text = article(80)): SummaryPlan => planSummary({ text, contextTokens: 8192, maxWords: 150 });

  it("sends an article that fits as one request, exactly as before parts existed", async () => {
    const engine = new FakeEngine(() => ["Sum", "mary"]);
    const single = planSummary({ text: "Short body.", contextTokens: 8192, maxWords: 150 });
    const progress: SummaryProgress[] = [];
    const text = await collect(runSummary(engine, { ...meta, plan: single, onProgress: (p) => progress.push(p) }));
    expect(text).toBe("Summary");
    expect(engine.requests).toEqual([
      { article: { ...meta.article, text: "Short body." }, format: "bullets", maxWords: 150, maxOutputTokens: single.outputTokens },
    ]);
    expect(progress).toEqual([]);
  });

  it("sends a custom summary's instructions with every pass, and none for a built-in format", async () => {
    const custom = { ...meta, format: "custom" as const, instructions: "Three bullets." };
    const single = new FakeEngine(() => ["ok"]);
    await collect(runSummary(single, { ...custom, plan: planSummary({ text: "Short body.", contextTokens: 8192, maxWords: 150, instructions: custom.instructions }) }));
    expect(single.requests).toEqual([expect.objectContaining({ format: "custom", instructions: "Three bullets." })]);

    const long = new FakeEngine((request) => (request.pass?.kind === "notes" ? ["- note"] : ["ok"]));
    await collect(runSummary(long, { ...custom, plan: plan() }));
    expect(long.requests.length).toBeGreaterThan(2);
    expect(long.requests.every((request) => request.format === "custom" && request.instructions === "Three bullets.")).toBe(true);

    const builtIn = new FakeEngine(() => ["ok"]);
    await collect(runSummary(builtIn, { ...meta, plan: plan() }));
    expect(builtIn.requests.every((request) => !("instructions" in request))).toBe(true);
  });

  it("marks every pass of a selection as one, and sends no source for a page", async () => {
    const single = new FakeEngine(() => ["ok"]);
    await collect(runSummary(single, { ...meta, source: "selection", plan: planSummary({ text: "Short body.", contextTokens: 8192, maxWords: 150 }) }));
    expect(single.requests).toEqual([expect.objectContaining({ source: "selection" })]);
    expect(single.requests[0]?.pass).toBeUndefined();

    const long = new FakeEngine((request) => (request.pass?.kind === "notes" ? ["- note"] : ["ok"]));
    await collect(runSummary(long, { ...meta, source: "selection", plan: plan() }));
    expect(long.requests.length).toBeGreaterThan(2);
    expect(long.requests.every((request) => request.source === "selection")).toBe(true);

    for (const source of [undefined, "page"] as const) {
      const page = new FakeEngine((request) => (request.pass?.kind === "notes" ? ["- note"] : ["ok"]));
      await collect(runSummary(page, { ...meta, ...(source === undefined ? {} : { source }), plan: plan() }));
      expect(page.requests.every((request) => !("source" in request))).toBe(true);
    }
  });

  it("sends a chosen language with every pass, which only the combining pass's prompt uses", async () => {
    const single = new FakeEngine(() => ["ok"]);
    await collect(runSummary(single, { ...meta, language: "fr", plan: planSummary({ text: "Short body.", contextTokens: 8192, maxWords: 150, language: "fr" }) }));
    expect(single.requests).toEqual([expect.objectContaining({ language: "fr" })]);
    expect(buildPrompt(single.requests[0] as SummaryRequest).user).toContain("Write the summary in French.");

    const long = new FakeEngine((request) => (request.pass?.kind === "notes" ? ["- note"] : ["ok"]));
    await collect(runSummary(long, { ...meta, language: "fr", plan: planSummary({ text: article(80), contextTokens: 8192, maxWords: 150, language: "fr" }) }));
    expect(long.requests.length).toBeGreaterThan(2);
    expect(long.requests.every((request) => request.language === "fr")).toBe(true);
    const prompts = long.requests.map((request) => ({ kind: request.pass?.kind, user: buildPrompt(request).user }));
    expect(prompts.filter((prompt) => prompt.user.includes("Write the summary in French.")).map((prompt) => prompt.kind)).toEqual(["combine"]);

    // No language (or an empty one) sends no language field at all, so every request is as recorded.
    for (const language of [undefined, ""] as const) {
      const page = new FakeEngine((request) => (request.pass?.kind === "notes" ? ["- note"] : ["ok"]));
      await collect(runSummary(page, { ...meta, ...(language === undefined ? {} : { language }), plan: plan() }));
      expect(page.requests.every((request) => !("language" in request))).toBe(true);
    }
  });

  it("takes notes on each part in order, then streams only the combining pass", async () => {
    const long = plan();
    if (long.kind !== "parts") throw new Error("expected parts");
    const engine = new FakeEngine((request) => (request.pass?.kind === "notes" ? [`- note ${request.pass.part}`] : ["Final", " summary"]));
    const progress: SummaryProgress[] = [];
    const text = await collect(runSummary(engine, { ...meta, plan: long, onProgress: (p) => progress.push(p) }));
    const n = long.parts.length;

    expect(text).toBe("Final summary");
    expect(progress).toEqual([...long.parts.map((_, i) => ({ kind: "part", part: i + 1, parts: n })), { kind: "combine", parts: n }]);
    expect(engine.requests.map((request) => request.pass)).toEqual([
      ...long.parts.map((_, i) => ({ kind: "notes", part: i + 1, parts: n, words: long.noteWords })),
      { kind: "combine", parts: n },
    ]);
    expect(engine.requests.slice(0, n).map((request) => request.article.text)).toEqual(long.parts);
    expect(engine.requests.slice(0, n).every((request) => request.maxOutputTokens === long.partOutputTokens)).toBe(true);
    const combine = engine.requests.at(-1)!;
    expect(combine.maxOutputTokens).toBe(long.outputTokens);
    expect(combine.article.title).toBe("T");
    expect(combine.article.lang).toBe("en");
    expect(combine.article.text).toBe(long.parts.map((_, i) => `Part ${i + 1} of ${n}:\n- note ${i + 1}`).join("\n\n"));
  });

  it("passes notes that fit the combining pass in whole, with no condensing", async () => {
    const long = plan();
    if (long.kind !== "parts") throw new Error("expected parts");
    // Over the per-part ask, but all of it together still fits the combining pass.
    const share = Math.floor(long.combineChars / long.parts.length);
    const notes = `- ${"n".repeat(Math.floor(share * 0.9))}\n\n- last fact`;
    const engine = new FakeEngine((request) => (request.pass?.kind === "notes" ? [notes] : ["ok"]));
    const progress: SummaryProgress[] = [];
    await collect(runSummary(engine, { ...meta, plan: long, onProgress: (p) => progress.push(p) }));
    expect(progress.some((p) => p.kind === "condense")).toBe(false);
    const combine = engine.requests.at(-1)!;
    expect(combine.pass?.kind).toBe("combine");
    // Blank lines inside a part's notes are dropped; every last line arrives.
    expect(combine.article.text.split("- last fact")).toHaveLength(long.parts.length + 1);
    expect(combine.article.text.length).toBeLessThanOrEqual(long.combineChars);
  });

  it("condenses notes that overflow the combining pass, in groups that keep every part", async () => {
    const long = plan();
    if (long.kind !== "parts") throw new Error("expected parts");
    const n = long.parts.length;
    // Every part's notes run to twice its share, with the part's last fact at the end.
    const share = Math.floor(long.combineChars / n);
    const engine = new FakeEngine((request) => {
      if (request.pass?.kind === "notes") {
        return [`${Array.from({ length: Math.ceil((share * 2) / 100) }, () => `- ${"n".repeat(97)}`).join("\n")}\n- last fact of part ${request.pass.part}`];
      }
      if (request.pass?.kind === "condense") {
        return [`- condensed ${request.pass.first} to ${request.pass.last}`];
      }
      return ["Final"];
    });
    const progress: SummaryProgress[] = [];
    const text = await collect(runSummary(engine, { ...meta, plan: long, onProgress: (p) => progress.push(p) }));
    expect(text).toBe("Final");

    const condense = engine.requests.filter((request) => request.pass?.kind === "condense");
    expect(condense.length).toBeGreaterThan(1);
    expect(condense.length).toBeLessThanOrEqual(n);
    // Each group fits one pass, and the groups cover every part, in order, with its last fact.
    const covered: number[] = [];
    for (const request of condense) {
      if (request.pass?.kind !== "condense") throw new Error("expected condense");
      expect(request.article.text.length).toBeLessThanOrEqual(long.partChars);
      expect(request.maxOutputTokens).toBe(long.partOutputTokens);
      for (let part = request.pass.first; part <= request.pass.last; part += 1) {
        covered.push(part);
        expect(request.article.text).toContain(`- last fact of part ${part}`);
      }
    }
    expect(covered).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(progress.filter((p) => p.kind === "condense")).toEqual(condense.map((_, i) => ({ kind: "condense", group: i + 1, groups: condense.length })));
    expect(progress.at(-1)).toEqual({ kind: "combine", parts: n });

    const combine = engine.requests.at(-1)!;
    expect(combine.article.text.length).toBeLessThanOrEqual(long.combineChars);
    expect(combine.article.text).toMatch(/^Parts? 1 (to \d+ )?of \d+:\n- condensed 1 to/);
  });

  it("keeps a group's own notes, trimmed, when its condensing pass writes nothing", async () => {
    const long = plan();
    if (long.kind !== "parts") throw new Error("expected parts");
    const share = Math.floor(long.combineChars / long.parts.length);
    const engine = new FakeEngine((request) => {
      if (request.pass?.kind === "notes") {
        return [`- first fact of part ${request.pass.part}\n${Array.from({ length: Math.ceil((share * 2) / 100) }, () => `- ${"n".repeat(97)}`).join("\n")}`];
      }
      return request.pass?.kind === "condense" ? [] : ["Final"];
    });
    expect(await collect(runSummary(engine, { ...meta, plan: long }))).toBe("Final");
    expect(engine.requests.some((request) => request.pass?.kind === "condense")).toBe(true);
    const combine = engine.requests.at(-1)!;
    expect(combine.pass?.kind).toBe("combine");
    expect(combine.article.text.length).toBeLessThanOrEqual(long.combineChars);
    for (let part = 1; part <= long.parts.length; part += 1) {
      expect(combine.article.text).toContain(`- first fact of part ${part}`);
    }
    // The fallback drops each block's own label: a group carries one label, after a blank line.
    expect(combine.article.text).not.toMatch(/[^\n]\nParts? \d+ (to \d+ )?of \d+:\n/);
  });

  it("trims a condensed group that still overflows its share, so the combining pass fits", async () => {
    const long = plan();
    if (long.kind !== "parts") throw new Error("expected parts");
    const line = `- ${"n".repeat(98)}`;
    const engine = new FakeEngine((request) =>
      request.pass?.kind === "combine" ? ["ok"] : [Array.from({ length: 400 }, () => line).join("\n")],
    );
    await collect(runSummary(engine, { ...meta, plan: long }));
    const combine = engine.requests.at(-1)!;
    expect(combine.pass?.kind).toBe("combine");
    expect(combine.article.text.length).toBeLessThanOrEqual(long.combineChars);
    for (const section of combine.article.text.split("\n\n")) {
      expect(section.split("\n").slice(1).every((entry) => entry === line)).toBe(true);
    }
  });

  it("leaves out parts whose notes came back empty", async () => {
    const long = plan();
    if (long.kind !== "parts") throw new Error("expected parts");
    const engine = new FakeEngine((request) => (request.pass?.kind === "notes" ? (request.pass.part === 1 ? ["  "] : ["- note"]) : ["ok"]));
    await collect(runSummary(engine, { ...meta, plan: long }));
    expect(engine.requests.at(-1)?.article.text.startsWith(`Part 2 of ${long.parts.length}:`)).toBe(true);
  });

  it("yields nothing when every part's notes came back empty", async () => {
    const engine = new FakeEngine((request) => (request.pass?.kind === "notes" ? [] : ["invented"]));
    const text = await collect(runSummary(engine, { ...meta, plan: plan() }));
    expect(text).toBe("");
    expect(engine.requests.every((request) => request.pass?.kind === "notes")).toBe(true);
  });

  it("stops between passes once aborted", async () => {
    const abort = new AbortController();
    const engine = new FakeEngine((request) => {
      if (request.pass?.kind === "notes" && request.pass.part === 2) {
        abort.abort();
      }
      return ["- note"];
    });
    const text = await collect(runSummary(engine, { ...meta, plan: plan() }, abort.signal));
    expect(text).toBe("");
    expect(engine.requests).toHaveLength(2);
  });
});
