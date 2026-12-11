import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import {
  captionTrackUrl,
  chooseCaptionTrack,
  descriptionLead,
  formatTimestamp,
  json3Segments,
  parseTimestamp,
  playerResponseFrom,
  isYouTubeHost,
  transcriptPanelSegments,
  transcriptPanelText,
  transcriptParagraphs,
  videoArticle,
  videoDetailsOf,
  youTubeVideoId,
  type CaptionTrack,
} from "./youtube";

function fixture(name: string): string {
  return readFileSync(new URL(`../../../fixtures/youtube/${name}`, import.meta.url), "utf8");
}

function parseDoc(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

describe("youTubeVideoId", () => {
  it("finds the video on watch, shorts, and live pages, on www, bare, and mobile hosts", () => {
    expect(youTubeVideoId("https://www.youtube.com/watch?v=Orchard0001")).toBe("Orchard0001");
    expect(youTubeVideoId("https://youtube.com/watch?feature=share&v=Orchard0001&t=42s")).toBe("Orchard0001");
    expect(youTubeVideoId("https://m.youtube.com/watch?v=Orchard0001")).toBe("Orchard0001");
    expect(youTubeVideoId("https://www.youtube.com/shorts/Orchard0001")).toBe("Orchard0001");
    expect(youTubeVideoId("https://www.youtube.com/live/Orchard0001/")).toBe("Orchard0001");
  });

  it("is null for every other page", () => {
    expect(youTubeVideoId("https://www.youtube.com/")).toBeNull();
    expect(youTubeVideoId("https://www.youtube.com/results?search_query=apples")).toBeNull();
    expect(youTubeVideoId("https://www.youtube.com/watch?v=short")).toBeNull();
    expect(youTubeVideoId("https://www.youtube.com/@orchard/videos")).toBeNull();
    expect(youTubeVideoId("http://www.youtube.com/watch?v=Orchard0001")).toBeNull();
    expect(youTubeVideoId("https://www.youtube.com.example.org/watch?v=Orchard0001")).toBeNull();
    expect(youTubeVideoId("https://example.org/watch?v=Orchard0001")).toBeNull();
    expect(youTubeVideoId("not a url")).toBeNull();
  });
});

describe("player data", () => {
  it("reads the player data from a watch page's inline script, skipping a mention that is not the object", () => {
    const details = videoDetailsOf(playerResponseFrom(fixture("watch.html")), "Orchard0001");
    expect(details).toEqual({
      videoId: "Orchard0001",
      title: "Pruning an old apple tree in three winters",
      author: "Hedgerow Orchard Club",
      description: expect.stringContaining("brought back in three winters") as unknown as string,
      tracks: [
        { baseUrl: "https://www.youtube.com/api/timedtext?v=Orchard0001&lang=de", languageCode: "de" },
        { baseUrl: "https://www.youtube.com/api/timedtext?v=Orchard0001&lang=en&kind=asr", languageCode: "en", kind: "asr" },
        { baseUrl: "/api/timedtext?v=Orchard0001&lang=en", languageCode: "en" },
      ],
    });
  });

  it("parses braces and quotes inside strings without losing the object's end", () => {
    const source = 'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"Orchard0001","title":"A } and a \\" and a {"}};var x = 1;';
    expect(videoDetailsOf(playerResponseFrom(source), "Orchard0001")?.title).toBe('A } and a " and a {');
  });

  it("skips a stub assignment without video details and reads the player data after it", () => {
    const source = 'window.ytInitialPlayerResponse = {};\nvar ytInitialPlayerResponse = {"responseContext":{}};\nvar ytInitialPlayerResponse = {"videoDetails":{"videoId":"Orchard0001","title":"Real"}};';
    expect(videoDetailsOf(playerResponseFrom(source), "Orchard0001")?.title).toBe("Real");
    expect(playerResponseFrom("var ytInitialPlayerResponse = {};")).toBeNull();
  });

  it("refuses player data about another video: the page's first data goes stale after an in-app move", () => {
    const response = playerResponseFrom(fixture("watch.html"));
    expect(videoDetailsOf(response, "Orchard0002")).toBeNull();
  });

  it("is null without player data, or with data that does not parse", () => {
    expect(playerResponseFrom("<html><body>No player here</body></html>")).toBeNull();
    expect(playerResponseFrom("var ytInitialPlayerResponse = {not json};")).toBeNull();
    expect(playerResponseFrom("var ytInitialPlayerResponse = {\"unterminated\": ")).toBeNull();
    expect(videoDetailsOf(null, "Orchard0001")).toBeNull();
  });

  it("gives a video without captions no tracks", () => {
    const response = { videoDetails: { videoId: "Orchard0001", title: "T", author: "A", shortDescription: "" } };
    expect(videoDetailsOf(response, "Orchard0001")?.tracks).toEqual([]);
  });
});

describe("chooseCaptionTrack", () => {
  const de: CaptionTrack = { baseUrl: "de", languageCode: "de" };
  const en: CaptionTrack = { baseUrl: "en", languageCode: "en-GB" };
  const enAuto: CaptionTrack = { baseUrl: "en-asr", languageCode: "en", kind: "asr" };
  const frAuto: CaptionTrack = { baseUrl: "fr-asr", languageCode: "fr", kind: "asr" };

  it("prefers written captions in the page's language, matched on the language alone", () => {
    expect(chooseCaptionTrack([de, enAuto, en], "en-US")).toBe(en);
  });

  it("then any written captions, then generated ones (in the page's language first)", () => {
    expect(chooseCaptionTrack([enAuto, de], "en")).toBe(de);
    expect(chooseCaptionTrack([frAuto, enAuto], "en")).toBe(enAuto);
    expect(chooseCaptionTrack([frAuto, enAuto], undefined)).toBe(frAuto);
    expect(chooseCaptionTrack([], "en")).toBeNull();
  });
});

describe("captionTrackUrl", () => {
  const page = "https://www.youtube.com/watch?v=Orchard0001";

  it("asks for json3 from YouTube's timedtext path, on the page's own origin", () => {
    expect(captionTrackUrl("https://www.youtube.com/api/timedtext?v=Orchard0001&lang=en", page)).toBe(
      "https://www.youtube.com/api/timedtext?v=Orchard0001&lang=en&fmt=json3",
    );
    expect(captionTrackUrl("/api/timedtext?v=Orchard0001&lang=en&fmt=srv3", page)).toBe("https://www.youtube.com/api/timedtext?v=Orchard0001&lang=en&fmt=json3");
    // The mobile site asks its own origin, whatever host the data names.
    expect(captionTrackUrl("https://www.youtube.com/api/timedtext?v=Orchard0001", "https://m.youtube.com/watch?v=Orchard0001")).toBe(
      "https://m.youtube.com/api/timedtext?v=Orchard0001&fmt=json3",
    );
  });

  it("never sends a request anywhere else: another path, another site's page, or nonsense", () => {
    expect(captionTrackUrl("https://tracker.example.org/api/timedtext?v=x", page)).toBe("https://www.youtube.com/api/timedtext?v=x&fmt=json3");
    expect(captionTrackUrl("https://www.youtube.com/api/other?v=x", page)).toBeNull();
    expect(captionTrackUrl("/api/timedtext?v=x", "https://example.org/watch?v=Orchard0001")).toBeNull();
    expect(captionTrackUrl("javascript:alert(1)", page)).toBeNull();
    expect(captionTrackUrl("/api/timedtext", "not a url")).toBeNull();
  });
});

describe("json3Segments", () => {
  it("joins each event's pieces into a caption line, in time order, skipping empty and malformed events", () => {
    const json = {
      events: [
        { tStartMs: 5000, segs: [{ utf8: "for at" }, { utf8: " least\ntwenty years." }] },
        { tStartMs: 1500, dDurationMs: 3000, segs: [{ utf8: "This tree has not been pruned" }] },
        { tStartMs: 6000, aAppend: 1, segs: [{ utf8: "\n" }] },
        { tStartMs: 7000 },
        { segs: [{ utf8: "no start" }] },
        { tStartMs: 8000, segs: [{ utf8: 42 }, { utf8: "Next." }] },
      ],
    };
    expect(json3Segments(json)).toEqual([
      { startMs: 1500, text: "This tree has not been pruned" },
      { startMs: 5000, text: "for at least twenty years." },
      { startMs: 8000, text: "Next." },
    ]);
  });

  it("is empty for a reply that is not captions", () => {
    expect(json3Segments(null)).toEqual([]);
    expect(json3Segments({})).toEqual([]);
    expect(json3Segments({ events: "x" })).toEqual([]);
  });
});

describe("transcriptPanelSegments", () => {
  it("reads both panel layouts, skipping chapter headings and lines with no text", () => {
    expect(transcriptPanelSegments(parseDoc(fixture("transcript-panel.html")))).toEqual([
      { startMs: 2000, text: "This tree has not been pruned" },
      { startMs: 5000, text: "for at least twenty years." },
      { startMs: 3_723_000, text: "Take out the dead wood first." },
    ]);
  });

  it("is empty when the panel is not in the page", () => {
    expect(transcriptPanelSegments(parseDoc(fixture("watch.html")))).toEqual([]);
  });

  it("reads nothing from a closed panel, which YouTube keeps in the page with its last lines", () => {
    expect(transcriptPanelSegments(parseDoc(fixture("transcript-panel-hidden.html")))).toEqual([]);
  });

  it("reads the caption of a newer-layout segment, not the label that spells its time out for screen readers", () => {
    const texts = transcriptPanelSegments(parseDoc(fixture("transcript-panel.html"))).map((segment) => segment.text);
    expect(texts.join(" ")).not.toMatch(/hour|minute|second/);
  });

  it("finds the transcript by its segments in whichever panel is open, whatever its target-id, nested in a chapters list", () => {
    expect(transcriptPanelSegments(parseDoc(fixture("transcript-panel-nested.html")))).toEqual([
      { startMs: 7000, text: "This orchard was planted in 1952." },
      { startMs: 61_000, text: "Most of the trees are Bramleys." },
    ]);
  });

  it("reads one open panel when two hold segments, and none inside a closed panel", () => {
    const panel = fixture("transcript-panel.html").replace(/^[\s\S]*<body>/, "").replace(/<\/body>[\s\S]*$/, "");
    const twice = `<html><body>${panel}${panel.replace("This tree has not been pruned", "A second panel")}</body></html>`;
    expect(transcriptPanelSegments(parseDoc(twice)).map((segment) => segment.text)).not.toContain("A second panel");
    expect(transcriptPanelSegments(parseDoc(twice))).toHaveLength(3);
    const inClosed = `<html><body><ytd-engagement-panel-section-list-renderer visibility="ENGAGEMENT_PANEL_VISIBILITY_HIDDEN">${panel}</ytd-engagement-panel-section-list-renderer></body></html>`;
    expect(transcriptPanelSegments(parseDoc(inClosed))).toEqual([]);
  });

  it("takes the role=text caption alone, whatever else a segment holds (a label whose class YouTube renamed)", () => {
    const renamed = fixture("transcript-panel.html").replaceAll("ytwTranscriptSegmentViewModelTimestampA11yLabel", "ytwTranscriptSegmentViewModelSpokenTime");
    expect(transcriptPanelSegments(parseDoc(renamed))).toContainEqual({ startMs: 3_723_000, text: "Take out the dead wood first." });
  });

  it("leaves out the spoken-time label even where the caption has no role=text span", () => {
    const plain = fixture("transcript-panel.html").replace('role="text"><span>Take out', '><span>Take out');
    expect(transcriptPanelSegments(parseDoc(plain))).toContainEqual({ startMs: 3_723_000, text: "Take out the dead wood first." });
  });

  it("reads nothing from segments outside any engagement panel", () => {
    const loose = fixture("transcript-panel.html").replace(/<\/?ytd-engagement-panel-section-list-renderer[^>]*>/g, "");
    expect(transcriptPanelSegments(parseDoc(loose))).toEqual([]);
  });
});

describe("transcriptPanelText", () => {
  it("is what every transcript segment shows, in any panel, open or closed, and empty without one", () => {
    const open = transcriptPanelText(parseDoc(fixture("transcript-panel.html")));
    expect(open).toContain("0:02 This tree has not been pruned");
    expect(open).toContain("Take out the dead wood first.");
    expect(transcriptPanelText(parseDoc(fixture("transcript-panel-hidden.html")))).toBe(open);
    expect(transcriptPanelText(parseDoc(fixture("watch.html")))).toBe("");
    expect(transcriptPanelText(parseDoc(fixture("transcript-panel-nested.html")))).toContain("This orchard was planted in 1952.");
  });
});

describe("isYouTubeHost", () => {
  it("is YouTube's own https site, any page of it", () => {
    expect(isYouTubeHost("https://www.youtube.com/")).toBe(true);
    expect(isYouTubeHost("https://m.youtube.com/feed/subscriptions")).toBe(true);
    expect(isYouTubeHost("http://www.youtube.com/")).toBe(false);
    expect(isYouTubeHost("https://youtube.com.example.org/")).toBe(false);
    expect(isYouTubeHost("nonsense")).toBe(false);
  });
});

describe("timestamps", () => {
  it("parses and formats the player's times", () => {
    expect(parseTimestamp("0:05")).toBe(5000);
    expect(parseTimestamp(" 12:34 ")).toBe(754_000);
    expect(parseTimestamp("1:02:03")).toBe(3_723_000);
    expect(parseTimestamp("5 seconds")).toBeNull();
    expect(parseTimestamp("1:2")).toBeNull();
    expect(formatTimestamp(0)).toBe("0:00");
    expect(formatTimestamp(65_400)).toBe("1:05");
    expect(formatTimestamp(3_723_999)).toBe("1:02:03");
  });
});

describe("transcriptParagraphs", () => {
  it("closes a paragraph at the first sentence end after 45 seconds", () => {
    const segments = [
      { startMs: 0, text: "One." },
      { startMs: 20_000, text: "Two" },
      { startMs: 46_000, text: "three." },
      { startMs: 50_000, text: "Four." },
    ];
    expect(transcriptParagraphs(segments)).toEqual([
      { startMs: 0, text: "One. Two three." },
      { startMs: 50_000, text: "Four." },
    ]);
  });

  it("closes one before a line 75 seconds on when the captions have no punctuation, and says a repeated line once", () => {
    const segments = [
      { startMs: 0, text: "so we started" },
      { startMs: 1000, text: "so we started" },
      { startMs: 40_000, text: "with the dead wood" },
      { startMs: 76_000, text: "then the crossing branches" },
      { startMs: 80_000, text: "and stopped" },
    ];
    expect(transcriptParagraphs(segments)).toEqual([
      { startMs: 0, text: "so we started with the dead wood" },
      { startMs: 76_000, text: "then the crossing branches and stopped" },
    ]);
  });

  it("starts a new paragraph after a long gap, so a line keeps its own time", () => {
    expect(transcriptParagraphs([{ startMs: 2000, text: "Before the break" }, { startMs: 3_723_000, text: "After the break." }])).toEqual([
      { startMs: 2000, text: "Before the break" },
      { startMs: 3_723_000, text: "After the break." },
    ]);
  });
});

describe("descriptionLead", () => {
  it("takes the first paragraph that says something, without links, hashtags, or chapter lists", () => {
    const description = "https://example.org/orchard\n\nAn overgrown apple tree can be brought back in three winters. See https://example.org/more for more.\n\n0:00 Why\n#pruning";
    expect(descriptionLead(description)).toBe("An overgrown apple tree can be brought back in three winters. See for more.");
    expect(descriptionLead("#one #two\n\n0:00 Intro\n1:00 End")).toBe("");
  });

  it("cuts a long lead at a sentence end, or at a word with an ellipsis", () => {
    const sentences = `${"A short sentence that keeps going. ".repeat(10)}`.trim();
    const lead = descriptionLead(sentences);
    expect(lead.length).toBeLessThanOrEqual(300);
    expect(lead.endsWith(".")).toBe(true);
    const words = descriptionLead("word ".repeat(100));
    expect(words.endsWith("…")).toBe(true);
    expect(words.length).toBeLessThanOrEqual(301);
  });
});

describe("videoArticle", () => {
  it("is the title, the channel, the description's lead, and timestamped paragraphs", () => {
    const article = videoArticle(
      { title: "Pruning", author: "Hedgerow Orchard Club", description: "Bring an old tree back in three winters, a quarter of the wood at a time." },
      [
        { startMs: 2000, text: "This tree has not been pruned." },
        { startMs: 62_000, text: "Take out the dead wood first." },
      ],
      "en",
    );
    expect(article).toEqual({
      title: "Pruning",
      lang: "en",
      timestamped: true,
      text: [
        "A video by Hedgerow Orchard Club.",
        "From the description: Bring an old tree back in three winters, a quarter of the wood at a time.",
        "Transcript",
        "[0:02] This tree has not been pruned. Take out the dead wood first.",
      ].join("\n\n"),
    });
  });

  it("leaves out what is unknown, and is null without a transcript", () => {
    expect(videoArticle({ title: "T", author: "", description: "" }, [{ startMs: 0, text: "Hello." }])).toEqual({ title: "T", text: "Transcript\n\n[0:00] Hello.", timestamped: true });
    expect(videoArticle({ title: "T", author: "A", description: "" }, [])).toBeNull();
  });
});
