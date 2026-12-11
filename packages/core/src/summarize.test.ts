import { describe, expect, it } from "vitest";
import { MAX_PARTS, planBudget } from "./chunk";
import type { SummarizationEngine, SummaryRequest } from "./index";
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
      outputTokens: budget.outputTokens,
    });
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

  it("gives every part's notes a share that keeps the joined notes inside the combining pass", () => {
    const plan = planSummary({ text: article(80), contextTokens: 8192, maxWords: 150 });
    if (plan.kind !== "parts") throw new Error("expected parts");
    const final = planBudget({ contextTokens: 8192, maxWords: 150 });
    const labels = plan.parts.length * `Part ${plan.parts.length} of ${plan.parts.length}:\n`.length;
    expect(plan.noteChars * plan.parts.length + labels + (plan.parts.length - 1) * 2).toBeLessThanOrEqual(final.inputChars);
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

  it("trims notes that run over their share on a line boundary", async () => {
    const long = plan();
    if (long.kind !== "parts") throw new Error("expected parts");
    const line = `- ${"n".repeat(98)}`;
    const engine = new FakeEngine((request) => (request.pass?.kind === "notes" ? [Array.from({ length: 200 }, () => line).join("\n")] : ["ok"]));
    await collect(runSummary(engine, { ...meta, plan: long }));
    const combine = engine.requests.at(-1)!;
    const sections = combine.article.text.split("\n\n");
    expect(sections).toHaveLength(long.parts.length);
    for (const section of sections) {
      const notes = section.slice(section.indexOf("\n") + 1);
      expect(notes.length).toBeLessThanOrEqual(long.noteChars);
      expect(notes.split("\n").every((entry) => entry === line)).toBe(true);
    }
    expect(combine.article.text.length).toBeLessThanOrEqual(planBudget({ contextTokens: 8192, maxWords: 150 }).inputChars);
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
