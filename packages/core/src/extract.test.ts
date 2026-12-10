import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { extractArticle } from "./extract";

function loadFixture(name: string): Document {
  const file = new URL(`../../../fixtures/${name}`, import.meta.url);
  const { document } = parseHTML(readFileSync(file, "utf8"));
  return document as unknown as Document;
}

function parseDoc(html: string): Document {
  const { document } = parseHTML(html);
  return document as unknown as Document;
}

describe("extractArticle", () => {
  it("extracts the article body from a page with an <article> element", () => {
    const article = extractArticle(loadFixture("article.html"));
    expect(article).not.toBeNull();
    expect(article?.title).toBe("The History of Timekeeping");
    expect(article?.lang).toBe("en");
    expect(article?.text).toContain("Humans have measured time for millennia");
    expect(article?.text).toContain("atomic clocks now define the second itself");
  });

  it("strips navigation, promos, related links, and the footer", () => {
    const article = extractArticle(loadFixture("article.html"));
    expect(article?.text).not.toContain("Subscribe");
    expect(article?.text).not.toContain("newsletter");
    expect(article?.text).not.toContain("Related stories");
    expect(article?.text).not.toContain("All rights reserved");
  });

  it("separates paragraphs with blank lines", () => {
    const article = extractArticle(loadFixture("article.html"));
    const paragraphs = article?.text.split("\n\n") ?? [];
    expect(paragraphs.length).toBeGreaterThanOrEqual(3);
    for (const paragraph of paragraphs) {
      expect(paragraph).not.toMatch(/\s{2,}/);
    }
  });

  it("falls back to <body> when the page has no article or main landmark", () => {
    const article = extractArticle(loadFixture("bare.html"));
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Kaffeekultur - Beispielblog");
    expect(article?.lang).toBe("de");
    expect(article?.text).toContain("Kaffee kam im siebzehnten Jahrhundert nach Europa");
    expect(article?.text).not.toContain("Archiv");
    expect(article?.text).not.toContain("Impressum");
    expect(article?.text).not.toContain("Entwurfstext");
  });

  it("returns null when there is not enough body text", () => {
    expect(extractArticle(parseDoc("<html><body><p>Too short.</p></body></html>"))).toBeNull();
  });

  it("strips inline chrome (signup, paywall, related links, comments, sidebar, consent dialog) without breaking modifier-classed wrappers", () => {
    const article = extractArticle(loadFixture("inline-chrome.html"));
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Restoring the Old Canal Lock");
    expect(article?.text).toContain("rebuilding the timber gates");
    expect(article?.text).toContain("masons' marks carved into the sill stones in 1842");
    expect(article?.text).toContain("reopen to narrowboats in May");

    expect(article?.text).not.toContain("weekly canal briefing");
    expect(article?.text).not.toContain("limit of free stories");
    expect(article?.text).not.toContain("More from Heritage");
    expect(article?.text).not.toContain("Footbridge timber");
    expect(article?.text).not.toContain("8 comments");
    expect(article?.text).not.toContain("swimming near that lock");
    expect(article?.text).not.toContain("April (3)");
    expect(article?.text).not.toContain("We value your privacy");
  });

  it("formats data tables cleanly while descending through presentation layout tables", () => {
    const article = extractArticle(loadFixture("docs-table.html"));
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Cache Eviction Reference");
    expect(article?.text).toContain("stores compiled assets on disk");
    expect(article?.text).toContain("Eviction policies");
    expect(article?.text).toContain("Policy | Default | Behaviour");
    expect(article?.text).toContain("lru | yes | Drops least recently read entries. Best for steady traffic.");
    expect(article?.text).toContain("fifo | no | Drops the oldest written entries first.");
  });

  it("extracts prose from div-only SPAs while dropping kickers, link navs, and title duplicates", () => {
    const article = extractArticle(loadFixture("div-spa.html"));
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Listening for Bats at Dusk");
    expect(article?.text).toContain("handheld ultrasonic detector");
    expect(article?.text).toContain("Warm still evenings bring the heaviest traffic");
    expect(article?.text).toContain("county mammal atlas");

    expect(article?.text).not.toContain("Field log");
    expect(article?.text).not.toContain("Home Wildlife About");
    expect(article?.text).not.toContain("Listening for Bats at Dusk");
  });

  it("extracts all stories on multi-article pages while dropping inline sidebars", () => {
    const article = extractArticle(loadFixture("multi-article.html"));
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Harbour Dispatch - Daily Digest");
    expect(article?.text).toContain("brass frame and prisms of the headland lighthouse");
    expect(article?.text).toContain("logged twelve kelp species");
    expect(article?.text).toContain("salt-corroded switchgear on the community slipway winch");
    expect(article?.text).not.toContain("Force 4 south-westerly");
  });

  it("picks the single primary article when related teaser cards also use <article>", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Primary</title></head><body>
      <main>
        <article>
          <h1>Main Story Title</h1>
          <p>The primary story runs for several hundred characters so it clearly qualifies as the main content of this page and should be selected on its own.</p>
          <p>Additional detail confirms how the engineers repaired the bridge abutments after the winter storm washed away part of the bank and weakened the approach ramp.</p>
          <p>Inspectors reopened the crossing to cyclists and pedestrians on Thursday morning following load tests across both spans.</p>
        </article>
        <div class="related-stories">
          <h2>Related stories</h2>
          <article><p>First related teaser with enough text to pass the peer article threshold if it were not inside a related container on the page.</p><p>More teaser text for the first card so its length exceeds two hundred characters.</p></article>
          <article><p>Second related teaser with enough text to pass the peer article threshold if it were not inside a related container on the page.</p><p>More teaser text for the second card so its length exceeds two hundred characters.</p></article>
        </div>
      </main>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Main Story Title");
    expect(article?.text).toContain("repaired the bridge abutments");
    expect(article?.text).not.toContain("First related teaser");
    expect(article?.text).not.toContain("Second related teaser");
  });

  it("extracts multi-article feeds without a <main> landmark while stripping nav and footer", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Community Feed</title></head><body>
      <nav><a href="/">Top nav</a></nav>
      <article>
        <h2>First Post</h2>
        <p>Community gardeners finished building six raised cedar beds behind the library this weekend and filled them with compost delivered from the municipal yard.</p>
        <p>Seedlings will be planted out once night temperatures stay reliably above freezing.</p>
      </article>
      <article>
        <h2>Second Post</h2>
        <p>The neighbourhood tool library added two cordless drills, a tile cutter, and a folding extension ladder after its spring fundraiser exceeded its target.</p>
        <p>Members can reserve items online up to seven days ahead of pickup.</p>
      </article>
      <footer>Site footer notice</footer>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("six raised cedar beds");
    expect(article?.text).toContain("neighbourhood tool library");
    expect(article?.text).not.toContain("Top nav");
    expect(article?.text).not.toContain("Site footer notice");
  });

  it("strips obfuscated-class chrome using structural heading and paywall signals", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Heat Pumps</title></head><body>
      <article>
        <h1>District Heat Pumps Expand</h1>
        <div class="css-x1">
          <div class="css-a1">
            <h3>Get our morning briefing</h3>
            <p>Join thousands of readers for daily local updates in your inbox.</p>
          </div>
          <p>A district heating network on the riverside will connect four hundred flats to a shared water-source heat pump before winter begins.</p>
          <p>Engineers say drawing low-grade warmth from the river cuts peak winter electricity demand compared with individual resistive heaters.</p>
          <div class="css-b2">
            <p>You have reached your limit of free articles this month.</p>
            <p>Already a subscriber? Sign in to keep reading.</p>
          </div>
          <div class="css-c3">
            <h2>More from Energy</h2>
            <ul>
              <li><a href="/1">Solar canopy approved for bus depot</a></li>
              <li><a href="/2">Battery storage opens near substation</a></li>
            </ul>
          </div>
          <div class="css-d4">
            <h2>14 comments</h2>
            <p>Great news for residents along the quay.</p>
          </div>
        </div>
      </article>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("connect four hundred flats");
    expect(article?.text).toContain("drawing low-grade warmth");
    expect(article?.text).not.toContain("morning briefing");
    expect(article?.text).not.toContain("limit of free articles");
    expect(article?.text).not.toContain("More from Energy");
    expect(article?.text).not.toContain("Solar canopy approved");
    expect(article?.text).not.toContain("14 comments");
    expect(article?.text).not.toContain("Great news for residents");
  });

  it("preserves legitimate content sections whose headings or classes resemble chrome words", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Technical Guide</title></head><body>
      <article>
        <h1>Reliable Event Queues and Cookie Recipes</h1>
        <section id="related-work">
          <h2>Related work</h2>
          <p>Earlier distributed queue designs relied on polling loops that saturated storage servers during traffic spikes and introduced unpredictable tail latency for consumers across regions.</p>
        </section>
        <section id="comments-syntax">
          <h2>Comments</h2>
          <p>Configuration files support hash-prefixed inline comments so operators can document why a specific retry threshold or backoff cap was selected during incident reviews.</p>
        </section>
        <section id="subscribe-api">
          <h2>Subscribe to events</h2>
          <p>Call client.subscribe with a topic pattern and an acknowledgement handler to receive ordered delivery of events from the broker without losing messages across reconnects.</p>
        </section>
        <div class="cookie-recipe">
          <p>Cream the butter and brown sugar together before folding in the oats and toasted hazelnuts so the dough holds its shape on the baking tray.</p>
        </div>
        <section id="market-share">
          <p>Regional cooperatives increased their market share by four percentage points after opening shared cold-storage depots near the rail line.</p>
        </section>
      </article>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("Earlier distributed queue designs");
    expect(article?.text).toContain("hash-prefixed inline comments");
    expect(article?.text).toContain("Call client.subscribe");
    expect(article?.text).toContain("Cream the butter and brown sugar");
    expect(article?.text).toContain("increased their market share");
  });

  it("preserves product reviews and captioned photo carousels while stripping cross-sell carousels", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Camp Stove</title></head><body>
      <main>
        <h1>Trailhead Folding Camp Stove</h1>
        <p>A titanium folding stove weighing ninety grams that boils half a litre of water in three minutes even in a stiff coastal breeze.</p>
        <div class="carousel">
          <figure>
            <img src="stove.jpg" alt="" />
            <figcaption>The folding pot supports lock flat inside a small mesh pouch for packing.</figcaption>
          </figure>
        </div>
        <section class="reviews">
          <h2>Reviews</h2>
          <p>Used it for ten nights on the ridge trail and the igniter worked on the first click every morning.</p>
        </section>
        <div class="carousel">
          <h2>Customers also bought</h2>
          <ul>
            <li>Fuel Canister Stabiliser Stand</li>
            <li>Ultralight Titanium Mug</li>
          </ul>
        </div>
      </main>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("titanium folding stove");
    expect(article?.text).toContain("folding pot supports lock flat");
    expect(article?.text).toContain("Used it for ten nights");
    expect(article?.text).not.toContain("Customers also bought");
    expect(article?.text).not.toContain("Fuel Canister Stabiliser Stand");
  });

  it("descends into 2-column nested layout tables instead of flattening them as data tables", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Legacy Page</title></head><body>
      <table>
        <tr>
          <td>
            <table><tr><td><p>First legacy paragraph wrapped inside a nested table layout used by older publishing tools to arrange columns on screen.</p></td></tr></table>
            <p>Second legacy paragraph that continues the explanation of why archival technical notes are still published in table-based templates today.</p>
          </td>
          <td><p>Side column note with additional context.</p></td>
        </tr>
      </table>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("First legacy paragraph");
    expect(article?.text).toContain("Second legacy paragraph");
    expect(article?.text).toContain("Side column note");
    expect(article?.text).not.toContain("|");
  });

  it("strips brief forum author metadata and signatures even in div-only layouts", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Div Forum Thread</title></head><body>
      <main>
        <h1>Repairing a Sticky Drawer</h1>
        <div class="post">
          <div class="author"><span>joiner42</span><div class="stats">Posts: 890 · Joined 2018</div></div>
          <div class="message">Rubbing a plain paraffin candle along the oak runners usually frees a swollen summer drawer without planing away too much wood from the sides.</div>
          <div class="signature">Measure twice, cut once, plane gently.</div>
        </div>
        <div class="post">
          <div class="author"><span>oakbench</span><div class="stats">Posts: 120 · Joined 2022</div></div>
          <div class="message">That worked immediately after I brushed the old dust out of the grooves first. The drawer now glides cleanly with one hand even in humid weather.</div>
          <div class="signature">Weekend woodworker in Bristol.</div>
        </div>
      </main>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("Rubbing a plain paraffin candle");
    expect(article?.text).toContain("glides cleanly with one hand");
    expect(article?.text).not.toContain("Posts: 890");
    expect(article?.text).not.toContain("Measure twice, cut once");
    expect(article?.text).not.toContain("Weekend woodworker");
  });

  it("preserves articles inside inert modal backdrops while stripping dialog overlays and ARIA UI chrome", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Accessible Modal</title></head><body>
      <div id="__next" inert>
        <div role="search"><p>Search the archive</p></div>
        <div role="menubar"><p>File Edit View</p></div>
        <div role="menu"><p>Save Print Export</p></div>
        <div role="toolbar"><p>Bold Italic Underline</p></div>
        <article>
          <h1>Orchard Grafting Notes</h1>
          <p>Bench grafting dormant apple scions onto dwarfing rootstock in late winter gives high take rates when the union is sealed tightly with grafting wax and stored cool until spring planting.</p>
          <p>Label every bundle with aluminium tags rather than ink, because winter rain erases felt-tip markings before the buds break in April.</p>
        </article>
      </div>
      <div role="alertdialog" aria-modal="true"><p>Session notice: accept cookies to continue.</p></div>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Orchard Grafting Notes");
    expect(article?.text).toContain("Bench grafting dormant apple scions");
    expect(article?.text).not.toContain("Search the archive");
    expect(article?.text).not.toContain("File Edit View");
    expect(article?.text).not.toContain("Save Print Export");
    expect(article?.text).not.toContain("Bold Italic Underline");
    expect(article?.text).not.toContain("Session notice");
  });

  it("keeps content-sidebar wrappers, newsletter/paywall bodies, report recommendations, and descriptive aria-labels", () => {
    const layoutDoc = parseDoc(`<!doctype html><html lang="en"><head><title>Canal</title></head><body>
      <main>
        <header><h1>Canal Lock</h1></header>
        <div class="content-sidebar-wrap">
          <div class="post">
            <p>Volunteers spent two winters rebuilding the oak gates of the nineteenth-century canal lock at Millford, replacing timber beams that had rotted below the waterline.</p>
            <p>The restored lock reopens to narrowboats in May once the lime mortar has cured and the upper pound reaches normal depth.</p>
          </div>
          <div class="sidebar"><h3>Archive</h3><ul><li>May (2)</li></ul></div>
        </div>
      </main>
    </body></html>`);

    const layoutArticle = extractArticle(layoutDoc);
    expect(layoutArticle).not.toBeNull();
    expect(layoutArticle?.text).toContain("rebuilding the oak gates");
    expect(layoutArticle?.text).not.toContain("May (2)");

    const headerInsideWrapDoc = parseDoc(`<!doctype html><html lang="en"><head><title>Canal Header</title></head><body>
      <main>
        <div class="sidebar">
          <header><h1>Canal Lock</h1></header>
          <p>Even if a theme reuses a surprising wrapper class around the page heading and main story, the h1 guard stays active because header is removed after chrome stripping.</p>
          <p>The second paragraph ensures the article easily exceeds the minimum length required for extraction.</p>
        </div>
      </main>
    </body></html>`);

    const headerInsideWrap = extractArticle(headerInsideWrapDoc);
    expect(headerInsideWrap).not.toBeNull();
    expect(headerInsideWrap?.text).toContain("h1 guard stays active");

    const newsletterDoc = parseDoc(`<!doctype html><html lang="en"><head><title>Issue 42</title></head><body>
      <article>
        <h1>Issue #42</h1>
        <div class="newsletter-body">
          <p>This week's dispatch examines how municipal libraries across three counties pooled their courier vans to cut inter-library transfer times from nine days to two.</p>
          <section id="recommendations" aria-label="Related work">
            <h2>Recommendations</h2>
            <p>Counties considering a shared van route should start with twice-weekly stops at the busiest branches before expanding to smaller rural deposit stations.</p>
          </section>
          <section aria-label="Cookie recipe">
            <p>Brown the butter gently until speckled, then cool before mixing with oats so the biscuits bake crisp at the edges and chewy in the centre.</p>
          </section>
          <section aria-label="Market share">
            <p>Local roasters grew their regional market share by five points after introducing returnable steel tins for wholesale café deliveries.</p>
          </section>
        </div>
      </article>
    </body></html>`);

    const newsletterArticle = extractArticle(newsletterDoc);
    expect(newsletterArticle).not.toBeNull();
    expect(newsletterArticle?.text).toContain("pooled their courier vans");
    expect(newsletterArticle?.text).toContain("twice-weekly stops");
    expect(newsletterArticle?.text).toContain("Brown the butter gently");
    expect(newsletterArticle?.text).toContain("regional market share");
  });

  it("preserves wrapped data table cells, column alignment on empty cells, inline prefixes, and list spacing", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Plans</title></head><body>
      <main>
        <h1>Plan Comparison</h1>
        <p>Choose a plan based on team size and compliance requirements. Every tier includes encrypted backups and daily integrity checks across regional replicas.</p>
        <table>
          <thead><tr><th>Feature</th><th>Free</th><th>Pro</th><th>Enterprise</th></tr></thead>
          <tbody>
            <tr><td>SSO</td><td></td><td></td><td>Included</td></tr>
            <tr><td>Max seats</td><td>5</td><td></td><td>Unlimited</td></tr>
            <tr><td><code>--strict</code><p>Fails on warnings.</p><p>Enabled in CI.</p></td><td><div class="cell"><p>10 GB</p><p>Email</p></div></td><td><ul><li>Alpha</li><li>Beta</li></ul></td><td>Custom</td></tr>
          </tbody>
        </table>
      </main>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("Feature | Free | Pro | Enterprise");
    expect(article?.text).toContain("SSO | | | Included");
    expect(article?.text).toContain("Max seats | 5 | | Unlimited");
    expect(article?.text).toContain("--strict Fails on warnings. Enabled in CI. | 10 GB Email | Alpha Beta | Custom");
  });

  it("strips obfuscated chrome with wrapped headings or split paywall divs and preserves API signatures", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>API Docs</title></head><body>
      <article>
        <h1>extractArticle</h1>
        <div class="tsd-signature"><pre><code>export function extractArticle(doc: Document): ExtractedArticle | null</code></pre></div>
        <p>Parses a standard DOM document and returns the primary readable text along with its title and language tag, discarding navigation and inline promotional chrome.</p>
        <p>Callers in extension content scripts pass the live document directly because the extractor clones only the chosen content root and never mutates the page.</p>
        <div class="css-pw">
          <div class="css-msg"><p>You have reached your limit of free stories.</p></div>
          <div class="css-cta"><p>Join today for $5/month for full archive access.</p></div>
        </div>
        <section class="css-d4">
          <div class="css-head"><h2>14 comments</h2></div>
          <div class="css-list"><p>Reader comment 1.</p><p>Reader comment 2.</p></div>
        </section>
        <section class="css-d5">
          <header><h2>9 comments</h2></header>
          <p>Header-led reader comment.</p>
        </section>
      </article>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("export function extractArticle");
    expect(article?.text).not.toContain("limit of free stories");
    expect(article?.text).not.toContain("Join today for $5/month");
    expect(article?.text).not.toContain("Reader comment 1");
    expect(article?.text).not.toContain("Header-led reader comment");
  });

  it("handles nested blocks, wrapper divs, and tables inside blockquotes and list items without gluing text", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Notes</title></head><body><article><h1>Notes</h1><blockquote><p>First quoted sentence explaining the migration rule clearly.</p><p>Second quoted sentence explaining the fallback behaviour clearly.</p></blockquote><ul><li><div class="item"><strong>Step 1:</strong> Install dependencies<ul><li>Run pnpm install before running tests</li></ul></div></li><li>Parent item<ul><li>First child item with details</li><li>Second child item with details</li></ul></li><li><p>Rate limits:</p><table><tr><th>Tier</th><th>Req/min</th></tr><tr><td>Free</td><td>60</td></tr></table></li></ul></article></body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.text).toContain("First quoted sentence explaining the migration rule clearly.\n\nSecond quoted sentence");
    expect(article?.text).toContain("Step 1: Install dependencies\n\nRun pnpm install before running tests");
    expect(article?.text).toContain("Parent item\n\nFirst child item with details\n\nSecond child item with details");
    expect(article?.text).toContain("Tier | Req/min\nFree | 60");
  });

  it("strips chrome even when it is larger than a short article and returns null on cookie-wall-only pages", () => {
    const shortPostWithLargeSidebar = parseDoc(`<!doctype html><html lang="en"><head><title>Short Note</title></head><body>
      <main>
        <h1>Short Post</h1>
        <div class="post">
          <p>The ferry slipway closes for routine concrete patching on Tuesday morning and reopens to vehicles at four in the afternoon once the surface has set.</p>
          <p>Foot passengers can continue using the east pontoon throughout the day without booking ahead.</p>
        </div>
        <div class="sidebar">
          <h3>Archive and links</h3>
          <ul>
            <li>January archive of coastal harbour updates and tide tables for winter sailings</li>
            <li>February archive of coastal harbour updates and tide tables for winter sailings</li>
            <li>March archive of coastal harbour updates and tide tables for spring sailings</li>
            <li>April archive of coastal harbour updates and tide tables for spring sailings</li>
            <li>May archive of coastal harbour updates and tide tables for summer sailings</li>
          </ul>
        </div>
      </main>
    </body></html>`);

    const shortPost = extractArticle(shortPostWithLargeSidebar);
    expect(shortPost).not.toBeNull();
    expect(shortPost?.text).toContain("routine concrete patching");
    expect(shortPost?.text).not.toContain("January archive");

    const shortTeasersWithObfuscatedPaywall = parseDoc(`<!doctype html><html lang="en"><head><title>Teaser</title></head><body>
      <article>
        <header><h1>Short Teaser Story</h1></header>
        <div class="article-body">
          <p>Solar generation covered half of regional noon demand on Tuesday.</p>
          <p>Grid operators curtailed two gas turbines earlier than forecasted.</p>
          <p>Batteries absorbed the surplus across three coastal substations today.</p>
          <div class="css-pw">
            <p>You have reached your limit of free stories this month.</p>
            <p>Subscribe today for unlimited access to all articles.</p>
          </div>
        </div>
      </article>
    </body></html>`);

    const teaserArticle = extractArticle(shortTeasersWithObfuscatedPaywall);
    expect(teaserArticle).not.toBeNull();
    expect(teaserArticle?.text).toContain("Solar generation covered half");
    expect(teaserArticle?.text).toContain("Batteries absorbed the surplus");
    expect(teaserArticle?.text).not.toContain("limit of free stories");

    const cookieWallOnly = parseDoc(`<!doctype html><html lang="en"><head><title>Consent</title></head><body>
      <div class="cookie-banner">
        <p>We and our partners store and access information on your device using cookies and similar technologies to measure audience engagement and personalise content across our network.</p>
        <p>Select Accept all to continue browsing or adjust your preferences at any time.</p>
      </div>
    </body></html>`);

    expect(extractArticle(cookieWallOnly)).toBeNull();
  });

  it("filters long link-dominated nav bars and keeps short CJK prose in div-only SPAs", () => {
    const navDoc = parseDoc(`<!doctype html><html lang="en"><head><title>SPA Story</title></head><body>
      <div id="app">
        <div class="nav-row"><a href="/">Home</a> <a href="/world">World News</a> <a href="/politics">Politics</a> <a href="/business">Business</a> <a href="/tech">Technology</a> <a href="/science">Science</a> <a href="/health">Health</a> <a href="/culture">Arts &amp; Culture</a> <a href="/sports">Sports</a> <a href="/opinion">Opinion</a> <a href="/archive">Archive</a> <a href="/about">About Us</a> <a href="/contact">Contact Us</a> <a href="/help">Help Center</a></div>
        <div class="para">A small coastal ferry switched from diesel generators to shore-charged battery packs last autumn, cutting harbour noise and fuel costs across twenty daily crossings.</div>
        <div class="para">Crew members plug the vessel into a high-voltage dockside cradle during the twelve-minute turnaround between sailings, keeping the timetable unchanged even in winter weather.</div>
      </div>
    </body></html>`);

    const navArticle = extractArticle(navDoc);
    expect(navArticle).not.toBeNull();
    expect(navArticle?.text).toContain("shore-charged battery packs");
    expect(navArticle?.text).not.toContain("World News");
    expect(navArticle?.text).not.toContain("Help Center");

    const jaDoc = parseDoc(`<!doctype html><html lang="ja"><head><title>新幹線</title></head><body>
      <div id="app">
        <div class="kicker">交通ノート</div>
        <div class="para">日本の新幹線は定時運行率が高く、毎日の通勤や出張に欠かせない移動手段です。</div>
        <div class="para">沿線の整備基地では夜間に線路や架線の点検が行われ、安全な運行を支えています。</div>
        <div class="para">最新型の車両は空気抵抗を抑えた先頭形状により、消費電力を大幅に削減しました。</div>
        <div class="para">座席間隔の広さや静粛性の向上も、長距離利用客から高く評価されています。</div>
        <div class="para">地方都市同士を結ぶ直通便の拡充によって、観光や物流の利便性も高まりました。</div>
        <div class="para">今後の延伸計画では雪国でも安定して走れる耐寒設備の導入が進められています。</div>
      </div>
    </body></html>`);

    const jaArticle = extractArticle(jaDoc);
    expect(jaArticle).not.toBeNull();
    expect(jaArticle?.lang).toBe("ja");
    expect(jaArticle?.text).toContain("日本の新幹線は定時運行率が高く");
    expect(jaArticle?.text).not.toContain("交通ノート");
  });

  it("ignores script payloads in tiny article cards and strips compound cross-sell-carousel with figcaptions", () => {
    const doc = parseDoc(`<!doctype html><html lang="en"><head><title>Compound</title></head><body>
      <main>
        <article>
          <h1>Main Report</h1>
          <p>The municipal water board replaced twelve kilometres of cast-iron mains across the south district this summer, cutting leakage by nearly a fifth in autumn meter readings.</p>
          <p>Crews worked block by block so most streets saw only a single morning shutoff while valves were pressure-tested and flushed before reconnection.</p>
          <div class="cross-sell-carousel">
            <figure><img src="a.jpg" alt="" /><figcaption>Titanium Mug - £29</figcaption></figure>
          </div>
        </article>
        <article class="card">
          <a href="/x">Short card</a>
          <script type="application/ld+json">{"headline":"A very long JSON-LD script payload that exceeds two hundred characters easily and must never be counted as readable article prose during root selection in pickRoot."}</script>
        </article>
      </main>
    </body></html>`);

    const article = extractArticle(doc);
    expect(article).not.toBeNull();
    expect(article?.title).toBe("Main Report");
    expect(article?.text).toContain("replaced twelve kilometres");
    expect(article?.text).not.toContain("Titanium Mug");
    expect(article?.text).not.toContain("Short card");
  });
});
