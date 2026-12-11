import { describe, expect, it } from "vitest";
import { ANSWER_HISTORY_SHARE, ANSWER_SUMMARY_SHARE, planAnswer, type AnswerPlanInput } from "./answer";
import { planBudget } from "./chunk";
import { buildPrompt } from "./prompt";
import type { ChatExchange } from "./index";

const TITLE = "Test page";

/** The characters of the user message after the instruction and the title: what the plan must keep within inputChars. */
function variableChars(input: AnswerPlanInput): number {
  const plan = planAnswer(input);
  const { user } = buildPrompt({ article: { title: TITLE, text: plan.text }, format: "bullets", maxWords: input.maxWords, pass: plan.pass });
  const marker = `Title: ${TITLE}`;
  return user.length - (user.indexOf(marker) + marker.length);
}

function paragraphs(count: number, words = 60): string {
  return Array.from({ length: count }, (_, i) => `Paragraph ${i + 1} ${"lorem ".repeat(words).trim()}.`).join("\n\n");
}

const base: AnswerPlanInput = {
  text: "A short page about lighthouses.",
  summary: "- A summary.",
  history: [],
  question: "When was it lit?",
  contextTokens: 8192,
  maxWords: 150,
};

describe("planAnswer", () => {
  it("sends a page that fits whole, without the summary", () => {
    const plan = planAnswer(base);
    expect(plan.text).toBe(base.text);
    expect(plan.pass).toEqual({ kind: "answer", question: base.question, history: [], excerpted: false });
    expect(plan.outputTokens).toBe(planBudget({ contextTokens: 8192, maxWords: 150 }).outputTokens);
  });

  it("excerpts a page that does not fit, sending the summary and the passages that match", () => {
    const text = `${paragraphs(60)}\n\nThe fish pass would cost 400,000 pounds.\n\n${paragraphs(60)}`;
    const plan = planAnswer({ ...base, text, question: "What would the fish pass cost?" });
    expect(plan.pass.excerpted).toBe(true);
    expect(plan.pass.summary).toBe("- A summary.");
    expect(plan.text).toContain("The fish pass would cost 400,000 pounds.");
    expect(plan.text.length).toBeLessThan(text.length);
  });

  it("fits the summary to its share of the budget, on line boundaries", () => {
    const summary = Array.from({ length: 400 }, (_, i) => `- Point ${i} of the summary.`).join("\n");
    const plan = planAnswer({ ...base, text: paragraphs(200), summary });
    const { inputChars } = planBudget({ contextTokens: 8192, maxWords: 150 });
    expect(plan.pass.summary).toBeDefined();
    expect(plan.pass.summary!.length).toBeLessThanOrEqual(inputChars * ANSWER_SUMMARY_SHARE);
    expect(summary.startsWith(plan.pass.summary!)).toBe(true);
    expect(plan.pass.summary!.endsWith("of the summary.")).toBe(true);
  });

  it("leaves the summary out when there is none", () => {
    const plan = planAnswer({ ...base, text: paragraphs(200), summary: "  " });
    expect(plan.pass.excerpted).toBe(true);
    expect("summary" in plan.pass).toBe(false);
  });

  it("joins the previous question to the retrieval query, so a follow-up stays near its referent", () => {
    const text = `${paragraphs(60)}\n\nThe sensors would cost 600,000 pounds.\n\n${paragraphs(60)}`;
    const history = [{ question: "What do the trusts recommend about sensors?", answer: "A network of sensors." }];
    const followUp = planAnswer({ ...base, text, history, question: "And how much would that cost?" });
    expect(followUp.text).toContain("600,000");
  });

  describe("history", () => {
    const turn = (n: number, answerLength = 40): ChatExchange => ({ question: `Question ${n}?`, answer: `Answer ${n} ${"x".repeat(answerLength)}` });

    it("keeps every turn that fits, oldest first", () => {
      const history = [turn(1), turn(2), turn(3)];
      expect(planAnswer({ ...base, history }).pass.history).toEqual(history);
    });

    it("takes the newest turns first and drops older ones whole when the share runs out", () => {
      const { inputChars } = planBudget({ contextTokens: 8192, maxWords: 150 });
      const size = Math.floor((inputChars * ANSWER_HISTORY_SHARE) / 3);
      const history = [turn(1, size), turn(2, size), turn(3, size), turn(4, size)];
      const kept = planAnswer({ ...base, history }).pass.history;
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.length).toBeLessThan(4);
      expect(kept).toEqual(history.slice(4 - kept.length));
    });

    it("trims the newest turn's answer when it alone is too long", () => {
      const long: ChatExchange = { question: "List everything?", answer: Array.from({ length: 2_000 }, (_, i) => `- Item ${i}`).join("\n") };
      const kept = planAnswer({ ...base, history: [turn(1), long] }).pass.history;
      expect(kept).toHaveLength(1);
      expect(kept[0]?.question).toBe("List everything?");
      expect(long.answer.startsWith(kept[0]?.answer ?? "!")).toBe(true);
      expect(kept[0]?.answer.length).toBeLessThan(long.answer.length);
    });

    it("compacts blank lines inside an answer, so turns stay separated by the only blank lines", () => {
      const kept = planAnswer({ ...base, history: [{ question: "Q?", answer: "- one\n\n- two\n\n" }] }).pass.history;
      expect(kept).toEqual([{ question: "Q?", answer: "- one\n- two" }]);
    });
  });

  it("keeps every variable part within the input budget (property)", () => {
    // A small deterministic generator, so a failure reproduces.
    let seed = 7;
    const random = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    for (let run = 0; run < 300; run += 1) {
      const input: AnswerPlanInput = {
        text: paragraphs(Math.floor(random() * 300), Math.floor(random() * 120) + 1),
        summary: Array.from({ length: Math.floor(random() * 200) }, (_, i) => `- Summary point ${i} ${"y".repeat(Math.floor(random() * 80))}`).join("\n"),
        history: Array.from({ length: Math.floor(random() * 6) }, (_, i) => ({
          question: `Earlier question ${i} ${"q".repeat(Math.floor(random() * 300))}?`,
          answer: Array.from({ length: Math.floor(random() * 60) }, (_, j) => `Line ${j} ${"a".repeat(Math.floor(random() * 90))}`).join(pick(["\n", "\n\n"])),
        })),
        question: `Which ${"word ".repeat(Math.floor(random() * 150))}matters?`,
        contextTokens: pick([4096, 6144, 8192, 16_384, 32_768, null]),
        maxWords: pick([30, 150, 600]),
        reasoning: pick([true, false]),
      };
      const { inputChars } = planBudget({ contextTokens: input.contextTokens, maxWords: input.maxWords, reasoning: input.reasoning ?? true });
      expect(variableChars(input)).toBeLessThanOrEqual(inputChars);
    }
  });
});
