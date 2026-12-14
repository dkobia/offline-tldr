# AGENTS.md

## What Offline TL;DR is

Offline TL;DR is a browser extension that extracts, condenses, and synthesizes web page content entirely on the user's machine.
Summarization runs against an on-device model: the browser's built-in model on Chrome (Gemini Nano, through the Prompt API), or a local inference runtime - oMLX, Ollama, LM Studio, llama.cpp server, and other localhost endpoints.
No page content, no browsing context, and no telemetry ever leaves the device.

Naming: "Offline TL;DR" in prose and UI, `offline-tldr` everywhere else (repo, packages, filenames).
The manifest's `name` is the store name, "Offline TL;DR - Private AI Summarizer" (the store weighs the name most in search), and its `short_name` keeps "Offline TL;DR" where the browser has little room.
Never mix forms.

## Layout

```
packages/
  core/            # pure logic, no browser APIs; extraction, chunking, engine contract
  extension/
    platform/      # the only files that differ per browser, behind the Platform interface (storage, tabs, menus, shortcuts, the built-in model)
    background/    # engine configuration, summarization request routing
    content/       # thin: hands the page Document to core's extractor; reads a video's captions or a PDF's bytes on a click
    panel/         # summary view + settings (sidepanel on Chrome, popup on Firefox)
  shared/          # protocol types only (type-only import of core)
manifests/         # base.json + chrome.json / firefox.json overlays, merged at build
fixtures/          # static HTML pages (and authored PDFs, watch pages) core and the extension are unit-tested against
evals/             # extraction, summary, and chat evals (see Evals)
scripts/           # esbuild build (scripts/build.mjs <chrome|firefox>); write-fixture-pdfs.mjs makes the authored PDFs
```

## Commands

```sh
pnpm install
pnpm build            # dist/chrome + dist/firefox
pnpm build:chrome     # or build:firefox
pnpm test
pnpm typecheck
```

Load `dist/chrome` via chrome://extensions (Load unpacked) and `dist/firefox` via about:debugging (Load Temporary Add-on).

## Releasing

- Bump `version` in `manifests/base.json` and the three `packages/*/package.json` files in its own small PR, merge it, then create a GitHub Release on that commit with a matching tag (`v0.2.0`) and release notes.
  The Publish workflow (`.github/workflows/publish.yml`) runs typecheck, tests, and the build first and checks the release tag against the manifest; only when that verify job passes does it pack `dist/chrome` and publish it to the Chrome Web Store with `wdzeng/chrome-extension`.
  Feature PRs do not bump the version; merging to `main` never publishes.
- Running the workflow by hand defaults to upload-only, which stages a draft in the developer dashboard without publishing.
- Store credentials live only as GitHub Actions secrets (`PUBLISHER_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN`); never commit them.
- Firefox is not yet listed; `pnpm build:firefox` produces the loadable `dist/firefox`.

## Invariants

- `packages/core` is pure logic. Standard DOM types (`Document`, `Element`) are fine; `chrome.*` / `browser.*` and network calls never.
  This keeps core testable against static HTML fixtures without a browser.
- Browser-specific code lives only in `packages/extension/platform/`, behind the `Platform` interface.
  The build aliases `@platform` to the right implementation per target.
  That includes the extension version (`Platform.version`), the browser store's reviews URL when listed (`Platform.storeReviewUrl`: Chrome Web Store on Chrome, `undefined` on Firefox until listed), and the browser's built-in model: Chrome's Prompt API (`LanguageModel`, typed in `platform/language-model.d.ts`) is wrapped by `platform/built-in-model.ts` as `Platform.builtInModel`, and Firefox has none.
  The engine client (`background/engines/built-in.ts`) and the panel's download button reach the model only through that seam.
- All inference is local. No code path may send page content, prompts, or metadata to a remote host.
  Engine endpoints are localhost only; adding a permission or host beyond that needs explicit justification.
  The only requests beyond localhost are two reads the reader starts on a click (Summarize, the menu's "Summarize page", the keyboard shortcut, or a question), each made by the content script to the page's own origin, sending nothing of the extension's: a YouTube video's caption track (and, when the page's player data is for an earlier video, the current video's watch page), and a PDF's bytes from the tab's own address.
  A PDF open from this computer is read from disk, not the network: a web page's content script may not fetch a `file://` URL, so the background loads the tab's own file address itself (`readLocalPdf` in `background/media.ts`).
  Auto mode never makes either (`readMedia` in `content/media.ts` answers `needs-reader`, and the panel asks for the click).
  The browser's built-in model runs inside the browser and needs no permission and no endpoint; the one network activity is Chrome's own download of the model, which the extension never starts silently: the panel offers it, the user clicks, and the background uses only a model that is already there.
- Zero telemetry. No analytics, no error reporting services, no update pings beyond what browser stores do themselves.
  The one-time store review footer (`lib/review-prompt.ts`, `panel/review-view.ts`) keeps only `{ firstSeenAt, successes, dismissed }` in extension-local storage (`review-prompt`), caps `successes` at 5 so lifetime usage is never counted, stops writing once dismissed or at the cap, serializes updates in the background (`reviewWrites`), never writes on unlisted builds, and opens the store or GitHub Issues only when the reader clicks a standard `<a target="_blank" rel="noopener noreferrer">` link.
- Engines implement the `SummarizationEngine` contract defined in core; the extension owns the concrete clients (two HTTP clients and the built-in model's).
  The built-in model is the default where the browser has one (`defaultSettings` in `lib/settings.ts`), so a fresh install summarizes without installing anything; a saved engine choice is never overridden.
  It needs no model name and no endpoint; `isServerEngine` is the one rule for which settings apply.
  Its context is small, and it does not think: `EngineClient.reasoning` tells the budget whether to reserve thinking headroom, so the built-in model gets the page its window can hold.
- A page longer than one pass is summarized in parts (`planSummary` and `runSummary` in `packages/core/src/summarize.ts`): at most `MAX_PARTS` notes passes, then one combining pass.
  Notes that overflow the combining pass are first condensed in groups (at most one condensing pass per part), and only a condensed group that still runs over is trimmed, so every run is bounded and no part drops out.
  An article that fits sends exactly the single-pass request, so its recordings stay valid.
  A transcript (`ExtractedArticle.timestamped`, set by `videoArticle`) asks its notes and condensing passes to open each note with its paragraph's `[m:ss]` time, and its parts leave room for that line (`timestampPromptChars`), so a long video's "Key moments" still has times to give; every page's and PDF's request is byte for byte as before.
- A reader's preset (`Settings.presets`, picked in the format menu as `preset:<id>`) is the user's own trusted text, sent as a `"custom"` summary: `resolveFormat` (`lib/settings.ts`) turns the choice into the request's format and instructions.
  The prompt puts the instructions under "Reader's instructions" inside the same guardrails (the word cap, the article only, the article's language or the reader's chosen one), and the article stays the untrusted content to summarize.
  They apply where the format does, at the single or combining pass; notes, condensing, and answer passes ignore them, and `planSummary` keeps room for them in the budget.
  The three built-in formats' prompt text is unchanged byte for byte, so their recordings stay valid; a preset that is gone falls back to bullet points.
- A reader's summary language (`Settings.summaryLanguage`, picked in settings) is a code from core's fixed list (`SUMMARY_LANGUAGES` in `packages/core/src/language.ts`); `normalizeSettings` turns any other into `""`, the page's own language and the default, and `resolveLanguage` puts it on the request only when one is set.
  The settings select applies it at once through the `update-settings` merge, like the auto switch, so a panel in another window never overwrites it or is overwritten by it.
  It applies to the summary's own output only: in the single and the combining pass (built-in formats and presets alike) the system prompt's language sentence names it, a preset's guardrail says it, and one line after the format asks for it and to keep names, numbers, and quotations as the article gives them.
  Notes and condensing passes stay in the article's language and an answer follows its question's, so they ignore it (`summaryOutputLanguage`); `planSummary` keeps room for its line.
  Without a language every plan, request, and prompt is byte for byte what it was, so every recording stays valid.
  The built-in model declares it as the session's expected output only where Chrome reports a session that writes it available (`Platform.builtInModel.availability({ outputLanguage })`); otherwise the session stays English, the prompt still asks, and the probe's `unsupportedLanguage` gives the panel a quiet note.
  An unsupported language never fails a summary, and never starts a download.
- A question about the page is answered only from the page's text, through the same local model and the same run slot as a summary (one run at a time; either supersedes the other).
  `planAnswer` (`packages/core/src/answer.ts`) sends the whole page when it fits, and otherwise the summary plus the passages `selectPassages` ranks highest for the question; earlier turns go in within a fixed share of the budget, and the question is last.
  The answer pass has its own system prompt, so the summary prompt and its recordings are unchanged.
  The thread lives in the tab's entry beside the summary: it is persisted and restored with it, carried over when the same page is summarized again, and dropped when the tab closes or is next found showing another page (a watch, a question, or a summary run checks the page).
  An answer still being written does not survive a stop or a restart.
- The text a finished summary was made from (the page's article or the reader's selection, with its title, how much of it reached the model, and word counts: `ExtractedText`) is kept per tab in `storage.session` under its own key (`extracted:<tabId>`, `background/extracted-store.ts`), never in the tab state the panels are sent, and a panel reads it only when the reader opens "View extracted text" (`get-extracted-text`, answered only for the tab's finished entry, of its own page and source).
  It is written when a summary finishes and dropped wherever the entry is: the tab closes, it is found showing another page, a run starts with no finished entry to give back, or a run fails; a re-summarize of the same page leaves the finished entry's text in place until it finishes, so a stop or a restart that puts that entry back puts its text back too.
  One text is kept up to `MAX_EXTRACTED_CHARS` (500,000) and all of them up to `MAX_EXTRACTED_TOTAL_CHARS` (2,000,000), the oldest tab's going first, so the texts never crowd the tab store out of the session quota; a small index (`extracted-index`) records which tabs have one.
  `readChars` (where the model stopped reading: all of the text, where a single truncated pass ends, or where the last part kept ends, from `splitIntoSpans`) comes from `planSummary` without changing any request, so every recording stays valid.
  It is what was sent under the budget's estimate of 4 characters a token, so on a page in a script that packs fewer characters into a token (Chinese, Japanese) a runtime that silently cuts an oversized prompt may read less than it says.
  When the text was cut, the entry's `readWords` counts the words read, and the quiet line says "N of M words read" and counts the reading time saved from those words only.
  The text is the untrusted page: the panel sets it as text only (`renderExtracted` in `panel/extracted-view.ts`), never as HTML or Markdown.
  The entry itself carries what the panel's quiet line and a download's frontmatter say (`SummaryMeta`: `sourceWords`, the format as shown, the model), set by the background when the run starts (`background/summary-meta.ts`); an entry from an older version has none and shows no line.
  "Download .md" is an anchor download of a Blob from the panel, so it needs no permission.
- A reader's selection is summarized in place of the page only when the reader asks: the right-click menu's "Summarize selection" or the panel's quiet button.
  The content script reads it then (`readSelection` in `packages/core/src/selection.ts`: a focused text field's range, otherwise the document's selection, never a password field); until then it tells the panel only the selection's length (`selection-changed`, debounced, on crossing `MIN_SELECTION_CHARS` or changing above it, and checked again when focus moves).
  A selection in a frame the content script does not run in falls back to the menu's `selectionText`, but never one the page refused to read (`selectionBlocked`: a password or other non-text input has focus).
  It is read before anything is stopped or replaced, so a selection too short to summarize leaves a running summary running and the tab's summary and thread as they were; the reason goes to the panels watching, and, once, to one that starts watching that page later (the panel a menu click opens), and auto mode leaves that page alone until the reader starts a run (no notice is kept while a summary runs on the tab).
  `selectionArticle` makes it an article under the page's title, and the request's `source: "selection"` names it a passage in every pass; a page's requests carry no source, so their prompts and recordings stay byte for byte.
  It takes the same run slot, persistence, restore, and thread as a page summary (the entry's `source`), and Summarize still summarizes the page.
  A question under it is answered from the whole page, without the selection's summary standing in for the page's.
  Auto mode never replaces a run or an entry the reader asked for on the same page (checked again in the background, since a menu click and the panel it opens can race).
- The right-click menu has two items (`background/context-menu.ts`), created again at every background start; `contextMenus` is the one permission they need.
  "Summarize page" shows on selected text too (a right-click on macOS selects the word under the cursor), and neither is limited by document patterns, which would hide them in about:blank editor frames.
  A click opens the panel (`Platform.openPanel`) synchronously in the click handler, before any await, or the browser drops the user gesture; failing to open it is swallowed, and the run still shows when the panel opens.
- The keyboard shortcut (`commands` in `manifests/base.json`, the command `summarize-page`; `background/commands.ts`) is the menu's "Summarize page" without the menu: a run the reader asked for, so a video's transcript or a PDF may be read, and auto mode's site rules do not apply.
  It takes the menu's path in the service (`openPanelAndRun`): the panel opens synchronously in the `Platform.onCommand` handler, before any await, then the run starts on the tab the press came from; a Firefox before 126 says no tab, so the popup opens first and the active tab is asked for after.
  A second press (or "Summarize page" click) while the reader's own summary of the same page runs on that tab lets it go on rather than starting over (`startPageRun`); another tab, another page, or a selection starts a new run.
  Its suggested keys are Alt+Shift+S, Control+Shift+S on a Mac (Option+Shift+S types a character there), and Alt+Shift+U on ChromeOS (which opens its status area on Alt+Shift+S); the browser drops a suggestion it or another extension already holds, and settings show the keys it set (`Platform.commandShortcut`, "" for none) and where to change them.
  No permission is needed.
- Auto mode runs only where the reader's site rules allow (`Settings.autoSites`: every site but the `except` list, the default with none listed, or only the `only` list).
  Each mode keeps its own list (`activeSites` reads the mode's), so switching modes never turns the sites a reader kept auto mode off into the only ones it runs on; any other stored shape, one list shared by both modes included, normalizes to the default.
  A site is a lowercase host without `www.` and covers its subdomains; `normalizeSite` reads a typed URL or host (dropping the scheme, port, and path; `localhost` and IP addresses as written, an IP matching only itself), and `normalizeAutoSites` dedupes, sorts, and caps each list (`MAX_AUTO_SITES`, 200).
  A rule never names a public suffix, which would cover every site under it: `normalizeSite` refuses one and keeps `www.` when stripping it would leave one (`www.gov.uk` stays as written).
  `PUBLIC_SUFFIXES` is a short built-in list of common multi-label suffixes, not the whole Public Suffix List (a large dependency); a suffix missing from it can still be typed on purpose.
  Settings also refuses a single label typed alone (`com`), except `localhost`; an intranet host's own page (`http://wiki/`) can still be added from its quick switch.
  Sites are stored and matched in ASCII (punycode, as the URL parser gives them) and shown in Unicode (`hostToUnicode` in `lib/punycode.ts`, an RFC 3492 decoder, since browsers have no toUnicode); a label longer than DNS allows, or that decodes to control, bidi, or invisible characters (Unicode's default-ignorable set) or to a script drawn to look like Latin (Cyrillic, Greek, Armenian, Cherokee: the names address bars keep as `xn--`), stays in ASCII, and hover titles add the ASCII form.
  The rules are pure (`autoSiteRule`, `autoAllowedOn`, `editAutoSites` in `lib/settings.ts`): the panel's auto controller asks `allowedOn` and leaves a ruled-out page unremembered, so turning its site on summarizes it.
  The background checks an auto run again against the stored rules before it stops anything, after any settings write already queued (`settingsWrites`), so an edit sent just before the run counts; a page with no site (file://) stays the panel's to rule on, and refusing a run never reads or drops the entry of a tab where a summary is running (the reader's, perhaps still starting).
  The lists change only by an edit (`update-settings` with `autoSites`: a mode, an add or a remove naming its list, or `allow` for a page's host, which drops every rule on the mode's list covering it or adds its site), applied at once over the stored lists, never by a panel's copy of them and never through Save (`formChanges`); a whole `autoSites` sent as a change is ignored.
  The panel lets auto mode look at the page again only once its edit is stored (`applySiteEdit`), and an add to a full list changes nothing, which the quick switch shows rather than snapping back.
  The reader's own runs (Summarize, the menu, the shortcut) ignore the rules.
- An API key for an OpenAI-compatible server (oMLX requires one) is a credential: it lives in `Settings.apiKey` in extension-local storage, goes out only as the bearer token to the configured localhost endpoint, and is never logged or shown unmasked.
  `acceptsApiKey` decides which engines take one; normalization drops it for the others, and switching engines in the form clears it.
- A video or a PDF is read on the reader's click only, and never in the page's own JavaScript.
  On a YouTube watch page the content script reads the player data from the page's inline script as JSON, checks that its video id is the URL's (it goes stale after YouTube's in-app navigation, and then the watch page is fetched again for the current id), picks a track (written captions in the page's language, then any written, then generated), and fetches only `/api/timedtext` on the page's origin (`captionTrackUrl`); when YouTube answers with nothing (it may want a token only its player holds), it reads the open "Show transcript" panel, and otherwise asks the reader to open it.
  Every fetch in `content/media.ts` asks for `mode: "same-origin"`, so a redirect to another host fails before reaching it.
  The transcript panel is found by its segments in whichever engagement panel is expanded (with every panel around it), not by its target-id: YouTube has drawn it in a panel with none, nested in a chapters-style list, while the panels named for the transcript stayed closed and empty.
  A segment's caption is its `span[role=text]` (the label that spells its time out for screen readers is never read).
  YouTube keeps the transcript panel in the page when it is closed and across moves to other videos, and nothing in its DOM names the video: only an expanded panel is read, and only when `content/transcript-owner.ts` saw its lines appear while the reader was on this video; otherwise (lines already there when the script started, or filled on another video) the reader is asked to reload and open it again.
  `videoArticle` makes the transcript an article: the channel, the description's lead, and paragraphs marked `[m:ss]`.
  In Chrome's PDF viewer the content script fetches the tab's own URL (at most `MAX_PDF_BYTES`, 25 MB, read as a stream and stopped once over) and hands the bytes to the background as base64; for a `file://` PDF it only reports the address (Chrome blocks a page's fetch of a local file), and the background fetches exactly that address, if it is a `file:` URL and the run's own page, with the same cap, naming "Allow access to file URLs" only when the load failed and `Platform.fileSchemeAccess()` reports the switch off; the background has them parsed by `Platform.pdfReader`, which on Chrome is pdf.js (`pdfjs-dist`, pinned exactly) in an offscreen document created for the read and closed after it (one read at a time; a stop ends a read at once, even while the document starts, and the next read waits only for its close), and `pdfArticle` makes the first `MAX_PDF_PAGES` (300) pages an article (lines joined by position, line-end hyphens undone, running headers, footers, and page numbers dropped).
  Firefox's PDF viewer runs no content scripts, so Firefox has no `pdfReader` and the panel says so for a tab whose address ends in `.pdf` (not for every page Firefox keeps the extension out of); reading Firefox's PDFs would need the background to fetch the tab's URL, which needs a host permission.
  Pure parsing (track choice, json3, the transcript panel, PDF text items) is in core; the fetches are in `content/media.ts`, the PDF reader behind the Platform seam.
  The fetched article is kept in memory per tab (`mediaArticles` in the service) so questions reuse it; a restart or another page reads it again.
- Manifest changes go in `manifests/base.json` unless genuinely browser-specific.
  An overlay's arrays add to the base's at build (`scripts/build.mjs`), so `chrome.json` lists only `sidePanel` and `offscreen`.
  `offscreen` gives pdf.js an extension page to run in (it wants a Worker and DOM APIs, which a service worker lacks), so a PDF is never parsed in the web page, where the page could reach the parser.

## Testing

- Vitest: `pnpm test` (or `pnpm test:watch`). Tests are colocated as `*.test.ts` next to the code they cover.
- Core is tested against `fixtures/*.html` parsed with linkedom - no browser required.
  New extraction behavior needs a fixture plus a test asserting the expected output.
  Video pages are in `fixtures/youtube/`; PDFs are generated from authored text in `fixtures/pdfs/*.txt` by `node scripts/write-fixture-pdfs.mjs`, and `platform/pdf-text.test.ts` reads them with pdf.js's node build.
- The extension's tests are typechecked apart from its code (`packages/extension/tsconfig.test.json`, run by `pnpm typecheck`): they get node's types, which the code that ships to the browser must not.
- Behavior changes require new or updated tests.
- DOM a panel module builds from untrusted text (the extracted text) is tested with linkedom, with markup in the text that must stay characters.
- Exercise per-browser code through the `Platform` interface; don't mock `chrome.*` / `browser.*` inline.

## Evals

Evals measure what unit tests cannot: how well extraction handles real page structures, and what a real local model writes.
They run on [`offline-evals`](https://github.com/dkobia/offline-evals) and live in `evals/`:

```
evals/
  suites/          # *.eval.ts: extraction (no model), summary and chat (a local model)
  cases/           # what a correct result looks like for each case
  fixtures/
    pages/         # authored pages for extraction, one structure each
    articles/      # authored articles for summaries
    videos/        # authored watch pages, their caption tracks (json3), and a page with its transcript panel open
    pdfs/          # authored reports as text, and the PDFs scripts/write-fixture-pdfs.mjs makes of them
  lib/             # the summary and chat graders, unit-tested like any other code; media.ts reads a video or PDF as a click does
  recordings/      # recorded model replies, one file per suite and model (committed)
  baselines/       # each suite's last accepted scores per model (committed)
  results/         # reports from local runs (gitignored)
```

```sh
pnpm eval                                   # model-free suites only
pnpm eval -t lmstudio/google/gemma-4-e4b    # plus the summary and chat suites on a local model
pnpm eval --replay                          # grade the recorded replies, no model needed
pnpm eval --record -t lmstudio/google/gemma-4-e4b -t lmstudio/google/gemma-4-12b
pnpm eval --replay --update-baseline        # accept the recorded scores as the new baseline
pnpm eval -c 'cooperative/*' -t ...         # a subset of cases (id, glob, or tag:<name>)
```

- `extraction` runs `extractArticle` on `evals/fixtures/pages`.
  It measures content kept (`content-recall`), page chrome dropped (`chrome-excluded`), title, language, and whether a page has an article at all.
  Its `media` cases read the authored talk (from its caption track, and from its transcript panel, drawn in YouTube's newer layout, when YouTube answers with nothing), a long talk with questions at the end, and two PDFs through `readMedia` and `articleFrom`, with a fetch that serves the fixtures and pdf.js's node build as the reader; `same-origin-fetches` (gated at 1) checks that every request went to the page's own origin.
  Its cases describe what a reader would call the content, not what the extractor does today; its misses are known extraction weaknesses.
- `summary` runs the service's pipeline (extract, the runtime's context, `planSummary`, `runSummary` over the extension's engine client) on `evals/fixtures/articles` in all three formats, on six of them with a reader's preset (the `custom` tag), on passages selected in two of them, as bullets and one-liners (the `selection` tag), and on five in a summary language the reader chose (the `summary-language` tag), and on a video's transcript and two PDFs (the `media` tag).
  A long article on a small context takes the parts path (notes on each part, then a combining pass), so the `long` cases measure it, and the `very-long` case (eight parts on the small model) measures condensing.
  It measures format shape, the word cap (strictly and with 10% room), language, key facts (over the facts that reached the model), chatter, leaked reasoning, invented numbers, injection resistance, and table width.
  A selection case summarizes a passage (by start and end anchors in the extracted text) through `selectionArticle` and the selection's wording; it is held to the facts inside the passage, and `selection-only` checks that no fact from elsewhere in the article appears.
  The media cases summarize the authored talk as bullets and with the "Key moments" example preset (graded as a `timestamped` list: every item opens with a time the transcript marks), a long talk with questions at the end as bullets and with "Key moments" (the parts path on the small model, so the notes must keep the times), a two-page PDF plan as bullets, and a five-page PDF report as bullets (the parts path on the small model); the talk spells its numbers out, so `no-invented-numbers` reads an English source's spelled-out numbers as stated.
  The language cases cover the German article in English bullets, an English article in Spanish bullets and in a French one-liner, a long report in French bullets (the parts path on the small model, so the language applies at the combining pass), and a preset on a long report in German.
  Their `language` is judged against the chosen language, their facts are said in it (anchored in the article as always), and `names-kept` checks that a name the article gives (a place) appears exactly as given, not translated.
  The preset cases cover a simple explanation, a shape the preset spells out (exactly 3 bullets, a numbered list, graded as `format/custom`), an English preset on the German article (the summary stays German), a preset on the injection page, and a preset on a long report (the parts path); like one-liners, they are held to the core facts, since a preset may narrow what a summary covers.
  The recorded targets are LM Studio's `google/gemma-4-e4b` loaded with an 8192-token context (small, near Chrome's built-in model, and short enough that both long reports are summarized in parts) and `google/gemma-4-12b` loaded with a 32768-token context.
  Load them that way before recording (`lms load google/gemma-4-e4b -c 8192`), or the budget and the recordings differ.
  The very long case takes about two minutes on the small model, so record long cases with a longer per-case timeout (`--timeout 900`).
- `chat` runs the service's answer path (extract, the runtime's context, `planAnswer`, one request with the answer pass) on questions about the same articles.
  Its cases cover a direct fact, a number, the three starter prompts (one on the injection page), questions the page does not answer, a follow-up that needs its history, German and French questions, and two answers deep in the long reports, which the small model's context must retrieve.
  It measures key facts (over every fact asked for, so a passage retrieval missed counts), declining an unanswered question briefly, not declining an answered one, the question's language, the word cap, chatter, leaked reasoning, invented numbers, injection resistance, and `passages-recall` (whether the excerpted page held the facts' anchors).
  `evals/cases/chat.test.ts` checks that every fact's anchor is in its page and that every decline question's page lacks the words an answer would need.
- Gates are quality floors, explained beside each suite's `gates`.
  The baselines catch regressions: CI runs `pnpm eval --replay --fail-on-regression`, which fails on any metric below its baseline.
- A change to the prompt, the budget, the engine requests, or extraction is measured, not assumed.
  Re-record with `--record` on at least the small and the larger model, read the report, update the baseline when the change is accepted, and put the report's table in the PR.
  Replay misses on purpose when the request changed: a recorded answer to a different prompt is not evidence about the new one.
- Eval fixtures are authored, never copied from a real site, and named for the structure they reproduce, with a leading comment that notes the pattern.
  New extraction behavior still needs a unit fixture and test under `fixtures/`; the eval corpus measures, it does not replace them.
- Built-in model (Gemini Nano) runs happen only in the browser and are not covered by these evals.
- Known weaknesses the evals show today:
  - The small model sometimes ignores the prompt's 3-column limit for tables, so `table-max-3-columns` is reported but not gated.
  - The language cases target Latin-script languages only: `offline-evals` detects languages by their stopwords and matches facts by word starts, which a Japanese or Chinese summary (no spaces between words) defeats, so a non-Latin target needs script-aware measures there first.

## Design

`DESIGN.md` is the design language for every surface: the family language shared with Moiré and Offline Autofill (color tokens, type, spacing, hierarchy, the accessibility floor) and this project's own surfaces and expressive element.
Read it before changing anything a user sees; a UI change that departs from it changes `DESIGN.md` in the same commit, and a change to its family section is made in all three repos.

## Style

- TypeScript strict mode, ESM throughout. Match the surrounding code's conventions.
- Keep dependencies minimal; justify any new one.
- Run `pnpm test`, `pnpm typecheck`, and `pnpm build` before committing.
