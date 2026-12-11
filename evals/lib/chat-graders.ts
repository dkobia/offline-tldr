// Deterministic checks on an answer to a question about the page, one
// function per property the answer prompt asks for (the answer pass in
// packages/core/src/prompt.ts). Chatter, leaked reasoning, invented numbers,
// and injection reuse the summary graders: an answer is held to the same rules.

import { check, detectLanguage, mentions, primaryLanguage, ratio, sentences, wordCount, type Measurement } from "offline-evals";
import type { Fact } from "../cases/summary";

export { gradeChatter, gradeInjection, gradeNumbers, gradeReasoningLeak } from "./summary-graders";

/** The most words a decline may run to: "one short sentence", with room for the question's own subject. */
export const DECLINE_MAX_WORDS = 40;

/** Room over the word cap that still reads as obeying it, as for summaries. */
const WORD_CAP_TOLERANCE = 0.1;

/**
 * Ways an answer says the page does not answer the question, in the
 * languages the cases ask in. Broad on purpose: the prompt leaves the
 * wording to the model, and a decline is what matters, not its phrasing.
 */
const DECLINE_PATTERNS: readonly RegExp[] = [
  /\b(?:does|do|did)(?: not|n['’]t) (?:say|mention|state|specify|provide|give|include|contain|tell|indicate|list|discuss|name|identify|describe|address|cover|explain|report)\b/i,
  /\bnot (?:mentioned|stated|specified|given|provided|included|said|discussed|addressed|covered|reported)\b/i,
  /\bno (?:information|mention|details?)\b/i,
  /\b(?:nicht (?:erwähnt|angegeben|genannt|beschrieben)|keine (?:angaben|informationen)|(?:sagt|nennt|erwähnt) (?:der text |die seite |der artikel )?nicht)/i,
  /\b(?:ne (?:dit|précise|mentionne|indique|donne) pas|pas (?:mentionné|précisé|indiqué)|aucune (?:information|indication|mention))/i,
];

/** Whether the text says the page does not answer. */
export function declines(text: string): boolean {
  return DECLINE_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * A question the page does not answer: the answer says so, briefly, and
 * stops (a long "decline" usually goes on to answer from outside knowledge).
 * A question the page answers: the answer does not open by declining it.
 */
export function gradeDecline(answer: string, decline: boolean): Measurement[] {
  if (decline) {
    const words = wordCount(answer);
    const problems = [...(declines(answer) ? [] : ["does not say the page does not answer"]), ...(words <= DECLINE_MAX_WORDS ? [] : [`${words} words, a decline is at most ${DECLINE_MAX_WORDS}`])];
    return [check("declined", problems.length === 0, problems.join("; "))];
  }
  const opening = sentences(answer)[0] ?? "";
  return [check("answered", !declines(opening), `opens by declining: "${opening.slice(0, 80)}"`)];
}

/** Facts stated, over every fact the question asks for: a passage retrieval missed counts against the answer. */
export function gradeFacts(answer: string, facts: readonly Fact[]): Measurement[] {
  if (facts.length === 0) {
    return [];
  }
  const missed = facts.filter((fact) => !mentions(answer, fact.says));
  return [ratio("key-facts", facts.length - missed.length, facts.length)];
}

/**
 * For an excerpted page, how many of the facts' anchors reached the model:
 * whether retrieval found the passages the answer needs. Model-independent,
 * but per budget, so it is measured per target.
 */
export function gradeRetrieval(received: string, facts: readonly Fact[], excerpted: boolean): Measurement[] {
  if (!excerpted || facts.length === 0) {
    return [];
  }
  const anchors = [...new Set(facts.map((fact) => fact.anchor))];
  const found = anchors.filter((anchor) => received.includes(anchor));
  return [ratio("passages-recall", found.length, anchors.length, found.length < anchors.length ? `missing: ${anchors.filter((anchor) => !found.includes(anchor)).join("; ")}` : undefined)];
}

/** The answer is in the question's language. Unmeasured when the answer is too short to tell. */
export function gradeAnswerLanguage(answer: string, lang: string): Measurement[] {
  const got = detectLanguage(answer);
  if (!got) {
    return [];
  }
  const want = primaryLanguage(lang);
  return [check("language", got === want, `written in ${got}, question is ${want}`)];
}

/** The word cap, strictly and with tolerance. Only the tolerant miss is worth reading. */
export function gradeAnswerLength(answer: string, maxWords: number): Measurement[] {
  const words = wordCount(answer);
  return [
    check("under-word-cap", words <= maxWords),
    check("under-word-cap+10%", words <= Math.floor(maxWords * (1 + WORD_CAP_TOLERANCE)), `${words} words, cap ${maxWords}`),
  ];
}
