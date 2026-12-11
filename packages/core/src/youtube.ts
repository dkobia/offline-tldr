// A YouTube video as an article: which pages are watch pages, the caption
// tracks the page's own player data lists, which track to read, the track's
// json3 captions (or the "Show transcript" panel's segments) as timestamped
// paragraphs, and the article a summary reads (title, channel, a short lead
// from the description, then the transcript). Pure: the content script
// fetches, this only parses what it is handed.

import type { ExtractedArticle } from "./index";

/** One caption track the player lists for a video. */
export interface CaptionTrack {
  /** The track's timedtext URL, as the player data gives it. */
  baseUrl: string;
  /** BCP 47-ish code, e.g. "en" or "pt-BR". */
  languageCode: string;
  /** "asr" for captions YouTube generated from the audio; absent for captions someone wrote. */
  kind?: string;
}

/** What the player data says about the current video. */
export interface VideoDetails {
  videoId: string;
  title: string;
  /** The channel's name. */
  author: string;
  description: string;
  tracks: CaptionTrack[];
}

/** One caption line, from its start in the video. */
export interface TranscriptSegment {
  startMs: number;
  text: string;
}

/** A transcript paragraph: the segments of about 45 seconds, from the first one's start. */
export interface TranscriptParagraph {
  startMs: number;
  text: string;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["www.youtube.com", "youtube.com", "m.youtube.com"]);

/**
 * The video id of a YouTube watch page (`/watch?v=`, `/shorts/`, `/live/`,
 * on www, bare, or mobile youtube.com), or null for any other page. A
 * youtu.be link redirects to a watch page, which is where the content script runs.
 */
export function youTubeVideoId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !YOUTUBE_HOSTS.has(parsed.hostname)) {
    return null;
  }
  if (parsed.pathname === "/watch") {
    const id = parsed.searchParams.get("v") ?? "";
    return VIDEO_ID.test(id) ? id : null;
  }
  const match = /^\/(?:shorts|live)\/([^/]+)\/?$/.exec(parsed.pathname);
  return match?.[1] !== undefined && VIDEO_ID.test(match[1]) ? match[1] : null;
}

/** Whether the URL is on YouTube's own site (any page: a video may be reached from any of them without a load). */
export function isYouTubeHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && YOUTUBE_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

const PLAYER_RESPONSE_MARKER = /ytInitialPlayerResponse\s*=\s*\{/g;

/**
 * The player data (`ytInitialPlayerResponse`) in a watch page's HTML or in
 * one of its inline scripts, parsed; null when there is none or it does
 * not parse. Data only: the object is read as JSON, never run. An object
 * without `videoDetails` (a stub such as `= {}` a script sets first) is not
 * player data, so the search goes on to the next assignment.
 */
export function playerResponseFrom(source: string): unknown {
  for (const match of source.matchAll(PLAYER_RESPONSE_MARKER)) {
    const start = match.index + match[0].length - 1;
    const end = objectEnd(source, start);
    if (end === -1) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(source.slice(start, end + 1)) as unknown;
    } catch {
      // Not JSON after all (an assignment of something else); try the next one.
      continue;
    }
    const details = field(parsed, "videoDetails");
    if (typeof details === "object" && details !== null) {
      return parsed;
    }
  }
  return null;
}

/** Where the JSON object opening at `start` closes, skipping braces in strings; -1 when it never does. */
function objectEnd(source: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let at = start; at < source.length; at += 1) {
    const char = source[at];
    if (inString) {
      if (char === "\\") {
        at += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return at;
      }
    }
  }
  return -1;
}

/**
 * The details of `videoId` from player data, or null when the data is about
 * another video (a watch page's first player data goes stale once the
 * reader moves to another video inside YouTube) or is not player data.
 */
export function videoDetailsOf(response: unknown, videoId: string): VideoDetails | null {
  const details = field(response, "videoDetails");
  if (field(details, "videoId") !== videoId) {
    return null;
  }
  const list = field(field(field(response, "captions"), "playerCaptionsTracklistRenderer"), "captionTracks");
  const tracks: CaptionTrack[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const baseUrl = field(entry, "baseUrl");
    const languageCode = field(entry, "languageCode");
    if (typeof baseUrl !== "string" || typeof languageCode !== "string") {
      continue;
    }
    const kind = field(entry, "kind");
    tracks.push(typeof kind === "string" ? { baseUrl, languageCode, kind } : { baseUrl, languageCode });
  }
  return {
    videoId,
    title: stringField(details, "title"),
    author: stringField(details, "author"),
    description: stringField(details, "shortDescription"),
    tracks,
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function stringField(value: unknown, key: string): string {
  const found = field(value, key);
  return typeof found === "string" ? found.trim() : "";
}

/** The language part of a code ("pt-BR" is "pt"), lowercased. */
function primaryLanguage(code: string | undefined): string {
  return (code ?? "").split(/[-_]/)[0]?.toLowerCase() ?? "";
}

/**
 * The track to read: captions someone wrote in the page's language first,
 * then any written captions, then the ones YouTube generated (in the page's
 * language when there are several). Null when the video has none.
 */
export function chooseCaptionTrack(tracks: readonly CaptionTrack[], pageLang?: string): CaptionTrack | null {
  const lang = primaryLanguage(pageLang);
  const inLang = (track: CaptionTrack) => lang.length > 0 && primaryLanguage(track.languageCode) === lang;
  const written = tracks.filter((track) => track.kind !== "asr");
  const generated = tracks.filter((track) => track.kind === "asr");
  return written.find(inLang) ?? written[0] ?? generated.find(inLang) ?? generated[0] ?? null;
}

/**
 * The URL to fetch a track's captions from, as json3, on the page's own
 * origin: only YouTube's timedtext path is accepted, and whatever host the
 * player data names, the request goes to the page's origin, so a caption
 * fetch can only ever reach the site the reader is on. Null for anything else.
 */
export function captionTrackUrl(baseUrl: string, pageUrl: string): string | null {
  let page: URL;
  let track: URL;
  try {
    page = new URL(pageUrl);
    track = new URL(baseUrl, page);
  } catch {
    return null;
  }
  if (!YOUTUBE_HOSTS.has(page.hostname) || page.protocol !== "https:" || track.pathname !== "/api/timedtext") {
    return null;
  }
  const url = new URL(`${track.pathname}${track.search}`, page.origin);
  url.searchParams.set("fmt", "json3");
  return url.href;
}

/** Caption lines from a json3 track (`{ events: [{ tStartMs, segs: [{ utf8 }] }] }`), in order; empty when there are none. */
export function json3Segments(json: unknown): TranscriptSegment[] {
  const events = field(json, "events");
  const segments: TranscriptSegment[] = [];
  for (const event of Array.isArray(events) ? events : []) {
    const start = field(event, "tStartMs");
    const segs = field(event, "segs");
    if (typeof start !== "number" || !Number.isFinite(start) || !Array.isArray(segs)) {
      continue;
    }
    const text = cleanCaption(segs.map((seg) => stringOf(field(seg, "utf8"))).join(""));
    if (text.length > 0) {
      segments.push({ startMs: Math.max(0, start), text });
    }
  }
  return segments.sort((a, b) => a.startMs - b.startMs);
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function cleanCaption(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const TIMESTAMP = /^\d{1,2}(?::\d{2}){1,2}$/;

/** "1:02:03" or "4:05" in milliseconds; null when it is not one. */
export function parseTimestamp(text: string): number | null {
  const trimmed = text.trim();
  if (!TIMESTAMP.test(trimmed)) {
    return null;
  }
  return trimmed.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}

/** Elements the transcript panel draws one caption line with, old and new layouts. */
const SEGMENT_SELECTOR = "ytd-transcript-segment-renderer, transcript-segment-view-model";
/** YouTube's side panels (transcript, chapters, comments); which one holds the transcript is not named reliably. */
const ENGAGEMENT_PANEL = "ytd-engagement-panel-section-list-renderer";
/** A panel the reader has open; a closed one stays in the page, hidden, with whatever it last showed. */
const PANEL_EXPANDED = "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";
/** The caption of a newer-layout segment, apart from its timestamp and the timestamp's spoken label. */
const CAPTION_SELECTOR = 'span[role="text"]';
/** Text a screen reader hears in place of the timestamp ("1 minute, 1 second"): not caption text. */
const A11Y_LABEL = /A11yLabel/i;

/**
 * Caption lines from the "Show transcript" panel the reader has open under
 * the video: each segment's timestamp and its caption. Only segments in an
 * engagement panel shown as expanded (and in no closed one) count: YouTube
 * keeps a closed panel in the page, and keeps it across moves to other
 * videos, so its segments may be another video's. Which panel holds the
 * transcript is found by its segments, not its target-id: YouTube has drawn
 * it in a panel with none, nested in a chapters-style list. When more than
 * one open panel holds segments, the first does. Empty when none is open or
 * it shows nothing. Chapter headings between segments are not segments, so
 * they are skipped. Which video an open panel's lines are for is not in the
 * DOM; the content script tracks it (`transcriptPanelText`).
 */
export function transcriptPanelSegments(root: ParentNode): TranscriptSegment[] {
  let panel: Element | null = null;
  const segments: TranscriptSegment[] = [];
  for (const element of root.querySelectorAll(SEGMENT_SELECTOR)) {
    const own = element.closest(ENGAGEMENT_PANEL);
    if (own === null || !inOpenPanels(element)) {
      continue;
    }
    panel ??= own;
    if (own !== panel) {
      continue;
    }
    const segment = segmentOf(element);
    if (segment !== null) {
      segments.push(segment);
    }
  }
  return segments;
}

/** Whether every engagement panel around an element is expanded. */
function inOpenPanels(element: Element): boolean {
  for (let panel = element.closest(ENGAGEMENT_PANEL); panel !== null; panel = panel.parentElement?.closest(ENGAGEMENT_PANEL) ?? null) {
    if (panel.getAttribute("visibility") !== PANEL_EXPANDED) {
      return false;
    }
  }
  return true;
}

/**
 * Everything the page's transcript segments show, in any panel, open or
 * closed, as one string: what changes when YouTube fills a panel with a
 * video's lines, so the content script can tell which video they were
 * filled for.
 */
export function transcriptPanelText(root: ParentNode): string {
  const texts: string[] = [];
  for (const element of root.querySelectorAll(SEGMENT_SELECTOR)) {
    texts.push(textPieces(element).join(" "));
  }
  return texts.join("\n");
}

/**
 * One segment: its timestamp (the first text that reads as one) and its
 * caption. The newer layout puts the caption in `span[role=text]`, after
 * the timestamp and a label spelling it out for screen readers ("7
 * seconds"); the older one has only the timestamp and the caption.
 */
function segmentOf(element: Element): TranscriptSegment | null {
  let startMs: number | null = null;
  const words: string[] = [];
  for (const piece of textPieces(element, (node) => A11Y_LABEL.test(node.getAttribute("class") ?? ""))) {
    const time: number | null = startMs === null ? parseTimestamp(piece) : null;
    if (time !== null) {
      startMs = time;
    } else {
      words.push(piece);
    }
  }
  const captions = [...element.querySelectorAll(CAPTION_SELECTOR)].filter((span) => span.parentElement?.closest(CAPTION_SELECTOR) == null);
  const text = cleanCaption(captions.length > 0 ? captions.map((span) => textPieces(span).join(" ")).join(" ") : words.join(" "));
  return startMs !== null && text.length > 0 ? { startMs, text } : null;
}

/** The non-blank text nodes under an element, in document order, leaving out elements `skip` names. */
function textPieces(element: Element, skip: (element: Element) => boolean = () => false): string[] {
  const pieces: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === TEXT_NODE) {
      const text = cleanCaption(node.textContent ?? "");
      if (text.length > 0) {
        pieces.push(text);
      }
      return;
    }
    if (node.nodeType === ELEMENT_NODE && skip(node as Element)) {
      return;
    }
    for (const child of node.childNodes) {
      walk(child);
    }
  };
  walk(element);
  return pieces;
}

/** Node.TEXT_NODE and ELEMENT_NODE, without needing a DOM global (core runs on linkedom too). */
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** A paragraph closes at the first sentence end after this long... */
const PARAGRAPH_MS = 45_000;
/** ...or here, for captions without punctuation (most generated ones). */
const PARAGRAPH_MAX_MS = 75_000;

/**
 * Caption lines merged into paragraphs of about 45 seconds, each closing at
 * a sentence end, or before a line 75 seconds or more after its start (when
 * the captions have no punctuation, or after a gap), with a repeated line
 * (generated captions roll over) said once.
 */
export function transcriptParagraphs(segments: readonly TranscriptSegment[]): TranscriptParagraph[] {
  const paragraphs: TranscriptParagraph[] = [];
  let current: { startMs: number; parts: string[] } | null = null;
  let previous = "";
  for (const segment of segments) {
    if (segment.text === previous) {
      continue;
    }
    previous = segment.text;
    if (current !== null && segment.startMs - current.startMs >= PARAGRAPH_MAX_MS) {
      // Too far on to share the paragraph's time: no sentence end came (or a gap did).
      paragraphs.push({ startMs: current.startMs, text: current.parts.join(" ") });
      current = null;
    }
    if (current === null) {
      current = { startMs: segment.startMs, parts: [] };
    }
    current.parts.push(segment.text);
    if (segment.startMs - current.startMs >= PARAGRAPH_MS && /[.!?…]["”’)\]]?$/.test(segment.text)) {
      paragraphs.push({ startMs: current.startMs, text: current.parts.join(" ") });
      current = null;
    }
  }
  if (current !== null) {
    paragraphs.push({ startMs: current.startMs, text: current.parts.join(" ") });
  }
  return paragraphs;
}

/** A video time as the player shows it: "4:05", or "1:02:03" past the hour. */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** The description's lead, at most this long. */
const LEAD_MAX_CHARS = 300;

/**
 * The description's first paragraph that says something (not only links,
 * hashtags, or timestamps), cut to a sentence or word boundary within
 * LEAD_MAX_CHARS; empty when there is none.
 */
export function descriptionLead(description: string): string {
  for (const block of description.split(/\n\s*\n/)) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^(https?:\/\/\S+|#\S+(\s+#\S+)*|\d{1,2}(:\d{2}){1,2}\b.*)$/.test(line));
    const text = cleanCaption(lines.join(" ").replace(/https?:\/\/\S+/g, ""));
    if (text.length < 20) {
      continue;
    }
    if (text.length <= LEAD_MAX_CHARS) {
      return text;
    }
    const cut = text.slice(0, LEAD_MAX_CHARS);
    const sentence = cut.search(/[.!?](?=\s)[^.!?]*$/);
    return sentence > LEAD_MAX_CHARS / 2 ? cut.slice(0, sentence + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
  }
  return "";
}

/**
 * The video as an article: under its title, who made it, the description's
 * lead, and the transcript, a paragraph per ~45 seconds, each opening with
 * its time (`[4:05]`) so a summary can point to moments. Null without a
 * transcript to read.
 */
export function videoArticle(
  details: Pick<VideoDetails, "title" | "author" | "description">,
  segments: readonly TranscriptSegment[],
  lang?: string,
): ExtractedArticle | null {
  const paragraphs = transcriptParagraphs(segments);
  if (paragraphs.length === 0) {
    return null;
  }
  const blocks: string[] = [];
  if (details.author.length > 0) {
    blocks.push(`A video by ${details.author}.`);
  }
  const lead = descriptionLead(details.description);
  if (lead.length > 0) {
    blocks.push(`From the description: ${lead}`);
  }
  blocks.push("Transcript");
  for (const paragraph of paragraphs) {
    blocks.push(`[${formatTimestamp(paragraph.startMs)}] ${paragraph.text}`);
  }
  const article: ExtractedArticle = { title: details.title, text: blocks.join("\n\n"), timestamped: true };
  if (lang !== undefined && lang.length > 0) {
    article.lang = lang;
  }
  return article;
}
