# Design

How Offline TL;DR looks and behaves on screen.
The family language comes first and is shared with Moiré and Offline Autofill; the Offline TL;DR section after it is this project's own.

## Family language

This part is the same in Moiré, Offline TL;DR, and Offline Autofill.
Change it in all three repos in the same pass, so the family keeps one voice.

### Character

A precision instrument: quiet, exact, and calm.
The tool says what it is doing in plain words and gets out of the way.
Every surface (panel, popup, options page, onboarding, anything drawn on a page) follows these rules, not just the panel.

### Color

Near-monochrome inks and grays, anchored on the logo ink `#1f2328`.
Color carries state only: ok (green), warn (amber), and down or danger (red).
No decorative color, no gradients, no illustration.

Light and dark are two explicit palettes switched by `prefers-color-scheme`, with `color-scheme: light dark` on the root.
No `color-mix` on `currentColor` and no opacity tricks to derive a dark color from a light one.
Styles use the tokens; a raw color appears only where the tokens are defined, or where the page's stylesheet cannot reach them (an element drawn on a web page).

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#f5f5f3` | `#131417` | the page behind cards |
| `--surface` | `#ffffff` | `#1b1d21` | cards, inputs |
| `--surface-2` | `#ecedea` | `#26292e` | quiet fills: chips, hover, code |
| `--ink` | `#1f2328` | `#e7e9eb` | text, primary action, focus ring |
| `--muted` | `#656d76` | `#9aa1a8` | secondary text, micro-labels |
| `--line` | `#dfe1de` | `#2c2f34` | hairline borders and rules |
| `--ok` | `#1a7f37` | `#57ab5a` | ok state |
| `--warn` | `#9a6700` | `#d29922` | warn state |
| `--down` | `#b42318` | `#e5534b` | down or danger state |
| `--warn-line` / `--warn-surface` | `#e4cf9e` / `#fcf7ec` | `#57461c` / `#201d15` | a warn notice's border and fill |
| `--down-line` / `--down-surface` | `#eab7b1` / `#fdf2f1` | `#5f2b26` / `#251817` | a down notice's border and fill |

### Type

- Space Grotesk for headings, sentences, and buttons (`--font-display`).
- JetBrains Mono for labels, statuses, data, identifiers, and commands (`--font-mono`), with ligatures off.
- Micro-labels are uppercase mono with wide tracking, in `--muted`.
- Both fonts are bundled as woff2 in `packages/extension/panel/fonts/` and never loaded from a remote host.

### Space and shape

- A 4/8 spacing rhythm: gaps and card padding are mostly 8, 12, and 16px; tighter 2 to 6px padding is for small controls.
- Hairline borders: 1px in `--line`.
- Cards have a 10px radius; controls inside them 6px; chips and small marks 4px.
- No shadows inside the panel; a border separates.

### Hierarchy

- One primary action per view, solid ink (`button.primary`); every other button is quiet and outlined.
- Plain language at the top rank: a short human status next to a dot ("Ready", "Offline"), and error copy that says what to do next.
- Developer detail (rule traces, raw ids, endpoints, confidence values) is kept but demoted into `<details>`; raw identifiers render as small muted mono, never at decision rank.
- Enum values reach the screen through exhaustive `Record`s of human labels, never raw.
- Shell commands render in mono blocks with `user-select: all`.

### One expressive element

Each surface has one expressive element, built from the product's logo motif; everything else stays disciplined.
Motion is rare and means something: work in progress, never decoration.

### Accessibility floor

- A visible `:focus-visible` ring in ink on every interactive element.
- `prefers-reduced-motion` respected: animation stops and scrolling is instant.
- Real, labeled form controls; an icon-only button has an `aria-label`.
- Buttons at least 28px tall.
- Text meets WCAG AA contrast in both palettes.
- `[hidden] { display: none !important; }` stays, so an author `display` rule never shows a hidden section.

### Code

- Presentation logic that decides what to show is pure and DOM-free, with colocated unit tests; the rendering module only renders and wires.
- The panel is the reference implementation: read its stylesheet before adding a component, and reuse its classes and tokens rather than inventing near-copies.

### Checking a change

Look at every surface a change touches in both palettes, at sidepanel width (320 to 400px) and wide (640px), with long labels and long values.
Report alignment, spacing, clipping, focus, and contrast problems, even ones the change did not cause.

## Offline TL;DR

### Surfaces

The panel: the side panel on Chrome and the popup on Firefox, showing the current tab's summary, its status, and settings.

### Expressive element

Tapering page lines condensing into one bold summary line: the logo's motif.
It is the panel's empty-state glyph, which pulses top to bottom while a summary runs.

### Status

The header dot reads a short human label ("Ready", "Offline").
A model that cannot be reached says what to start or install, with the command in a mono block.
What does not stop a summary is a quiet line where the banner goes, in muted display type with no box and no state color: when Chrome's built-in model cannot be told to write the chosen summary language, it says "The built-in model may not write Swahili; try a local server.", and Summarize stays ready.

### The summary

The summary sits in one card (`.summary`: hairline border, 10px radius, surface fill) and wraps anywhere, so a long URL or identifier never widens the panel.
Before a summary exists, the card's empty state holds the glyph and one short line of guidance; while a run is working, the glyph's lines condense in turn.

While the tab has a selection of at least 80 characters and nothing runs, a quiet "Summarize selection" button sits at the right of the status line under the controls (the run's status takes its place while a summary runs), so the format menu and Summarize never move at any width; the line keeps the button's height whenever it shows, so the two take turns without moving the card. A selection too short to summarize is said there too, in the error color, and changes nothing else.
It hides while a summary is written.
A summary of a selection opens with a muted mono "From your selection" micro-label above its title, and its status line reads "Reading selection…".
On a video or a PDF that auto mode reached, the empty state's guidance line says what to click ("Click Summarize to read this video’s transcript."), in place of "Nothing to summarize on this page."; a video or PDF that cannot be read says why, and what to do, as error copy.
A PDF longer than the pages read carries the same mono note as a truncated summary ("This PDF has 412 pages; only the first 300 were read.").

### Where auto mode runs

While auto mode is on and the page is http(s), a quiet checkbox reads "Auto-summarize on example.com" at the left of the status line under the controls, in muted display type with the box drawn in muted ink.
It names the broadest rule that covers the page, or the page's own site, and is checked where auto mode runs; turning it on or off applies at once, and turning it on summarizes the page.
It takes turns on that line, like "Summarize selection" and the run's status: either of them takes its place while it shows, so the line never crowds and the card never moves.
A long site is cut from its start ("…host.example.co.uk") to the room the line leaves it, keeping the end that names it, right after the words before it (cut in code, since a CSS start ellipsis leaves a gap); the switch's accessible name and the label's title hold the whole.
An international site shows in Unicode (münchen.test), as everywhere a site is shown; the title adds its ASCII form, so a lookalike can be told apart.
When turning it would add the site to a full list, the box is disabled and "· list full" follows the site (the site gives way first), and the title says to remove one in Settings; it never snaps back without a word.
On a page the rules leave alone, the resting card's guidance line says "Auto-summarize is paused on example.com." in except mode, or "other.test isn’t on your auto-summarize list." in only mode, in place of its usual words; a quiet run error's own line (such as "Click Summarize to read this PDF.") is a note, never repainted.

In settings, under the auto switch and only while it is on, an "Auto-summarize on" select offers "Every site except these" and "Only these sites", then that mode's own sites in the order of the names shown, so an international name sits among its neighbours (each mode keeps its own list, and switching shows the other), in one card (hairline border, 10px radius, surface fill, at most about eight rows tall, scrolling inside itself beyond that), one row each with hairlines between: the site in mono, which wraps when long, and a quiet Remove text button whose `aria-label` names the site.
While the list is empty, a short line says what the mode means with nothing on it.
Below, a mono box (placeholder "example.com") and a quiet "Add site" button; Enter adds too.
A site that cannot be added says why in red under the box (`aria-invalid`, a red border), a public suffix such as `gov.uk` with an example of one site under it, a whole top-level domain such as `com` likewise (an intranet host's own page is added from its switch instead), and the message clears as the reader types or switches the mode; at the limit both are disabled beside a muted "Up to 200 sites."
One hint line says a site covers its subdomains and that Summarize, the menu, and the shortcut work on every site.
Like the auto switch, every change applies at once, never on Save, and focus stays on the list: after a Remove, the next Remove, or the box when none is left; after an add, the box, or the new site's Remove when that add filled the list and disabled the box.

### Keyboard shortcut

In settings, a "Keyboard shortcut" field shows the keys the browser set as a small mono chip (surface-2 fill, hairline border, 4px radius), or a muted "Not set", then one hint line with where to change them: `chrome://extensions/shortcuts`, or Firefox's `about:addons` and its gear menu, the address in mono and selectable, since a page cannot link to it.

### Under a finished summary

The summary card ends in a footer under a hairline: a quiet line, the actions, and the text the summary was made from.

- The line says what is known about the summary in small muted mono: "1,840 words · saves about 7 min · Bullet points · gemma-4-e4b".
  On a page too long to read whole it says how much was read ("13,000 of 100,000 words read"), and the saving counts only those words.
  A selection's words are "selected words", the saving shows only from a whole minute (at 238 words a minute), a server's "vendor/model" shows by its last part (the hover title holds the whole name), and an entry from an older version, which knows none of it, shows no line.
- The actions are three quiet outlined buttons: "Copy summary", "Copy as Markdown" (the title as a heading, the address, then the summary; a selection adds "From a selection of the page."), and "Download .md" (the same with YAML frontmatter, named from the title).
  A copy button reads "Copied" for a moment without moving anything: both of its labels sit in one grid cell, the unused one hidden but still taking its room, so the button keeps the width of the wider label, and a polite status line says "Copied" to a screen reader.
  Where all three fit on one row (a panel from 460px) they keep their own widths; narrower, they wrap and each row stretches to the card's width, so the rows read as one block.
- "View extracted text" is a collapsed `<details>`: a quiet text toggle in muted display type with a small chevron, which turns down when open.
  Opening it asks for the text; while it comes, a muted "Loading…".
  It shows, as plain text, the title and the text in an inset box (hairline border, 6px radius, the page's `--bg` fill) that scrolls inside itself at 320px and can be reached with the keyboard.
  When the model did not read it all, a mono note above says "The model read the first 410 of 18,402 words.", and a mono "The model stopped here", on one line even at 320px, between rules in `--muted` (a `--line` hairline is too faint on the box's `--bg` fill) marks the place, read out as text, with the unread rest in muted ink.
  A text too long to keep says "Only the first 500,000 characters are kept here."; a summary whose text is not kept says so in one muted line.

### The conversation

Under a finished summary, a second card holds the questions asked about the page: an "Ask about this page" micro-label, the thread, and the question box.
A turn is the question in muted display type behind a small mono `Q` mark, then the answer in the summary's own Markdown styles; turns are separated by hairlines.
While a turn works, a muted mono status line says "Reading page…" or "Answering…", and an answer from a long page's passages carries the same mono note as a truncated summary.
Three quiet outlined chips (Key numbers, Main criticisms, Action items) offer a first question while the thread is empty.
The Ask button is quiet, since Summarize stays the panel's one primary action; while an answer is written it reads Stop and the box dims.
Clear is a quiet text button beside the label.
The card hides while a summary is being written and returns with it.

### Summary language

In settings, a "Summary language" select sits below the length cap: "Same as the page" first, then each language by its native name with the English name in parentheses where it differs ("Deutsch (German)"), each option marked with its own `lang`.
One hint line says that answers to questions follow the question's language.
It applies at once, like the auto switch, rather than waiting for Save; nothing in the summary view changes.

### Presets

The format menu lists the three built-in formats, then the reader's presets under a "Your presets" group (left out while there are none); a long name ends in an ellipsis.
In settings, a Presets section sits below the length cap: a micro-label, one hint line, then one card per preset (hairline border, 10px radius, surface fill).
A card's head holds a mono "Preset n" micro-label and its quiet actions: Move up and Move down as chevron icon buttons, disabled at either end, and Delete as a quiet text button; every action's `aria-label` names the preset.
Below the head are the Name field and the Instructions box, both in display type, since they are words rather than data.
While there are none, a short line and four outlined example chips (Explain simply, Technical takeaways, 3 bullets for Slack, Key moments) add a prefilled preset in one click.
Add preset is a quiet button under the cards and focuses the new name; at the limit it is disabled beside a muted "Up to 12 presets." hint.
Presets save with the rest of the form: an empty name or instructions blocks Save with a red message under the field (`aria-invalid`, a red border) and the form's status line, focus moves to the first field to fix, and each message clears as its field is filled.

### Store review and settings footers

In settings, a quiet footer sits below the actions under a hairline (`border-top: 1px solid var(--line)`): the version in small muted mono (`v0.5.0`), a `Leave a review` link on builds with a store listing, and `Report an issue` (GitHub Issues), separated by muted middots.
Clicking `Leave a review` opens the store's reviews page in a new tab and permanently dismisses the one-time prompt.

In the summary view, below the conversation card under a hairline, a one-time earned review footer appears only on listed builds, once at least 5 summaries have finished and at least 3 days have elapsed since the install was first seen, while a finished summary is on screen (never on an empty state, while running, or on an error).
It carries one muted line of neutral copy, a quiet outlined `Leave a review` link, a quiet `Report an issue` text link, and a quiet `Dismiss` text button; clicking `Leave a review` or `Dismiss` hides it permanently, and activating either while focus is inside the footer moves focus back to Summarize (or Settings when Summarize is disabled).

### Reference

`packages/extension/panel/panel.css`, with the pure view modules beside it (`status-view.ts`, `auto.ts`, `auto-sites-view.ts`, `shortcut-view.ts`, `empty-card.ts`, `tab-stream.ts`, `chat-view.ts`, `presets-view.ts`, `selection-view.ts`, `summary-export.ts`, `summary-meta-view.ts`, `extracted-view.ts`, `copy-button.ts`, `markdown.ts`, `review-view.ts`).
