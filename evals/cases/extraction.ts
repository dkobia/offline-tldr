// What a correct extraction of each page in evals/fixtures/pages contains.
// Written from the page's point of view (what a reader would call the content),
// not from what the extractor happens to do today: a miss here is a product
// finding, and the suite's gates hold the current level so it cannot regress.

import type { EvalCase } from "offline-evals";

export interface ExtractionInput {
  /** File name under evals/fixtures/pages. */
  readonly page: string;
}

export interface ExtractionExpected {
  /** Whether the page has an article worth summarizing (false: extractArticle should return null). */
  readonly article: boolean;
  readonly title?: string;
  /** The html element's language tag, as extracted. */
  readonly lang?: string;
  /** Snippets of real content that must reach the model. */
  readonly include?: readonly string[];
  /** Snippets of page chrome that must not. */
  readonly exclude?: readonly string[];
}

export type ExtractionCase = EvalCase<ExtractionInput, ExtractionExpected>;

export const extractionCases: readonly ExtractionCase[] = [
  {
    id: "consent-banner-no-landmarks",
    description: "Body fallback on a page without landmarks; a role=dialog consent box must be dropped.",
    tags: ["chrome", "no-landmarks"],
    input: { page: "consent-banner-no-landmarks.html" },
    expected: {
      article: true,
      title: "Growing Tomatoes in Five-Gallon Buckets",
      lang: "en",
      include: ["A five-gallon bucket holds enough soil for one indeterminate plant", "Drill five holes in the bottom of each bucket", "Pinch out the side shoots"],
      exclude: ["We value your privacy", "Click Accept all to consent"],
    },
  },
  {
    id: "inline-newsletter-signup",
    description: "A newsletter pitch injected between paragraphs inside the article.",
    tags: ["chrome"],
    input: { page: "inline-newsletter-signup.html" },
    expected: {
      article: true,
      title: "River Town Votes to Restore Its Floodplain Meadow",
      lang: "en",
      include: ["voted seven to two on Tuesday", "lowering peak flood levels by an estimated thirty centimetres", "compensated over five years", "ground-nesting birds"],
      exclude: ["Get the Valley Ledger morning briefing", "Join thousands of readers"],
    },
  },
  {
    id: "comments-inside-article",
    description: "Reader comments rendered inside the article element.",
    tags: ["chrome"],
    input: { page: "comments-inside-article.html" },
    expected: {
      article: true,
      title: "Why I Switched to a Paper Notebook for Planning",
      lang: "en",
      include: ["I tried a plain paper notebook for one month", "about a third of them quietly disappeared", "After a year I have not gone back"],
      exclude: ["12 comments", "my handwriting is unreadable", "Digital tools are strictly better"],
    },
  },
  {
    id: "related-grid-inside-article",
    description: "A 'more from this section' link list inside the article element.",
    tags: ["chrome"],
    input: { page: "related-grid-inside-article.html" },
    expected: {
      article: true,
      title: "The Quiet Return of the Repair Café",
      lang: "en",
      include: ["fix them for free", "just over nine hundred items", "come back the following month with a screwdriver"],
      exclude: ["More from Community", "Allotment waiting lists reach a record length", "A choir for people who were told they cannot sing"],
    },
  },
  {
    id: "paywall-teaser",
    description: "A teaser followed by a paywall pitch inside the article element.",
    tags: ["chrome"],
    input: { page: "paywall-teaser.html" },
    expected: {
      article: true,
      title: "Inside the Race to Store Summer Heat for Winter",
      lang: "en",
      include: ["a sand-filled steel silo", "far cheaper to hold than electricity in batteries"],
      exclude: ["You have reached your limit of free stories", "Subscribe today for unlimited access", "Already a subscriber?"],
    },
  },
  {
    id: "spa-div-soup",
    description: "A single-page app whose body text lives in divs, with no landmarks and no paragraphs.",
    tags: ["structure", "no-landmarks"],
    input: { page: "spa-div-soup.html" },
    expected: {
      article: true,
      title: "Night Shift at the Seed Bank",
      lang: "en",
      include: ["holds at minus eighteen degrees all year", "dry incoming seed to a few percent moisture", "leave the seedlings on the office windowsill"],
      exclude: ["Field notes"],
    },
  },
  {
    id: "feed-of-articles",
    description: "A front page listing three stories, each in its own article element.",
    tags: ["structure"],
    input: { page: "feed-of-articles.html" },
    expected: {
      article: true,
      lang: "en",
      include: ["the morning ferry to the outer islands will leave half an hour later", "reopened on Saturday after eight weeks of work", "Four new volunteers have joined the harbour lifeboat crew"],
    },
  },
  {
    id: "docs-code-and-table",
    description: "Documentation with a code block and an options table whose cells carry the defaults.",
    tags: ["structure"],
    input: { page: "docs-code-and-table.html" },
    expected: {
      article: true,
      title: "Configuring the Retry Queue",
      lang: "en",
      include: ["moves to the dead-letter queue", "max_attempts: 8", "a little over four minutes", "Attempts before a job is dead-lettered", "Delay before the first retry"],
      exclude: ["Docs home", "Edit this page"],
    },
  },
  {
    id: "listicle-with-headings",
    description: "A numbered list of items as subheadings with a paragraph each.",
    tags: ["structure"],
    input: { page: "listicle-with-headings.html" },
    expected: {
      article: true,
      title: "Five Hardy Herbs for a North-Facing Windowsill",
      lang: "en",
      include: ["1. Mint", "3. Chives", "5. Chervil", "Chervil actually prefers shade"],
    },
  },
  {
    id: "forum-thread",
    description: "A forum thread: posts are content, author stats, signatures, and reply buttons are not.",
    tags: ["chrome", "structure"],
    input: { page: "forum-thread.html" },
    expected: {
      article: true,
      title: "Bread keeps collapsing in the oven",
      lang: "en",
      include: ["rise beautifully in the tin, then sink", "That sounds like over-proving", "The poke test worked"],
      exclude: ["Posts: 3,208", "Wood-fired oven owner and proud of it", "Baking since lockdown, still learning", "Forum rules"],
    },
  },
  {
    id: "product-page",
    description: "A product page: description, specs, and reviews are content; the cross-sell carousel is not.",
    tags: ["chrome", "structure"],
    input: { page: "product-page.html" },
    expected: {
      article: true,
      title: "Fieldline Insulated Flask, 750 ml",
      lang: "en",
      include: ["keeps drinks hot for twelve hours", "410 g", "The lid seal leaked slightly"],
      exclude: ["Customers also bought", "Packable Rain Shell in Moss Green", "Add to basket"],
    },
  },
  {
    id: "spanish-article",
    description: "A Spanish article with a regional language tag and a clean og:title.",
    tags: ["language"],
    input: { page: "spanish-article.html" },
    expected: {
      article: true,
      title: "Las abejas urbanas y los tejados verdes",
      lang: "es-ES",
      include: ["una docena de edificios del barrio", "recorren hasta tres kilómetros", "soporte el peso de la tierra húmeda"],
    },
  },
  {
    id: "main-with-inline-sidebar",
    description: "A blog whose sidebar (bio, archive, tags) is a plain div inside main.",
    tags: ["chrome"],
    input: { page: "main-with-inline-sidebar.html" },
    expected: {
      article: true,
      title: "Mending a Wool Jumper with Swiss Darning",
      lang: "en",
      include: ["tracing new yarn over the existing stitches", "under the two legs of the stitch above", "Elbows and cuffs wear first"],
      exclude: ["I knit, mend, and occasionally unravel things", "November (4)", "visible mending"],
    },
  },
  {
    id: "sign-in-page",
    description: "A sign-in page with no prose: nothing to summarize.",
    tags: ["no-article"],
    input: { page: "sign-in-page.html" },
    expected: { article: false },
  },
  {
    id: "article-with-figure-and-quote",
    description: "A feature with a figure caption and a pull quote, both content.",
    tags: ["structure"],
    input: { page: "article-with-figure-and-quote.html" },
    expected: {
      article: true,
      title: "The Last Ropewalk",
      lang: "en",
      include: ["three hundred metres long and barely six wide", "twisted together on the travelling jack", "all of it backwards", "bell towers that need new ropes"],
    },
  },
];
