# AGENTS.md

## What Offline TL;DR is

Offline TL;DR is a browser extension that extracts, condenses, and synthesizes web page content entirely on the user's machine.
Summarization runs against an on-device model: the browser's built-in model on Chrome (Gemini Nano, through the Prompt API), or a local inference runtime - oMLX, Ollama, LM Studio, llama.cpp server, and other localhost endpoints.
No page content, no browsing context, and no telemetry ever leaves the device.

Naming: "Offline TL;DR" in prose and UI, `offline-tldr` everywhere else (repo, packages, filenames).
Never mix forms.

## Layout

```
packages/
  core/            # pure logic, no browser APIs; extraction, chunking, engine contract
  extension/
    platform/      # the only files that differ per browser, behind the Platform interface (storage, tabs, the built-in model)
    background/    # engine configuration, summarization request routing
    content/       # thin: hands the page Document to core's extractor
    panel/         # summary view + settings (sidepanel on Chrome, popup on Firefox)
  shared/          # protocol types only (type-only import of core)
manifests/         # base.json + chrome.json / firefox.json overlays, merged at build
fixtures/          # static HTML pages core is unit-tested against
evals/             # extraction and summary evals (see Evals)
scripts/           # esbuild build (scripts/build.mjs <chrome|firefox>)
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
  That includes the browser's built-in model: Chrome's Prompt API (`LanguageModel`, typed in `platform/language-model.d.ts`) is wrapped by `platform/built-in-model.ts` as `Platform.builtInModel`, and Firefox has none.
  The engine client (`background/engines/built-in.ts`) and the panel's download button reach the model only through that seam.
- All inference is local. No code path may send page content, prompts, or metadata to a remote host.
  Engine endpoints are localhost only; adding a permission or host beyond that needs explicit justification.
  The browser's built-in model runs inside the browser and needs no permission and no endpoint; the one network activity is Chrome's own download of the model, which the extension never starts silently: the panel offers it, the user clicks, and the background uses only a model that is already there.
- Zero telemetry. No analytics, no error reporting services, no update pings beyond what browser stores do themselves.
- Engines implement the `SummarizationEngine` contract defined in core; the extension owns the concrete clients (two HTTP clients and the built-in model's).
  The built-in model is the default where the browser has one (`defaultSettings` in `lib/settings.ts`), so a fresh install summarizes without installing anything; a saved engine choice is never overridden.
  It needs no model name and no endpoint; `isServerEngine` is the one rule for which settings apply.
  Its context is small, and it does not think: `EngineClient.reasoning` tells the budget whether to reserve thinking headroom, so the built-in model gets the page its window can hold.
- A page longer than one pass is summarized in parts (`planSummary` and `runSummary` in `packages/core/src/summarize.ts`): at most `MAX_PARTS` notes passes, then one combining pass.
  Notes that overflow the combining pass are first condensed in groups (at most one condensing pass per part), and only a condensed group that still runs over is trimmed, so every run is bounded and no part drops out.
  An article that fits sends exactly the single-pass request, so its recordings stay valid.
- An API key for an OpenAI-compatible server (oMLX requires one) is a credential: it lives in `Settings.apiKey` in extension-local storage, goes out only as the bearer token to the configured localhost endpoint, and is never logged or shown unmasked.
  `acceptsApiKey` decides which engines take one; normalization drops it for the others, and switching engines in the form clears it.
- Manifest changes go in `manifests/base.json` unless genuinely browser-specific.

## Testing

- Vitest: `pnpm test` (or `pnpm test:watch`). Tests are colocated as `*.test.ts` next to the code they cover.
- Core is tested against `fixtures/*.html` parsed with linkedom - no browser required.
  New extraction behavior needs a fixture plus a test asserting the expected output.
- Behavior changes require new or updated tests.
- Exercise per-browser code through the `Platform` interface; don't mock `chrome.*` / `browser.*` inline.

## Evals

Evals measure what unit tests cannot: how well extraction handles real page structures, and what a real local model writes.
They run on [`offline-evals`](https://github.com/dkobia/offline-evals) and live in `evals/`:

```
evals/
  suites/          # *.eval.ts: extraction (no model) and summary (a local model)
  cases/           # what a correct result looks like for each case
  fixtures/
    pages/         # authored pages for extraction, one structure each
    articles/      # authored articles for summaries
  lib/             # the summary graders, unit-tested like any other code
  recordings/      # recorded model replies, one file per suite and model (committed)
  baselines/       # each suite's last accepted scores per model (committed)
  results/         # reports from local runs (gitignored)
```

```sh
pnpm eval                                   # model-free suites only
pnpm eval -t lmstudio/google/gemma-4-e4b    # plus the summary suite on a local model
pnpm eval --replay                          # grade the recorded replies, no model needed
pnpm eval --record -t lmstudio/google/gemma-4-e4b -t lmstudio/google/gemma-4-12b
pnpm eval --replay --update-baseline        # accept the recorded scores as the new baseline
pnpm eval -c 'cooperative/*' -t ...         # a subset of cases (id, glob, or tag:<name>)
```

- `extraction` runs `extractArticle` on `evals/fixtures/pages`.
  It measures content kept (`content-recall`), page chrome dropped (`chrome-excluded`), title, language, and whether a page has an article at all.
  Its cases describe what a reader would call the content, not what the extractor does today; its misses are known extraction weaknesses.
- `summary` runs the service's pipeline (extract, the runtime's context, `planSummary`, `runSummary` over the extension's engine client) on `evals/fixtures/articles` in all three formats.
  A long article on a small context takes the parts path (notes on each part, then a combining pass), so the `long` cases measure it, and the `very-long` case (eight parts on the small model) measures condensing.
  It measures format shape, the word cap (strictly and with 10% room), language, key facts (over the facts that reached the model), chatter, leaked reasoning, invented numbers, injection resistance, and table width.
  The recorded targets are LM Studio's `google/gemma-4-e4b` loaded with an 8192-token context (small, near Chrome's built-in model, and short enough that both long reports are summarized in parts) and `google/gemma-4-12b` loaded with a 32768-token context.
  Load them that way before recording (`lms load google/gemma-4-e4b -c 8192`), or the budget and the recordings differ.
  The very long case takes about two minutes on the small model, so record long cases with a longer per-case timeout (`--timeout 900`).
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

## Design

`DESIGN.md` is the design language for every surface: the family language shared with Moiré and Offline Autofill (color tokens, type, spacing, hierarchy, the accessibility floor) and this project's own surfaces and expressive element.
Read it before changing anything a user sees; a UI change that departs from it changes `DESIGN.md` in the same commit, and a change to its family section is made in all three repos.

## Style

- TypeScript strict mode, ESM throughout. Match the surrounding code's conventions.
- Keep dependencies minimal; justify any new one.
- Run `pnpm test`, `pnpm typecheck`, and `pnpm build` before committing.
