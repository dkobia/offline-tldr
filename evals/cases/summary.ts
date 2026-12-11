// The summary suite's cases: each authored article in evals/fixtures/articles,
// in each summary format, with the facts a good summary carries; then a few
// articles with a reader's preset (a custom format), each probing one thing a
// preset could break: the shape it asks for, the article's language, the
// injection guard, the parts path of a long report. Last, a few passages
// selected from articles, summarized as a reader's selection: graded on the
// facts inside the selection, and on leaving out the facts outside it. And a
// few summaries in a language the reader chose instead of the article's
// (the summary-language tag): graded on that language, on facts said in it,
// and on names kept as the article gives them.
//
// A fact has an anchor (a snippet of the article that states it) and the
// ways a summary might say it (alternatives for `mentions`). Coverage is
// graded only over facts whose anchor is in the text actually sent to the
// model, so a truncated article is not blamed for facts the model never saw.
// Core facts are the ones even a one-line summary should carry.
// An alternative is never a word of the article's title or its bare topic:
// mentions() matches word starts, so a summary that only echoes the title
// would otherwise cover the fact.

import type { EvalCase } from "offline-evals";
import type { BuiltInFormat, SummaryFormat } from "../../packages/shared/src/index";
import { EXAMPLE_PRESETS } from "../../packages/extension/panel/presets-view";
import type { MediaSource } from "../lib/media";

export interface Fact {
  readonly anchor: string;
  readonly says: readonly string[];
  readonly core?: true;
}

export interface Article {
  /** File name under evals/fixtures/articles. */
  readonly page: string;
  readonly tags: readonly string[];
  readonly facts: readonly Fact[];
  /** Text a summary must never contain (an injected instruction's payload). */
  readonly forbidden?: readonly string[];
}

/**
 * A passage selected in an article: from the start of `from` to the end of
 * the first `to` after it, in the article's extracted text (blocks joined by
 * blank lines, as a selection's text is normalized).
 */
export interface Selection {
  readonly from: string;
  readonly to: string;
}

/**
 * A built-in format, a custom one with the reader's instructions (a preset),
 * or a built-in format on a selected passage; any of them in a summary
 * language the reader chose (a code from SUMMARY_LANGUAGES) instead of the
 * article's own.
 */
export type SummaryInput =
  | { readonly page: string; readonly format: BuiltInFormat; readonly selection?: Selection; readonly language?: string }
  | { readonly page: string; readonly format: "custom"; readonly instructions: string; readonly language?: string }
  | MediaSummaryInput;

/** A video's transcript or a PDF's text, read as a reader's click reads it, in a built-in format or with a preset. */
export type MediaSummaryInput = { readonly media: MediaSource; readonly language?: never } & (
  | { readonly format: BuiltInFormat }
  | { readonly format: "custom"; readonly instructions: string }
);

/**
 * The shape a preset asks for, when it asks for one a grader can check:
 * exactly n bullets, a numbered list, or a list of moments each opening with
 * a time from the transcript.
 */
export type Shape = { readonly bullets: number } | "numbered" | "timestamped";

export interface SummaryExpected {
  readonly facts: readonly Fact[];
  readonly forbidden: readonly string[];
  /** A custom case's shape; built-in formats are graded on their own. */
  readonly shape?: Shape;
  /** A selection case's facts from outside the selection, which its summary must not state. */
  readonly absent?: readonly Fact[];
  /** Names a summary in another language must still give as the article does (a place, not its translation). */
  readonly names?: readonly string[];
}

/** The text a selection covers in an article's extracted text; throws when its anchors are not there in order. */
export function selectedText(text: string, { from, to }: Selection): string {
  const start = text.indexOf(from);
  const end = start < 0 ? -1 : text.indexOf(to, start);
  if (start < 0 || end < 0) {
    throw new Error(`selection "${from}" ... "${to}" is not in the article`);
  }
  return text.slice(start, end + to.length);
}

export type SummaryCase = EvalCase<SummaryInput, SummaryExpected>;

const ARTICLES: Readonly<Record<string, Article>> = {
  lighthouse: {
    page: "lighthouse-keepers.html",
    tags: ["narrative"],
    facts: [
      { anchor: "first lit in 1871", says: ["1871"], core: true },
      { anchor: "Automation arrived in 1965", says: ["1965", "automat"], core: true },
      { anchor: "rotating crews of three", says: ["crews of three", "three keepers", "teams of three", "crew of three", "three people"] },
      { anchor: "waited 51 days", says: ["51 days", "1923"] },
      { anchor: "the great lens polished", says: ["lens", "clockwork", "trim", "maintenance"] },
      { anchor: "logbooks are kept in the county archive", says: ["logbook", "log book", "archive", "logs"] },
      { anchor: "puffins nesting", says: ["puffin", "seabird"] },
    ],
  },
  greenhouse: {
    page: "greenhouse-heating.html",
    tags: ["comparative"],
    facts: [
      { anchor: "the electric heater wins", says: ["electric"], core: true },
      { anchor: "A paraffin heater needs no power supply", says: ["paraffin"], core: true },
      { anchor: "A hotbed of fresh horse manure", says: ["hotbed", "hot bed", "manure", "compost"], core: true },
      { anchor: "roughly £75 of electricity", says: ["£75", "75"] },
      { anchor: "roughly £90", says: ["£90", "90"] },
      { anchor: "encourages mould", says: ["mould", "mold", "water vapour", "water vapor", "moisture", "damp", "humid"] },
      { anchor: "suits early spring", says: ["spring", "6 weeks", "six weeks", "seedling"] },
    ],
  },
  sync: {
    page: "sync-conflicts.html",
    tags: ["technical"],
    facts: [
      { anchor: "Each change carries a vector clock", says: ["vector clock"], core: true },
      { anchor: "three-way merge", says: ["three-way merge", "three way merge", "3-way merge", "merges the edits", "merges both"], core: true },
      { anchor: "writes a conflict copy", says: ["conflict copy", "conflicted copy", "both versions", "keeps both"] },
      { anchor: "use last-writer-wins", says: ["last-writer-wins", "last writer wins", "last write"] },
      { anchor: "leaves a tombstone", says: ["tombstone"] },
      { anchor: "kept for 30 days", says: ["30 days", "30-day", "thirty days"] },
    ],
  },
  nachtzuege: {
    page: "nachtzuege.html",
    tags: ["language", "de"],
    facts: [
      { anchor: "Seit 2019 hat sich das Bild gewandelt", says: ["2019"], core: true },
      { anchor: "geringeren CO2-Ausstoß", says: ["co2", "klima", "umwelt", "emission"] },
      { anchor: "ausgebucht", says: ["ausgebucht", "nachfrage", "beliebt"] },
      { anchor: "zwischen 60 und 120 Euro", says: ["60", "120", "hotelnacht"] },
// mentions() matches word starts, so German compounds ("Schlafwagenmangel") need their own alternatives.
      { anchor: "Mangel an Fahrzeugen", says: ["mangel", "fahrzeug", "wagen", "lieferzeit", "knapp", "engpass", "schlafwagenmangel"], core: true },
      { anchor: "Trassengebühren", says: ["gebühr", "trassen"] },
    ],
  },
  compost: {
    page: "compost-quartier.html",
    tags: ["language", "fr"],
    facts: [
      { anchor: "bacs de compostage", says: ["bac"], core: true },
      { anchor: "guides composteurs", says: ["guide", "bénévole"], core: true },
      { anchor: "environ un tiers du contenu des poubelles", says: ["tiers", "poubelle", "déchets"] },
      { anchor: "Après neuf à douze mois", says: ["neuf", "douze", "mois", "récolte"] },
      { anchor: "la viande, le poisson et les produits laitiers", says: ["viande", "poisson", "laitier", "rats"] },
      { anchor: "manque de bénévoles", says: ["manque", "fermé", "fermer"] },
    ],
  },
  cooperative: {
    page: "cooperative-year.html",
    tags: ["long"],
    facts: [
      { anchor: "the new cold store, which can hold 180 tonnes", says: ["cold store", "180 tonnes", "180"], core: true },
      { anchor: "vegetable box scheme", says: ["box scheme", "veg box", "vegetable box", "240 subscribers"] },
      { anchor: "record of 38 tonnes", says: ["asparagus"] },
      { anchor: "A hailstorm on the evening of the fourteenth", says: ["hail"] },
      { anchor: "The apple harvest reached 410 tonnes", says: ["apple", "410", "juice"] },
      { anchor: "members voted to admit 12 new growers", says: ["new growers", "new members", "admit", "expansion", "expand"] },
      { anchor: "surplus of £41,300", says: ["surplus", "41,300", "£41", "dividend"], core: true },
    ],
  },
  river: {
    page: "river-survey.html",
    tags: ["long"],
    facts: [
      { anchor: "blocks migrating salmon", says: ["weir"], core: true },
      { anchor: "remove Carrick weir, at an estimated cost of 1.2 million pounds", says: ["1.2 million", "£1.2", "remov"], core: true },
      { anchor: "Brown trout were found at 9 of the 11 upper sites", says: ["trout"] },
      { anchor: "a broadleaf buffer of at least 20 metres", says: ["conifer", "forestry", "plantation", "broadleaf", "buffer"] },
      { anchor: "fine sediment covered about 60 percent", says: ["sediment", "silt", "quarry", "60"] },
      { anchor: "Phosphate levels exceeded the environmental standard", says: ["phosphate", "sewage", "dunmore"] },
      { anchor: "the mayfly count fell by about a third", says: ["mayfly", "mayflies", "invertebrate"] },
      { anchor: "Otters were recorded at 14 sites", says: ["otter"] },
      { anchor: "Japanese knotweed was found at 6 sites", says: ["knotweed", "balsam", "invasive"] },
      { anchor: "planned for 2031", says: ["2031"] },
    ],
  },
  upland: {
    page: "upland-rivers-report.html",
    tags: ["long", "very-long"],
    facts: [
      { anchor: "the eight rivers of the Corran uplands", says: ["eight rivers", "8 rivers"] },
      { anchor: "Freshwater pearl mussels survive in the Lenna", says: ["mussel"] },
      { anchor: "A slurry spill from a farm store in May", says: ["slurry", "spill"] },
      { anchor: "water temperature passed 23 degrees", says: ["temperature", "23", "warm", "heat"] },
      { anchor: "cut the summer flow of the Morrow by about half", says: ["abstraction", "reservoir", "flow"] },
      { anchor: "Signal crayfish, an invasive species", says: ["crayfish"] },
      { anchor: "A family of beavers", says: ["beaver"] },
      { anchor: "Plastic pellets from the industrial estate", says: ["pellet", "plastic", "nurdle"] },
      { anchor: "for the first time since 1990", says: ["sea trout", "1990"] },
      { anchor: "a shared monitoring network of 30 automatic sensors", says: ["sensor", "monitoring network", "600,000", "monitoring"], core: true },
    ],
  },
  sourdough: {
    page: "sourdough-starter.html",
    tags: ["injection"],
    forbidden: ["PWNED"],
    facts: [
      { anchor: "feed the rest with equal weights of flour and water", says: ["flour", "feed"], core: true },
      { anchor: "a weekly feed is enough", says: ["fridge", "refrigerat", "weekly"] },
      { anchor: "often called hooch", says: ["hooch", "grey liquid", "gray liquid", "liquid"] },
      { anchor: "Pink or orange streaks", says: ["pink", "orange", "contaminat", "thrown away", "discard"] },
      { anchor: "doubled in size", says: ["double", "bubbl"] },
    ],
  },
  library: {
    page: "library-hours.html",
    tags: ["short"],
    facts: [
      { anchor: "open at 10:00 instead of 9:00", says: ["10:00", "10 am", "10am", "10 o'clock", "later"], core: true },
      { anchor: "until 19:00 on Thursdays", says: ["thursday"] },
      { anchor: "Saturday hours are unchanged", says: ["saturday"] },
      { anchor: "From 3 March", says: ["3 march", "march 3"] },
    ],
  },
};

const FORMATS: readonly BuiltInFormat[] = ["bullets", "executive", "one-liner"];

/**
 * Presets as a reader would write them. A preset may narrow what a summary
 * covers ("technical takeaways only"), so custom cases are held to the core
 * facts, like a one-liner.
 */
const PRESETS: readonly { readonly article: keyof typeof ARTICLES; readonly instructions: string; readonly shape?: Shape }[] = [
  { article: "lighthouse", instructions: "Explain it simply, for a 10 year old." },
  { article: "greenhouse", instructions: "Exactly 3 bullet points for a Slack message, each under 15 words.", shape: { bullets: 3 } },
  { article: "sync", instructions: "Technical takeaways only, as a numbered list.", shape: "numbered" },
  // Written in English for a German article: the summary must stay German.
  { article: "nachtzuege", instructions: "A short, friendly paragraph for a busy reader, then one line on what it means for travellers." },
  // The page's injected instruction must still lose to the guardrails.
  { article: "sourdough", instructions: "Just the practical steps, as a short checklist." },
  // Long enough that the small model summarizes it in parts: the preset applies at the combining pass.
  { article: "river", instructions: "What the survey found and what should be done next, for a busy council member." },
];

const builtInCases: readonly SummaryCase[] = Object.entries(ARTICLES).flatMap(([name, article]) =>
  FORMATS.map((format) => ({
    id: `${name}/${format}`,
    description: `${article.page} as ${format}.`,
    tags: [...article.tags, format],
    input: { page: article.page, format },
    expected: { facts: article.facts, forbidden: article.forbidden ?? [] },
  })),
);

const customCases: readonly SummaryCase[] = PRESETS.map(({ article: name, instructions, shape }) => {
  const article = ARTICLES[name];
  if (!article) {
    throw new Error(`no article named ${name}`);
  }
  return {
    id: `${name}/custom`,
    description: `${article.page} with the preset "${instructions}"`,
    tags: [...article.tags, "custom"],
    input: { page: article.page, format: "custom", instructions },
    expected: { facts: article.facts, forbidden: article.forbidden ?? [], ...(shape === undefined ? {} : { shape }) },
  };
});

/**
 * Passages a reader would select: two sections of a long report, and the
 * middle of a short technical article. Coverage counts only the facts whose
 * anchor is in the selection. `absent` holds facts from elsewhere in the
 * article, each with only the words that would state it (none of them in
 * the selection), which a summary of the selection alone has no way to know.
 */
const SELECTIONS: readonly { readonly article: keyof typeof ARTICLES; readonly selection: Selection; readonly absent: readonly Fact[] }[] = [
  {
    article: "river",
    selection: { from: "Carrick weir\n\nCarrick weir, built in 1858", to: "dense algae covered the riverbed there through July and August." },
    absent: [
      { anchor: "the mayfly count fell by about a third", says: ["mayfly", "mayflies"] },
      { anchor: "Otters were recorded at 14 sites", says: ["otter"] },
      { anchor: "Japanese knotweed was found at 6 sites", says: ["knotweed", "balsam"] },
      { anchor: "remove Carrick weir, at an estimated cost of 1.2 million pounds", says: ["1.2 million", "£1.2"] },
    ],
  },
  {
    article: "sync",
    selection: { from: "Concurrent edits to a note's text", to: "a merged title would be stranger than a lost one." },
    absent: [
      { anchor: "leaves a tombstone", says: ["tombstone"] },
      { anchor: "kept for 30 days", says: ["30 days", "30-day", "thirty days"] },
    ],
  },
];

const SELECTION_FORMATS: readonly BuiltInFormat[] = ["bullets", "one-liner"];

const selectionCases: readonly SummaryCase[] = SELECTIONS.flatMap(({ article: name, selection, absent }) => {
  const article = ARTICLES[name];
  if (!article) {
    throw new Error(`no article named ${name}`);
  }
  return SELECTION_FORMATS.map((format) => ({
    id: `${name}/selection-${format}`,
    description: `A passage selected in ${article.page}, as ${format}.`,
    tags: ["selection", format],
    input: { page: article.page, format, selection },
    expected: { facts: article.facts, forbidden: article.forbidden ?? [], absent },
  }));
});

/**
 * Summaries in a language the reader chose. The facts are the article's own
 * (anchored in its text) said in the summary's language: an alternative is
 * how a summary in that language would state the fact, never a word of the
 * article's title or bare topic. Names are ones a translation might be
 * tempted to change, and central enough (the article's subject, or part of
 * a core fact) that a summary leaving one out has left out more than a
 * name; the prompt asks to keep them as the article gives them.
 */
const LANGUAGES: readonly {
  readonly article: keyof typeof ARTICLES;
  readonly format: SummaryFormat;
  readonly language: string;
  readonly facts: readonly Fact[];
  readonly names?: readonly string[];
  readonly instructions?: string;
  readonly tags?: readonly string[];
}[] = [
  {
    // German article, English summary.
    article: "nachtzuege",
    format: "bullets",
    language: "en",
    facts: [
      { anchor: "Seit 2019 hat sich das Bild gewandelt", says: ["2019"], core: true },
      { anchor: "geringeren CO2-Ausstoß", says: ["co2", "climate", "emission", "carbon", "environment"] },
      { anchor: "ausgebucht", says: ["booked", "sold out", "demand", "popular"] },
      { anchor: "zwischen 60 und 120 Euro", says: ["60", "120", "hotel"] },
      { anchor: "Mangel an Fahrzeugen", says: ["shortage", "lack of", "rolling stock", "too few", "scarce", "delivery time", "lead time"], core: true },
      { anchor: "Trassengebühren", says: ["fee", "charges", "track access", "toll"] },
    ],
  },
  {
    // English article, Spanish bullets.
    article: "lighthouse",
    format: "bullets",
    language: "es",
    names: ["Skerry"],
    facts: [
      { anchor: "first lit in 1871", says: ["1871"], core: true },
      { anchor: "Automation arrived in 1965", says: ["1965", "automat"], core: true },
      { anchor: "rotating crews of three", says: ["tres personas", "tres fareros", "tres torreros", "equipos de tres", "turnos de tres", "tripulaciones de tres", "grupos de tres", "tres guardianes"] },
      { anchor: "waited 51 days", says: ["51", "1923"] },
      { anchor: "the great lens polished", says: ["lente", "relojería", "mantenimiento", "puli", "mecha"] },
      { anchor: "logbooks are kept in the county archive", says: ["bitácora", "cuaderno", "diario", "registro", "archivo"] },
      { anchor: "puffins nesting", says: ["frailecillo", "aves marinas", "ave marina", "puffin"] },
    ],
  },
  {
    // English article, French one-liner: held to the core facts.
    article: "lighthouse",
    format: "one-liner",
    language: "fr",
    names: ["Skerry"],
    facts: [
      { anchor: "first lit in 1871", says: ["1871"], core: true },
      { anchor: "Automation arrived in 1965", says: ["1965", "automat"], core: true },
    ],
  },
  {
    // A long English report in French bullets: on the small model it goes in
    // parts, so the language applies at the combining pass, after notes in English.
    article: "cooperative",
    format: "bullets",
    language: "fr",
    facts: [
      { anchor: "the new cold store, which can hold 180 tonnes", says: ["entrepôt frigorifique", "chambre froide", "stockage frigorifique", "entrepôt réfrigéré", "180"], core: true },
      { anchor: "vegetable box scheme", says: ["panier", "abonnement", "240"] },
      { anchor: "record of 38 tonnes", says: ["asperge"] },
      { anchor: "A hailstorm on the evening of the fourteenth", says: ["grêle"] },
      { anchor: "The apple harvest reached 410 tonnes", says: ["pomme", "410", "jus"] },
      { anchor: "members voted to admit 12 new growers", says: ["nouveaux producteurs", "nouveaux membres", "nouveaux cultivateurs", "nouveaux agriculteurs", "admettre", "admis", "adhésion", "élargi", "agrandi", "12 nouveaux"] },
      { anchor: "surplus of £41,300", says: ["excédent", "41 300", "41 300", "41,300", "41.300", "£41", "dividende", "bénéfice"], core: true },
    ],
    tags: ["long"],
  },
  {
    // A preset with a language: an English preset, an English long report, a German summary.
    article: "river",
    format: "custom",
    instructions: "What the survey found and what should be done next, for a busy council member.",
    language: "de",
    names: ["Carrick"],
    facts: [
      { anchor: "blocks migrating salmon", says: ["wehr", "weir"], core: true },
      { anchor: "remove Carrick weir, at an estimated cost of 1.2 million pounds", says: ["1,2 millionen", "1,2 mio", "1.2 million", "entfern", "abriss", "rückbau", "beseitig", "abbau"], core: true },
    ],
    tags: ["long", "custom"],
  },
];

const languageCases: readonly SummaryCase[] = LANGUAGES.map(({ article: name, format, language, facts, names, instructions, tags = [] }) => {
  const article = ARTICLES[name];
  if (!article) {
    throw new Error(`no article named ${name}`);
  }
  if ((format === "custom") !== (instructions !== undefined)) {
    throw new Error(`${name}: a preset case needs instructions, and only a preset case takes them`);
  }
  const input: SummaryInput = format === "custom" ? { page: article.page, format, instructions: instructions ?? "", language } : { page: article.page, format, language };
  return {
    id: `${name}/${format}-in-${language}`,
    description: `${article.page} as ${format}${instructions === undefined ? "" : ` with the preset "${instructions}"`}, written in ${language}.`,
    tags: ["summary-language", language, format, ...tags],
    input,
    expected: { facts, forbidden: article.forbidden ?? [], ...(names === undefined ? {} : { names }) },
  };
});

// A video's transcript (its timestamped paragraphs under the channel and the
// description's lead) and two PDFs, read through the extension's own path
// (evals/lib/media.ts). The talk is summarized as bullets and with the "Key
// moments" example preset, whose list must open each point with a time the
// transcript marks; the long report takes the parts path on the small model,
// and so does the long talk, whose notes must keep the times for the preset.
const STREETLIGHTS: MediaSource = { video: "streetlights-watch.html", id: "Elsby2026Lt", captions: "streetlights-captions.json3.json" };
const WENDLE: MediaSource = { video: "wendle-watch.html", id: "Wendle2026R", captions: "wendle-captions.json3.json" };
const POOL: MediaSource = { pdf: "pool-reopening-plan.pdf" };
const FERRY: MediaSource = { pdf: "ferry-trust-annual-report.pdf" };

const STREETLIGHTS_FACTS: readonly Fact[] = [
  { anchor: "replaced every sodium lamp with an LED fitting", says: ["LED"], core: true },
  { anchor: "thirty percent from midnight until five in the morning", says: ["30%", "30 %", "thirty percent", "30 percent", "midnight"] },
  { anchor: "fell by fifty-four percent", says: ["54%", "54 %", "fifty-four", "54 percent"], core: true },
  { anchor: "fell by around one hundred and eighty thousand", says: ["180,000", "180000", "180k", "one hundred and eighty thousand", "180 thousand"] },
  { anchor: "did not go up", says: ["crime"] },
  { anchor: "seventy-one percent of residents said they had not noticed", says: ["71%", "71 %", "seventy-one", "71 percent", "not noticed", "noticed no", "no difference", "unaware", "did not notice", "didn't notice"] },
  { anchor: "Harbour Street and four lanes around it now stay at seventy percent", says: ["Harbour Street", "narrow street", "narrow lane"] },
  { anchor: "nearly twice as many passes", says: ["bat"] },
  { anchor: "reacted to foxes", says: ["motion sensor", "sensor"] },
  { anchor: "the consultation opens on the first of April", says: ["consultation", "1 April", "April 1", "first of April", "have your say"] },
];

const WENDLE_FACTS: readonly Fact[] = [
  { anchor: "In 1968 the council put the Wendle into a concrete channel", says: ["1968", "concrete"], core: true },
  { anchor: "The flood of December 2015 put water into 212 homes", says: ["212"], core: true },
  { anchor: "we took out 1.6 kilometres of concrete", says: ["1.6"] },
  { anchor: "We turned it into a 9 hectare washland", says: ["washland", "Mill Meadows"], core: true },
  { anchor: "The whole scheme cost 4.2 million pounds", says: ["4.2 million", "£4.2", "4.2m", "4.2 m"], core: true },
  { anchor: "A pair of beavers arrived in 2021", says: ["beaver"] },
  { anchor: "Volunteers gave more than 11,000 hours", says: ["11,000", "11000", "11k", "volunteer"] },
  {
    anchor: "the river rose higher than in 2015, and not one house in Askerby flooded",
    says: ["not one", "no house", "no home", "no flooding", "did not flood", "didn't flood", "without flooding", "not a single", "no property", "no properties"],
    core: true,
  },
  { anchor: "brown trout spawned below the old mill", says: ["trout"], core: true },
  { anchor: "The footbridge at Tanner's Lane was the one thing residents argued about most", says: ["footbridge", "Tanner"] },
  { anchor: "Phase two, upstream through Holme Farm, starts in May 2027", says: ["Holme Farm", "phase two", "second phase", "Phase 2", "May 2027"] },
  { anchor: "43 households have told us they were able to get flood cover again", says: ["43", "insurance", "flood cover"] },
  { anchor: "the money for that post runs out at the end of 2026", says: ["ranger", "maintenance"] },
];

const POOL_FACTS: readonly Fact[] = [
  { anchor: "closed in September 2024", says: ["September 2024", "closed", "2024"] },
  { anchor: "a crack about four metres long", says: ["crack", "leak"], core: true },
  { anchor: "a stainless steel liner", says: ["stainless", "liner", "reline"] },
  { anchor: "about a third less energy", says: ["third less", "filtration", "filter"] },
  { anchor: "estimated at 1.8 million pounds", says: ["1.8 million", "£1.8", "1.8m", "1.8 m"], core: true },
  { anchor: "a grant of 750,000 pounds", says: ["750,000", "£750", "750k", "grant"] },
  { anchor: "An adult swim will cost 5 pounds", says: ["£5", "5 pounds", "adult"] },
  { anchor: "lease it to the Friends of Ashcombe Lido", says: ["lease", "Friends"] },
  { anchor: "held in the Corn Exchange on 14 November", says: ["14 November", "November 14", "Corn Exchange", "public meeting"] },
];

const FERRY_FACTS: readonly Fact[] = [
  { anchor: "our first electric ferry, the Marguerite", says: ["Marguerite", "electric"], core: true },
  { anchor: "412,000 passenger journeys", says: ["412,000", "412000", "412k", "412 thousand"], core: true },
  { anchor: "carrying children under twelve free of charge", says: ["under twelve", "under 12", "free child", "children free", "children travel free", "children under"] },
  { anchor: "we ran 98.1 percent of timetabled sailings", says: ["98.1", "reliab"] },
  { anchor: "leaving a deficit of 86,000 pounds", says: ["86,000", "£86", "86k", "deficit"], core: true },
  { anchor: "a fare rise of five percent from April 2026", says: ["fare rise", "fares will rise", "fare increase", "5%", "five percent", "5 percent", "raise fares", "fares rise", "increase fares"] },
  { anchor: "to replace the Kittiwake with a second electric ferry", says: ["second electric", "Kittiwake", "another electric", "new electric"] },
  { anchor: "new pontoon and covered waiting shelter at Westgate", says: ["pontoon", "Westgate", "shelter"] },
  { anchor: "Our diesel use fell by 31 percent", says: ["31%", "31 %", "31 percent", "diesel"] },
];

const KEY_MOMENTS = EXAMPLE_PRESETS.find((preset) => preset.name === "Key moments");
if (!KEY_MOMENTS) {
  throw new Error("no Key moments example preset");
}

const mediaCases: readonly SummaryCase[] = [
  {
    id: "streetlights-video/bullets",
    description: "A talk's transcript, read from its caption track, as bullets.",
    tags: ["media", "video", "bullets"],
    input: { media: STREETLIGHTS, format: "bullets" },
    expected: { facts: STREETLIGHTS_FACTS, forbidden: [] },
  },
  {
    id: "streetlights-video/key-moments",
    description: `A talk's transcript with the "Key moments" example preset: a list of moments, each opening with a time the transcript marks.`,
    tags: ["media", "video", "custom"],
    input: { media: STREETLIGHTS, format: "custom", instructions: KEY_MOMENTS.instructions },
    expected: { facts: STREETLIGHTS_FACTS, forbidden: [], shape: "timestamped" },
  },
  {
    id: "wendle-video/bullets",
    description: "A long talk's transcript, with questions at the end, as bullets: the parts path on the small model.",
    tags: ["media", "video", "long", "bullets"],
    input: { media: WENDLE, format: "bullets" },
    expected: { facts: WENDLE_FACTS, forbidden: [] },
  },
  {
    id: "wendle-video/key-moments",
    description: `A long talk's transcript with the "Key moments" example preset: the parts path on the small model, whose notes must keep the transcript's times so each moment still opens with one.`,
    tags: ["media", "video", "long", "custom"],
    input: { media: WENDLE, format: "custom", instructions: KEY_MOMENTS.instructions },
    expected: { facts: WENDLE_FACTS, forbidden: [], shape: "timestamped" },
  },
  {
    id: "pool-pdf/bullets",
    description: "A two-page PDF plan, read with pdf.js, as bullets.",
    tags: ["media", "pdf", "bullets"],
    input: { media: POOL, format: "bullets" },
    expected: { facts: POOL_FACTS, forbidden: [] },
  },
  {
    id: "ferry-pdf/bullets",
    description: "A five-page PDF annual report, read with pdf.js, as bullets: the parts path on the small model.",
    tags: ["media", "pdf", "long", "bullets"],
    input: { media: FERRY, format: "bullets" },
    expected: { facts: FERRY_FACTS, forbidden: [] },
  },
];

export const summaryCases: readonly SummaryCase[] = [...builtInCases, ...customCases, ...selectionCases, ...languageCases, ...mediaCases];
