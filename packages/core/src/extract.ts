// Heuristic readability-style extraction. Works on any standard Document,
// including linkedom documents in tests; never touches browser extension APIs.

import type { ExtractedArticle } from "./index";

/** Non-content elements removed before chrome container stripping (keeps <header> until after so h1/heading guards work). */
const PRE_CHROME_JUNK_SELECTOR = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "embed",
  "form",
  "button",
  "input",
  "select",
  "textarea",
  "nav",
  "footer",
  "aside",
  "dialog",
  "[hidden]",
  '[aria-hidden="true"]',
  '[aria-modal="true"]',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="search"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="toolbar"]',
].join(",");

/** Same as PRE_CHROME_JUNK_SELECTOR without [aria-hidden="true"], for pages where a modal hides the main app wrapper. */
const PRE_CHROME_JUNK_WITHOUT_ARIA_HIDDEN_SELECTOR = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "embed",
  "form",
  "button",
  "input",
  "select",
  "textarea",
  "nav",
  "footer",
  "aside",
  "dialog",
  "[hidden]",
  '[aria-modal="true"]',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="search"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="toolbar"]',
].join(",");

/** Full junk selector including <header>, used for root length measurement and visibility filtering. */
const JUNK_SELECTOR = `${PRE_CHROME_JUNK_SELECTOR},header`;

/** Non-modal junk ancestors that always disqualify a candidate root even during modal-hidden fallback. */
const HARD_JUNK_ANCESTOR_SELECTOR = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "nav",
  "header",
  "footer",
  "aside",
  "[hidden]",
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
].join(",");

const MODAL_OVERLAY_SELECTOR = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

/** Leaf semantic block elements whose text is emitted directly. */
const LEAF_BLOCK_TAGS = new Set(["P", "H2", "H3", "H4", "H5", "H6", "PRE"]);

/** Container semantic blocks that may wrap nested blocks, lists, or tables. */
const CONTAINER_BLOCK_TAGS = new Set(["BLOCKQUOTE", "LI", "DD", "DT", "FIGCAPTION"]);

const NESTED_BLOCK_SELECTOR = "p, li, h2, h3, h4, h5, h6, blockquote, pre, dt, dd, figcaption, table, ul, ol, dl";

/** Container elements that may hold inline non-article chrome inside a content root. */
const CHROME_CONTAINER_TAGS = new Set(["DIV", "SECTION", "UL", "OL", "DL", "FIGURE", "ARTICLE"]);

/** Block or structural descendants that disqualify a div from being a leaf prose block. */
const CONTAINER_OR_BLOCK_SELECTOR = [
  "div",
  "section",
  "article",
  "main",
  "aside",
  "nav",
  "header",
  "footer",
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "dt",
  "dd",
  "figcaption",
  "table",
  "ul",
  "ol",
  "dl",
  "figure",
].join(",");

const TABLE_CELL_SEMANTIC_BLOCK_SELECTOR = "p, ul, ol, blockquote, pre";

/** Block-boundary tags used when extracting spaced text from a table cell, block, or prose div. */
const INLINE_BREAK_TAGS = new Set([
  "BR",
  "P",
  "DIV",
  "LI",
  "UL",
  "OL",
  "BLOCKQUOTE",
  "PRE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "DT",
  "DD",
  "TR",
]);

/** Layout/state modifier tokens on wrappers (e.g. has-sidebar, comments-open) are not chrome themselves. */
const MODIFIER_TOKEN_RE =
  /^(?:has|with|no|without|allow|enable|disable|show|hide)-|(?:-open|-closed|-enabled|-disabled|-count|-toggle)$/;

/** CMS taxonomy/status tokens (WordPress, Ghost) on real posts (e.g. tag-trending, category-sponsored). */
const TAXONOMY_TOKEN_RE = /^(?:tag-(?!cloud$|list$)|category-|format-|type-|status-)|^post-\d+$/;

/** Explicit multi-column layout wrappers containing a sidebar, not sidebars or directional sidebar wrappers themselves. */
const LAYOUT_WRAPPER_TOKEN_RE =
  /(?:^|-)(?:content|body|layout|grid)-sidebar-(?:wrap(?:per)?|container)$|(?:^|-)sidebar-(?:layout|grid)$|(?:^|-)(?:with|and)-sidebar(?:-|$)/;

/** Normalized class/id tokens identifying unconditional non-article chrome containers (never match carousel alone). */
const CHROME_TOKEN_RE =
  /(?:^|-)(?:newsletter-(?:box|signup|sign-up|cta|card|banner|form|pitch|widget|promo|embed|callout|subscribe)|signup|sign-up|subscribe-(?:box|banner|cta|card|form|widget)|subscription-(?:box|banner|pitch|wall)|promo|promotional|sponsored|advert|advertisement|ad-slot|ad-unit|ad-container|ad-banner|disqus|utterances|giscus|related-(?:posts?|articles?|stories|links?|content|products?|items?|reading)|more-from|read-next|further-reading|recirculation|recommended-(?:posts?|articles?|stories|reading|products?)|trending|most-read|most-popular|popular-posts|also-bought|also-read|cross-sell|crosssell|upsell|up-sell|regwall|meter-wall|metered-paywall|subscriber-wall|cookie-(?:banner|notice|consent|bar|popup|modal|dialog|wall|settings)|consent-(?:banner|modal|box|dialog)|gdpr-(?:banner|modal|box)|cmp-(?:box|banner|modal)|privacy-(?:banner|modal)|sidebar|side-bar|right-rail|left-rail|widget-area|sidebar-widget|footer-widget|share-(?:bar|buttons|links|tools|widget)|social-(?:share|links|buttons)|breadcrumbs?|tag-cloud|masthead)(?:-|$)/;

/** Comment container tokens (avoids false positives on docs anchors like comments-syntax or inline-comments). */
const COMMENT_TOKEN_RE =
  /^(?:comments?|comment-(?:list|section|thread|area|box|wrapper|body|item|card|form|respond|block|container|feed|tree)|(?:reader|post|article|user|page|blog)-comments?|comments-(?:list|section|thread|area|box|wrapper|block|container|feed))$/;

/** Carousel token evaluated separately so compound tokens like cross-sell-carousel strip unconditionally. */
const CAROUSEL_TOKEN_RE = /(?:^|-)carousel(?:-|$)/;

/** Tokens that identify chrome when they don't carry long article prose (protects report Recommendations, Related Work, unlocked paywall bodies, newsletter articles). */
const PROSE_GUARDED_CHROME_TOKEN_RE =
  /^(?:newsletter|paywall|paywall-(?:box|banner|pitch|gate|modal|prompt|overlay|cta|card)|related|recommendations?)$/;

/** Short metadata tokens (e.g. forum author stats, forum signatures) stripped only when brief, non-prose, and non-code. */
const SHORT_CHROME_TOKEN_RE =
  /^(?:(?:post|user|member|forum)-)?signature$|(?:^|-)(?:author|author-bio|author-info|author-card|byline)(?:-|$)/;

/** Unconditional ARIA labels identifying chrome regions. */
const UNCONDITIONAL_ARIA_LABEL_RE =
  /\b(?:cookie\s+(?:banner|notice|consent|settings|preferences|choices)|privacy\s+choices|consent\s+(?:banner|dialog|modal)|share\s+(?:this|article|post|story|buttons|links|tools)|breadcrumbs?|advertisement|sponsored(?:\s+content)?|sidebar|reader\s+comments?|leave\s+a\s+comment|customers\s+also\s+bought)\b/i;

/** Phrase-specific ARIA labels stripped only when the region does not contain long prose. */
const PROSE_GUARDED_ARIA_LABEL_RE =
  /^(?:newsletter|subscribe|sign\s+up|related\s+(?:stories|articles|posts|links|products|content)|recommended(?:\s+(?:stories|articles|posts|for\s+you))?)$/i;

/** Leading headings that identify reader comments even with obfuscated classes. */
const COMMENTS_HEADING_RE = /^(?:\d+\s+comments?|reader\s+comments?|leave\s+a\s+comment|post\s+a\s+comment)$/i;

/** Leading headings that identify recirculation or cross-sell lists (only stripped without long prose). */
const RECIRCULATION_HEADING_RE =
  /^(?:more\s+(?:from\b|stories$|articles$)|related(?:\s+(?:stories|articles|posts|links|reading|content))?$|recommended(?:\s+(?:for\s+you|stories|articles|reading))?$|further\s+reading$|read\s+next$|up\s+next$|trending(?:\s+now)?$|most\s+(?:read|popular)$|you\s+(?:may|might)\s+also\s+like\b|customers\s+also\s+(?:bought|viewed)\b|frequently\s+bought\s+together\b|similar\s+(?:items|products)\b)/i;

/** Leading headings that identify inline newsletter/signup pitches (only stripped when brief). */
const SIGNUP_HEADING_RE =
  /^(?:sign\s+up\s+for\b.*\b(?:newsletter|briefing|digest|updates|emails?)\b|subscribe\s+to\b.*\b(?:newsletter|briefing|digest|updates|emails?)\b|get\s+(?:the|our)\b.*\b(?:newsletter|briefing|digest)\b|join\s+our\s+newsletter\b)/i;

/** Paywall/subscription gate copy inside a small inline box. */
const PAYWALL_COPY_RE =
  /\b(?:reached\s+your\s+limit\s+of\s+free|free\s+(?:articles|stories)\s+(?:remaining|left|this\s+month)|subscribe\s+(?:today|now)\s+for\s+unlimited\s+access|already\s+a\s+subscriber\??\s*sign\s+in|sign\s+in\s+to\s+(?:keep|continue)\s+reading|create\s+a\s+free\s+account\s+to\s+(?:keep|continue)\s+reading)\b/i;

/** Subscription/CTA phrases that can appear in sibling paragraphs of a split paywall box (avoids bare calendar/prose words). */
const PAYWALL_CTA_RE =
  /(?:\b(?:subscrib\w*|sign\s+in|log\s+in|membership|free\s+trial|free\s+(?:stories|articles)|unlimited\s+access|create\s+(?:a\s+free\s+|an\s+)?account|continue\s+reading|keep\s+reading|join\s+today|full\s+(?:access|archive)|support\s+independent\s+(?:journalism|reporting))\b|(?:£|\$|€)\s*\d+(?:\.\d{2})?\s*(?:\/|per\s+)(?:mo|month|yr|year|week)\b)/i;

const PROSE_PUNCTUATION_RE = /[.!?。！？:]/;
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** A root must carry at least this much text to be chosen over the fallback. */
const MIN_ROOT_CHARS = 400;

/** Each peer <article> on a multi-article page must carry at least this much text. */
const MIN_PEER_ARTICLE_CHARS = 200;

/** A single <article> at least this many times longer than the next peer is treated as the primary story. */
const PRIMARY_ARTICLE_DOMINANCE_RATIO = 3;

/** Below this much body text the page is not worth summarizing. */
const MIN_ARTICLE_CHARS = 200;

/** Size ceilings for heuristic chrome blocks so long prose sections are never removed. */
const MAX_SHORT_CHROME_CHARS = 300;
const MAX_SIGNUP_BOX_CHARS = 450;
const MAX_PAYWALL_BOX_CHARS = 600;
const LONG_PROSE_CHARS = 150;
const MIN_NON_PAYWALL_PROSE_CHARS = 30;
const MAX_LINK_DOMINATED_NON_LINK_CHARS = 80;
const MAX_TABLE_SPAN = 20;

export function extractArticle(doc: Document): ExtractedArticle | null {
  const body = doc.body ?? null;
  if (!body) {
    return null;
  }

  // Pass 1: try visible landmarks/articles first, then visible body fallback.
  const visibleRoot = pickRootInScope(doc, body, false) ?? body;
  let extracted = extractFromRoot(doc, visibleRoot, PRE_CHROME_JUNK_SELECTOR);

  // Pass 2: only when visible extraction yielded nothing and an open modal overlay is present
  // (react-modal/MUI aria-hidden="true" app wrapper, or an SPA story inside an open dialog),
  // retry with modal-hidden/dialog root candidates and then body without stripping aria-hidden.
  if (!extracted && hasOpenModalOverlay(doc)) {
    const modalRoot = pickRootInScope(doc, body, true);
    if (modalRoot) {
      extracted = extractFromRoot(doc, modalRoot, PRE_CHROME_JUNK_SELECTOR);
    }
    if (!extracted && body.querySelector('[aria-hidden="true"]')) {
      extracted = extractFromRoot(doc, body, PRE_CHROME_JUNK_WITHOUT_ARIA_HIDDEN_SELECTOR);
    }
  }

  if (!extracted) {
    return null;
  }

  const article: ExtractedArticle = { title: extracted.title, text: extracted.text };
  const lang = doc.documentElement.getAttribute("lang");
  if (lang) {
    article.lang = lang;
  }
  return article;
}

function extractFromRoot(
  doc: Document,
  root: Element,
  preChromeJunkSelector: string,
): { title: string; text: string } | null {
  const clone = root.cloneNode(true) as Element;
  for (const junk of [...clone.querySelectorAll(preChromeJunkSelector)]) {
    junk.remove();
  }
  stripChromeContainers(clone);

  // Pick title after stripping dialogs/hidden nodes and chrome, but before stripping
  // <header> (which often wraps the article's <h1>).
  const title = pickTitle(doc, clone, preChromeJunkSelector);

  for (const header of [...clone.querySelectorAll("header")]) {
    header.remove();
  }

  let paragraphs = collectBlocks(clone, false, title);
  let text = paragraphs.join("\n\n");

  if (shouldIncludeProseDivs(clone, text, title)) {
    paragraphs = collectBlocks(clone, true, title);
    text = paragraphs.join("\n\n");
  }

  if (text.length < MIN_ARTICLE_CHARS) {
    return null;
  }
  return { title, text };
}

function pickRootInScope(doc: Document, body: Element, allowModalHidden: boolean): Element | null {
  const mainLandmark = findPrimaryLandmark(doc, body, allowModalHidden);
  const articleScope = mainLandmark ?? doc;

  const articles = [...articleScope.querySelectorAll("article")].filter((el) => {
    if (el.parentElement?.closest("article")) {
      return false;
    }
    if (!isCandidateAllowed(el, body, allowModalHidden)) {
      return false;
    }
    return true;
  });

  if (articles.length > 0) {
    const scored = articles
      .map((el) => ({ el, length: cleanedLength(el) }))
      .filter((entry) => entry.length >= MIN_PEER_ARTICLE_CHARS);

    const singleThreshold = allowModalHidden ? MIN_ARTICLE_CHARS : MIN_ROOT_CHARS;
    if (scored.length === 1 && scored[0]!.length >= singleThreshold) {
      return scored[0]!.el;
    }
    if (scored.length >= 2) {
      const primary = pickDominantArticle(scored);
      if (primary) {
        return primary;
      }
      return mainLandmark ?? body;
    }
  }

  return mainLandmark;
}

function pickDominantArticle(scored: readonly { el: Element; length: number }[]): Element | null {
  const withH1 = scored.filter(({ el, length }) => length >= MIN_ARTICLE_CHARS && hasVisibleH1(el));
  if (withH1.length === 1) {
    return withH1[0]!.el;
  }

  const sorted = [...scored].sort((a, b) => b.length - a.length);
  const first = sorted[0]!;
  const second = sorted[1]!;
  if (first.length >= MIN_ROOT_CHARS && first.length >= second.length * PRIMARY_ARTICLE_DOMINANCE_RATIO) {
    return first.el;
  }
  return null;
}

function hasVisibleH1(el: Element): boolean {
  for (const h1 of el.querySelectorAll("h1")) {
    if (h1.matches(PRE_CHROME_JUNK_SELECTOR)) {
      continue;
    }
    let hidden = false;
    let cur = h1.parentElement;
    while (cur && cur !== el) {
      if (cur.matches(PRE_CHROME_JUNK_SELECTOR)) {
        hidden = true;
        break;
      }
      cur = cur.parentElement;
    }
    if (!hidden) {
      return true;
    }
  }
  return false;
}

function findPrimaryLandmark(doc: Document, body: Element, allowModalHidden: boolean): Element | null {
  for (const selector of ['[role="main"]', "main"]) {
    for (const candidate of doc.querySelectorAll(selector)) {
      if (!isCandidateAllowed(candidate, body, allowModalHidden)) {
        continue;
      }
      if (cleanedLength(candidate) >= MIN_ROOT_CHARS) {
        return candidate;
      }
    }
  }
  for (const selector of ['[role="main"]', "main"]) {
    for (const candidate of doc.querySelectorAll(selector)) {
      if (!isCandidateAllowed(candidate, body, allowModalHidden)) {
        continue;
      }
      if (cleanedLength(candidate) >= MIN_ARTICLE_CHARS) {
        return candidate;
      }
    }
  }
  return null;
}

function isClosedModalElement(el: Element): boolean {
  if (el.tagName.toUpperCase() === "DIALOG" && !el.hasAttribute("open")) {
    return true;
  }
  if (el.matches(MODAL_OVERLAY_SELECTOR) && (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true")) {
    return true;
  }
  return false;
}

function hasOpenModalOverlay(doc: Document): boolean {
  for (const modal of doc.querySelectorAll(MODAL_OVERLAY_SELECTOR)) {
    if (isClosedModalElement(modal)) {
      continue;
    }
    if (modal.parentElement?.closest('[hidden], [aria-hidden="true"]')) {
      continue;
    }
    return true;
  }
  return false;
}

function isCandidateAllowed(el: Element, body: Element, allowModalHidden: boolean): boolean {
  const selfJunk = allowModalHidden ? HARD_JUNK_ANCESTOR_SELECTOR : JUNK_SELECTOR;
  if (el.matches(selfJunk) || (allowModalHidden && isClosedModalElement(el))) {
    return false;
  }
  if (isChromeContainer(el, body)) {
    return false;
  }
  let cur = el.parentElement;
  while (cur && cur !== body) {
    if (cur.matches(selfJunk) || (allowModalHidden && isClosedModalElement(cur)) || isChromeContainer(cur, body)) {
      return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

function cleanedLength(el: Element): number {
  const clone = el.cloneNode(true) as Element;
  for (const junk of [...clone.querySelectorAll(JUNK_SELECTOR)]) {
    junk.remove();
  }
  return collapsedLength(clone);
}

function stripChromeContainers(root: Element): void {
  // Walk bottom-up so inline chrome boxes are removed before inspecting their
  // parent wrappers (prevents a leading signup/paywall box from tainting an outer wrapper).
  const candidates = [...root.querySelectorAll("div, section, ul, ol, dl, figure, article")];
  for (let i = candidates.length - 1; i >= 0; i--) {
    const el = candidates[i]!;
    if (!el.parentElement) {
      continue;
    }
    if (isChromeContainer(el, root)) {
      el.remove();
    }
  }
}

function isChromeContainer(el: Element, root: Element): boolean {
  if (el === root || !CHROME_CONTAINER_TAGS.has(el.tagName.toUpperCase())) {
    return false;
  }
  if (el.querySelector("h1")) {
    return false;
  }

  if (isCommentContainer(el)) {
    return true;
  }
  if (hasChromeAttribute(el)) {
    return true;
  }
  if (hasChromeHeading(el)) {
    return true;
  }
  if (isPaywallBox(el, root)) {
    return true;
  }
  return false;
}

function isCommentContainer(el: Element): boolean {
  const ariaLabel = el.getAttribute("aria-label")?.trim();
  if (ariaLabel && /^(?:comments?|reader\s+comments?|leave\s+a\s+comment)$/i.test(ariaLabel)) {
    return true;
  }

  const rawAttrs = `${el.getAttribute("class") ?? ""} ${el.getAttribute("id") ?? ""}`.trim();
  for (const raw of rawAttrs.split(/\s+/)) {
    const token = normalizeToken(raw);
    if (token.length === 0 || MODIFIER_TOKEN_RE.test(token) || TAXONOMY_TOKEN_RE.test(token)) {
      continue;
    }
    if (COMMENT_TOKEN_RE.test(token)) {
      return true;
    }
  }

  return hasLeadingHeadingMatching(el, COMMENTS_HEADING_RE);
}

function hasChromeAttribute(el: Element): boolean {
  const ariaLabel = el.getAttribute("aria-label")?.trim();
  if (ariaLabel) {
    if (UNCONDITIONAL_ARIA_LABEL_RE.test(ariaLabel)) {
      return true;
    }
    if (PROSE_GUARDED_ARIA_LABEL_RE.test(ariaLabel) && !hasLongProse(el)) {
      return true;
    }
  }

  const rawAttrs = `${el.getAttribute("class") ?? ""} ${el.getAttribute("id") ?? ""}`.trim();
  if (rawAttrs.length === 0) {
    return false;
  }

  let matchedCarouselOnly = false;
  let matchedProseGuarded = false;
  let matchedShortChrome = false;
  for (const raw of rawAttrs.split(/\s+/)) {
    const token = normalizeToken(raw);
    if (
      token.length === 0 ||
      MODIFIER_TOKEN_RE.test(token) ||
      TAXONOMY_TOKEN_RE.test(token) ||
      LAYOUT_WRAPPER_TOKEN_RE.test(token)
    ) {
      continue;
    }
    if (CHROME_TOKEN_RE.test(token)) {
      return true;
    }
    if (CAROUSEL_TOKEN_RE.test(token)) {
      matchedCarouselOnly = true;
    }
    if (PROSE_GUARDED_CHROME_TOKEN_RE.test(token)) {
      matchedProseGuarded = true;
    }
    if (SHORT_CHROME_TOKEN_RE.test(token)) {
      matchedShortChrome = true;
    }
  }

  if (matchedCarouselOnly && !el.querySelector("figure figcaption")) {
    return true;
  }

  if (matchedProseGuarded && !hasLongProse(el)) {
    return true;
  }

  if (
    matchedShortChrome &&
    collapsedLength(el) < MAX_SHORT_CHROME_CHARS &&
    !hasLongProse(el) &&
    !el.querySelector("pre, code")
  ) {
    return true;
  }

  return false;
}

function hasChromeHeading(el: Element): boolean {
  if (hasLeadingHeadingMatching(el, RECIRCULATION_HEADING_RE) && !hasLongProse(el)) {
    return true;
  }
  if (hasLeadingHeadingMatching(el, SIGNUP_HEADING_RE) && collapsedLength(el) <= MAX_SIGNUP_BOX_CHARS) {
    return true;
  }
  return false;
}

function hasLeadingHeadingMatching(el: Element, pattern: RegExp): boolean {
  const heading = el.querySelector("h2, h3, h4, h5, h6");
  if (!heading) {
    return false;
  }
  const headingText = collapseWhitespace(heading.textContent ?? "");
  if (headingText.length === 0 || !pattern.test(headingText)) {
    return false;
  }

  const fullText = collapseWhitespace(el.textContent ?? "");
  // Don't strip a heading-only wrapper in isolation; let its parent section match instead.
  if (fullText === headingText || !fullText.startsWith(headingText)) {
    return false;
  }

  // Ensure the heading is either directly owned by `el` or sits inside a leading
  // header/heading-only wrapper (not inside a separate sibling section that has its own body).
  let cur = heading.parentElement;
  while (cur && cur !== el) {
    const tag = cur.tagName.toUpperCase();
    if (tag !== "HEADER" && collapseWhitespace(cur.textContent ?? "") !== headingText) {
      return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

function hasLongProse(el: Element): boolean {
  for (const p of el.querySelectorAll("p")) {
    if (extractSpacedText(p).length >= LONG_PROSE_CHARS) {
      return true;
    }
  }
  for (const li of el.querySelectorAll("li")) {
    const text = extractSpacedText(li);
    if (text.length >= LONG_PROSE_CHARS && !isLinkDominated(li, text)) {
      return true;
    }
  }
  for (const div of el.querySelectorAll("div")) {
    if (div.querySelector(CONTAINER_OR_BLOCK_SELECTOR)) {
      continue;
    }
    const text = extractSpacedText(div);
    if (text.length >= LONG_PROSE_CHARS && !isLinkDominated(div, text)) {
      return true;
    }
  }
  return false;
}

function matchesPaywallBox(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag !== "DIV" && tag !== "SECTION") {
    return false;
  }
  if (el.querySelector("h1") || hasLongProse(el)) {
    return false;
  }
  for (const p of el.querySelectorAll("p")) {
    const pText = extractSpacedText(p);
    if (pText.length >= MIN_NON_PAYWALL_PROSE_CHARS && !PAYWALL_COPY_RE.test(pText) && !PAYWALL_CTA_RE.test(pText)) {
      return false;
    }
  }
  for (const li of el.querySelectorAll("li")) {
    const liText = extractSpacedText(li);
    if (
      liText.length >= MIN_NON_PAYWALL_PROSE_CHARS &&
      !isLinkDominated(li, liText) &&
      !PAYWALL_COPY_RE.test(liText) &&
      !PAYWALL_CTA_RE.test(liText)
    ) {
      return false;
    }
  }
  for (const div of el.querySelectorAll("div")) {
    if (div.querySelector(CONTAINER_OR_BLOCK_SELECTOR)) {
      continue;
    }
    const divText = extractSpacedText(div);
    if (
      divText.length >= MIN_NON_PAYWALL_PROSE_CHARS &&
      !isLinkDominated(div, divText) &&
      !PAYWALL_COPY_RE.test(divText) &&
      !PAYWALL_CTA_RE.test(divText)
    ) {
      return false;
    }
  }
  const text = extractSpacedText(el);
  return text.length > 0 && text.length <= MAX_PAYWALL_BOX_CHARS && PAYWALL_COPY_RE.test(text);
}

function isPaywallBox(el: Element, root: Element): boolean {
  if (!matchesPaywallBox(el)) {
    return false;
  }
  // If an ancestor container (still within root) also qualifies as a brief paywall box,
  // defer removal to that ancestor so split child divs (message + CTA) are removed together.
  let cur = el.parentElement;
  while (cur && cur !== root) {
    if (matchesPaywallBox(cur)) {
      return false;
    }
    cur = cur.parentElement;
  }
  return true;
}

function shouldIncludeProseDivs(root: Element, semanticText: string, title: string): boolean {
  if (semanticText.length < MIN_ARTICLE_CHARS) {
    return true;
  }
  let proseDivChars = 0;
  for (const div of root.querySelectorAll("div")) {
    if (isProseDiv(div, title)) {
      proseDivChars += extractSpacedText(div).length;
    }
  }
  return proseDivChars >= MIN_ARTICLE_CHARS && proseDivChars > semanticText.length * 2;
}

function collectBlocks(root: Element, includeProseDivs: boolean, title: string): string[] {
  const paragraphs: string[] = [];
  const seen = new Set<string>();

  const push = (text: string): void => {
    if (text.length === 0 || seen.has(text)) {
      return;
    }
    seen.add(text);
    paragraphs.push(text);
  };

  const walk = (parent: Element): void => {
    for (const child of parent.children) {
      const tag = child.tagName.toUpperCase();
      if (tag === "TABLE" && isDataTable(child)) {
        push(formatTable(child));
        continue;
      }
      if (tag === "TD" || tag === "TH") {
        if (child.querySelector(NESTED_BLOCK_SELECTOR)) {
          walkContainerBlock(child, push, walk);
        } else {
          push(extractSpacedText(child));
        }
        continue;
      }
      if (LEAF_BLOCK_TAGS.has(tag)) {
        push(tag === "PRE" ? collapseWhitespace(child.textContent ?? "") : extractSpacedText(child));
        continue;
      }
      if (CONTAINER_BLOCK_TAGS.has(tag)) {
        if (child.querySelector(NESTED_BLOCK_SELECTOR)) {
          walkContainerBlock(child, push, walk);
        } else {
          push(extractSpacedText(child));
        }
        continue;
      }
      if (includeProseDivs && tag === "DIV" && isProseDiv(child, title)) {
        push(extractSpacedText(child));
        continue;
      }
      walk(child);
    }
  };

  walk(root);
  return paragraphs;
}

function walkContainerBlock(container: Element, push: (text: string) => void, walk: (parent: Element) => void): void {
  let inlineBuffer = "";
  const flushInline = (): void => {
    const text = collapseWhitespace(inlineBuffer);
    if (text.length > 0) {
      push(text);
    }
    inlineBuffer = "";
  };

  for (const node of [...container.childNodes]) {
    if (node.nodeType === 3) {
      inlineBuffer += node.textContent ?? "";
      continue;
    }
    if (node.nodeType !== 1) {
      continue;
    }
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (
      tag === "TABLE" ||
      tag === "UL" ||
      tag === "OL" ||
      tag === "DL" ||
      LEAF_BLOCK_TAGS.has(tag) ||
      CONTAINER_BLOCK_TAGS.has(tag) ||
      el.querySelector(NESTED_BLOCK_SELECTOR)
    ) {
      flushInline();
      if (tag === "TABLE" && isDataTable(el)) {
        push(formatTable(el));
      } else if (LEAF_BLOCK_TAGS.has(tag)) {
        push(tag === "PRE" ? collapseWhitespace(el.textContent ?? "") : extractSpacedText(el));
      } else if (tag === "TABLE" || tag === "UL" || tag === "OL" || tag === "DL") {
        walk(el);
      } else if (CONTAINER_BLOCK_TAGS.has(tag) && !el.querySelector(NESTED_BLOCK_SELECTOR)) {
        push(extractSpacedText(el));
      } else {
        walkContainerBlock(el, push, walk);
      }
    } else if (INLINE_BREAK_TAGS.has(tag)) {
      inlineBuffer += ` ${collectSpacedTextRaw(el)} `;
    } else {
      inlineBuffer += collectSpacedTextRaw(el);
    }
  }
  flushInline();
}

function isDataTable(table: Element): boolean {
  const role = table.getAttribute("role")?.toLowerCase();
  if (role === "presentation" || role === "none") {
    return false;
  }
  if (table.querySelector("table")) {
    return false;
  }

  const rows = [...table.querySelectorAll("tr")];
  if (rows.length === 0) {
    return false;
  }

  const hasExplicitStructure = Boolean(table.querySelector("thead, caption"));
  let hasHeader = hasExplicitStructure;
  let maxCols = 0;
  let maxSemanticBlocksPerCell = 0;
  for (const row of rows) {
    const cells = [...row.children].filter((c) => {
      const tag = c.tagName.toUpperCase();
      return tag === "TD" || tag === "TH";
    });
    if (cells.length > maxCols) {
      maxCols = cells.length;
    }
    for (const cell of cells) {
      const isHeaderCell = cell.tagName.toUpperCase() === "TH";
      if (isHeaderCell) {
        hasHeader = true;
      }
      if (cell.querySelector("h1")) {
        return false;
      }
      if (!isHeaderCell && !hasExplicitStructure && cell.querySelector("h2, h3, h4, h5, h6")) {
        return false;
      }
      const blockCount = cell.querySelectorAll(TABLE_CELL_SEMANTIC_BLOCK_SELECTOR).length;
      if (blockCount > maxSemanticBlocksPerCell) {
        maxSemanticBlocksPerCell = blockCount;
      }
    }
  }

  const blockLimit = hasHeader ? 4 : 3;
  if (maxSemanticBlocksPerCell >= blockLimit) {
    return false;
  }
  return maxCols >= 2 || hasHeader;
}

function parseTableSpan(cell: Element, attr: "colspan" | "rowspan"): number {
  const raw = Number.parseInt(cell.getAttribute(attr) ?? "1", 10);
  if (!Number.isFinite(raw) || raw < 1) {
    return 1;
  }
  return Math.min(raw, MAX_TABLE_SPAN);
}

function formatTable(table: Element): string {
  const lines: string[] = [];
  const caption = collapseWhitespace(table.querySelector("caption")?.textContent ?? "");
  if (caption.length > 0) {
    lines.push(caption);
  }

  const rows = [...table.querySelectorAll("tr")];
  const grid: string[][] = Array.from({ length: rows.length }, () => []);
  const occupied: boolean[][] = Array.from({ length: rows.length }, () => []);

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const cells = [...row.children].filter((c) => {
      const tag = c.tagName.toUpperCase();
      return tag === "TD" || tag === "TH";
    });
    let col = 0;
    for (const cell of cells) {
      while (occupied[r]![col]) {
        col++;
      }
      const text = extractSpacedText(cell);
      const colSpan = parseTableSpan(cell, "colspan");
      const rowSpan = parseTableSpan(cell, "rowspan");
      const maxRow = Math.min(rows.length, r + rowSpan);
      for (let rr = r; rr < maxRow; rr++) {
        for (let cc = col; cc < col + colSpan; cc++) {
          occupied[rr]![cc] = true;
          grid[rr]![cc] = text;
        }
      }
      col += colSpan;
    }
  }

  for (const rowCells of grid) {
    if (rowCells.length === 0) {
      continue;
    }
    const normalized = Array.from({ length: rowCells.length }, (_, idx) => rowCells[idx] ?? "");
    if (normalized.some((c) => c.length > 0)) {
      lines.push(normalized.join(" | ").replace(/\s{2,}/g, " ").trim());
    }
  }
  return lines.join("\n");
}

function collectSpacedTextRaw(root: Element): string {
  const parts: string[] = [];
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      parts.push(node.textContent ?? "");
      return;
    }
    if (node.nodeType !== 1) {
      return;
    }
    const el = node as Element;
    const isBreak = INLINE_BREAK_TAGS.has(el.tagName.toUpperCase());
    if (isBreak) {
      parts.push(" ");
    }
    for (const child of el.childNodes) {
      visit(child);
    }
    if (isBreak) {
      parts.push(" ");
    }
  };
  for (const child of root.childNodes) {
    visit(child);
  }
  return parts.join("");
}

function extractSpacedText(root: Element): string {
  return collapseWhitespace(collectSpacedTextRaw(root));
}

function isProseDiv(el: Element, title: string): boolean {
  if (el.querySelector(CONTAINER_OR_BLOCK_SELECTOR)) {
    return false;
  }
  const text = extractSpacedText(el);
  if (text.length === 0 || text === title) {
    return false;
  }
  if (isLinkDominated(el, text)) {
    return false;
  }
  if (text.length >= 60) {
    return true;
  }
  return (
    text.length >= 25 &&
    PROSE_PUNCTUATION_RE.test(text) &&
    (CJK_RE.test(text) || text.split(/\s+/).length >= 5)
  );
}

function isLinkDominated(el: Element, fullText: string): boolean {
  const links = el.querySelectorAll("a");
  if (links.length === 0) {
    return false;
  }
  let linkChars = 0;
  for (const link of links) {
    linkChars += collapseWhitespace(link.textContent ?? "").length;
  }
  const nonLinkChars = fullText.length - linkChars;
  return linkChars / fullText.length > 0.6 && nonLinkChars < MAX_LINK_DOMINATED_NON_LINK_CHARS;
}

function pickTitle(doc: Document, cleanRoot: Element, junkSelector: string): string {
  const og = doc.querySelector('meta[property="og:title"]')?.getAttribute("content");
  if (og && og.trim().length > 0) {
    return collapseWhitespace(og);
  }
  const rootH1 = cleanRoot.querySelector("h1")?.textContent;
  if (rootH1 && rootH1.trim().length > 0) {
    return collapseWhitespace(rootH1);
  }
  for (const h1 of doc.querySelectorAll("h1")) {
    if (h1.matches(junkSelector) || h1.parentElement?.closest(junkSelector)) {
      continue;
    }
    const text = h1.textContent;
    if (text && text.trim().length > 0) {
      return collapseWhitespace(text);
    }
  }
  return collapseWhitespace(doc.title ?? "");
}

function normalizeToken(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/_+/g, "-");
}

function collapsedLength(el: Element): number {
  return collapseWhitespace(el.textContent ?? "").length;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
