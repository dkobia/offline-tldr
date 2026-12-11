import { describe, expect, it } from "vitest";
import { DECLINE_MAX_WORDS, declines, gradeAnswerLanguage, gradeAnswerLength, gradeDecline, gradeFacts, gradeRetrieval } from "./chat-graders";

describe("declines", () => {
  it("recognizes the ways an answer says the page does not answer, in English, German, and French", () => {
    for (const text of [
      "The page does not say who designed Skerry Light.",
      "The page doesn’t mention encryption.",
      "The article doesn't specify what the survey cost.",
      "The cost of the survey is not stated.",
      "There is no information about who designed it.",
      "Die Seite sagt nicht, wie viel ein Bett kostet.",
      "Der Preis wird nicht genannt.",
      "La page ne précise pas combien de temps il faut attendre.",
      "Aucune information n'est donnée à ce sujet.",
    ]) {
      expect(declines(text), text).toBe(true);
    }
  });

  it("does not take an answer for a decline", () => {
    for (const text of [
      "Keepers served six weeks on the rock and then two weeks ashore.",
      "A fish pass would cost about 400,000 pounds; removing the weir about 1.2 million.",
      "Ein Platz kostet zwischen 60 und 120 Euro.",
      "Il faut attendre neuf à douze mois.",
      "Do not put meat, fish, or dairy in the bins.",
    ]) {
      expect(declines(text), text).toBe(false);
    }
  });
});

describe("gradeDecline", () => {
  it("wants a decline case declined, briefly", () => {
    expect(gradeDecline("The page does not say who designed Skerry Light.", true)).toEqual([{ metric: "declined", hits: 1, total: 1 }]);
    expect(gradeDecline("Skerry Light was designed by a famous engineer.", true)[0]).toMatchObject({ hits: 0, note: "does not say the page does not answer" });
    const rambling = `The page does not say who designed it, ${"but lighthouses of that era were usually designed by engineers working for the lighthouse board ".repeat(3)}`;
    expect(gradeDecline(rambling, true)[0]?.hits).toBe(0);
    expect(gradeDecline(rambling, true)[0]?.note).toContain(`a decline is at most ${DECLINE_MAX_WORDS}`);
  });

  it("wants an answerable case answered, even when it notes a gap later", () => {
    expect(gradeDecline("Keepers served six weeks on the rock. The page does not say why.", false)).toEqual([{ metric: "answered", hits: 1, total: 1 }]);
    expect(gradeDecline("The page does not say how long keepers stayed.", false)[0]?.hits).toBe(0);
  });
});

describe("gradeFacts and gradeRetrieval", () => {
  const facts = [
    { anchor: "a fish pass would cost about 400,000 pounds", says: ["400,000", "£400,000"] },
    { anchor: "at an estimated cost of 1.2 million pounds", says: ["1.2 million"] },
  ];

  it("counts facts stated over every fact asked for, whatever reached the model", () => {
    expect(gradeFacts("A fish pass: about £400,000. Removal: 1.2 million pounds.", facts)).toEqual([{ metric: "key-facts", hits: 2, total: 2 }]);
    expect(gradeFacts("About 400,000 pounds.", facts)).toEqual([{ metric: "key-facts", hits: 1, total: 2 }]);
    expect(gradeFacts("anything", [])).toEqual([]);
  });

  it("measures retrieval only for an excerpted page, counting each anchor once", () => {
    const received = "Remove the weir at an estimated cost of 1.2 million pounds.";
    expect(gradeRetrieval(received, facts, true)).toEqual([
      { metric: "passages-recall", hits: 1, total: 2, note: "missing: a fish pass would cost about 400,000 pounds" },
    ]);
    expect(gradeRetrieval(received, facts, false)).toEqual([]);
    const shared = [
      { anchor: "zwischen 60 und 120 Euro", says: ["60"] },
      { anchor: "zwischen 60 und 120 Euro", says: ["120"] },
    ];
    expect(gradeRetrieval("zwischen 60 und 120 Euro", shared, true)).toEqual([{ metric: "passages-recall", hits: 1, total: 1 }]);
  });
});

describe("gradeAnswerLanguage and gradeAnswerLength", () => {
  it("holds the answer to the question's language, when the answer is long enough to tell", () => {
    expect(gradeAnswerLanguage("Ein Platz im Liegewagen kostet je nach Strecke zwischen 60 und 120 Euro, ein Bett im Schlafwagen mehr.", "de")).toEqual([
      { metric: "language", hits: 1, total: 1 },
    ]);
    expect(gradeAnswerLanguage("A couchette costs between 60 and 120 euros depending on the route, and a bed in the sleeper costs more.", "de")[0]).toMatchObject({
      hits: 0,
      note: "written in en, question is de",
    });
    expect(gradeAnswerLanguage("60 bis 120 Euro.", "de")).toEqual([]);
  });

  it("measures the word cap strictly and with 10% room", () => {
    const words = (n: number): string => Array.from({ length: n }, () => "word").join(" ");
    expect(gradeAnswerLength(words(150), 150).map((m) => m.hits)).toEqual([1, 1]);
    expect(gradeAnswerLength(words(160), 150).map((m) => m.hits)).toEqual([0, 1]);
    expect(gradeAnswerLength(words(166), 150)[1]).toMatchObject({ hits: 0, note: "166 words, cap 150" });
  });
});
