# Privacy Policy

**Offline TL;DR**

Last updated: 14 December 2026

## Summary

Offline TL;DR does not collect, transmit, store, or sell any personal data.
There are no analytics, no error reporting, no accounts, and no servers operated by the developer.
The extension communicates only with software running on your own computer, apart from two requests you start yourself: reading a YouTube video's captions from YouTube, and loading a PDF again from its own address (see below).
Neither sends anything to the developer or to anyone but the site you are already on.

## What the extension accesses

To summarize a page, the extension reads the text of that page and its address.
This happens on your device, in your browser.

The extracted text is then given to an on-device model.
On Chrome, by default, that is the browser's built-in model (Gemini Nano), which runs inside Chrome on your device and sends nothing anywhere.
Otherwise it is a local inference server that you run yourself, at an address on `localhost` or `127.0.0.1` that you configure in the extension's settings.
Examples are Ollama, LM Studio, and a llama.cpp server.
That server is on your machine, under your control, and is not operated by the developer of this extension.

When you ask a question about a page, the extension reads the page's text again and gives it to the same on-device model, together with your question, the page's summary, and your earlier questions and answers about that page.
Nothing else is added: the answer is written from the page alone.

When you summarize with one of your presets, its instructions go to the same on-device model with the page text.

When you summarize a selection (from the right-click menu or the panel's **Summarize selection**), the extension reads the text you selected, with the page's title and language, and gives it to the same on-device model in place of the page's text.
It reads the selection only when you ask for that summary, and never reads a password field.
To show the panel's **Summarize selection** button only when it applies, the page tells the extension how many characters are selected, never which ones.

## YouTube videos and PDFs

A video page and a PDF have no article text in the page, so the extension fetches it, only when you click **Summarize**, pick **Summarize page** from the right-click menu, press the keyboard shortcut, or ask a question about it.
Auto mode never fetches either; it shows "Click Summarize to read this video's transcript." or "Click Summarize to read this PDF." instead.

- **YouTube.** On a `youtube.com` video page, the extension asks `youtube.com` for the video's captions, using the caption address the page's own player gives.
  The request is made from the page, to the same site, as the page itself would make it (with your YouTube cookies), and only to YouTube's caption address.
  Every request is limited to the page's own site: if YouTube redirected it anywhere else, the browser stops it before it leaves.
  When you have moved to another video inside YouTube and the page's player details are for the earlier one, it first loads the current video's page from `youtube.com` again to find them.
  It prefers captions written in the page's language, then other written captions, then automatic ones.
  If YouTube refuses, the extension reads the transcript from the page's **Show transcript** panel when it is open and was filled for this video (only the captions it shows, not the spoken times screen readers hear), and otherwise asks you to open it (or to reload the page, when the open panel may still show an earlier video's transcript).
  The transcript, the video's title, its channel name, and the start of its description become the text summarized.
- **PDFs.** In Chrome's PDF viewer, the extension loads the PDF again from the address in the tab (from the browser's cache when it can), from the page itself, to the same site, and stops if it is redirected to another one.
  It reads the text with a PDF reader built into the extension (pdf.js), in a hidden page of the extension's own, never in the web page and never anywhere else.
  It reads up to 25 MB and the first 300 pages, and says when a PDF is longer.
  A PDF on your computer (`file://`) is read from your disk by the extension's own background page, because Chrome does not let the page itself read a local file; it reads only the file open in the tab, with the same 25 MB limit, and only when you click.
  This works only if you turn on **Allow access to file URLs** for the extension in Chrome's extension settings, and the extension says so when the file cannot be read with that switch off.
  Firefox's own PDF viewer does not let extensions read PDFs, so the extension does not read them there.

The text is then summarized like a page's: it goes only to the on-device model described above.
It is kept in memory for that tab while the browser runs, so questions about the video or PDF do not fetch it again, and it is dropped when the tab closes or shows another page.

No page content, no page address, no question, no prompt, and no metadata is ever sent to the developer or to any third party.

The extension declares access only to `localhost` and `127.0.0.1`.
It requests no other hosts; the two fetches above are made from the page you are on, to its own site, with no extra permission.
In addition, the address you configure is checked against a list of local hostnames before every request, so page content cannot be sent to a remote server even if the stored setting were altered.

## What the extension stores

Four kinds of data are stored locally in your browser profile.
None is uploaded anywhere.

- **Settings.** The selected engine, its localhost address, the model name, the summary format, your presets (their names and instructions), the length cap, the summary language, and whether auto mode is on with the sites it skips and the sites it runs on (one list for each choice). These persist until you change them or remove the extension.
- **Review prompt state.** On listed store builds (Chrome), a small local record (when this install was first seen, a counter capped at 5 completed summaries, and whether you dismissed or followed the one-time review link) decides when to offer the store review footer once and never show it again after dismissal.
  It contains no page data and is never sent anywhere; clicking **Leave a review** or **Report an issue** opens the Chrome Web Store or GitHub in a normal browser tab.
- **Summaries and questions.** The summary text for each open tab, with its title, address, length in words, format, and model name, and the questions you asked about that page with their answers, kept so that they survive a background restart while your browser is running. A tab's are dropped when it closes, or when the extension next finds it showing another page (when the panel shows that tab, or you summarize or ask there). All of them are cleared when the browser session ends.
- **The text each summary was made from.** The page's extracted text (or your selection), kept beside the summary in the browser's session storage so that **View extracted text** can show what the model read. It is shown only when you open it, kept up to 500,000 characters per tab (the oldest tab's first when many are kept), and cleared with the summary: when the tab closes, shows another page, is summarized again, or the browser session ends.

Removing the extension deletes all of them.

If you use Chrome's built-in model, the model itself is Chrome's, not the extension's: Chrome downloads it once, from Google, when you click **Download model** in the extension's status, stores it with the browser, and shares it with every site and extension that uses it.
The extension never starts that download on its own, and removing the extension does not remove the model; Chrome manages it, and `chrome://on-device-internals` shows it.

## Permissions

- **`activeTab` and `scripting`** let the extension read the article text of the page you asked it to summarize.
- **`storage`** keeps your settings, per-tab summaries and questions, the text each summary was made from, and the small review prompt record, as described above.
- **`sidePanel`** displays the extension's own interface. It does not read page content.
- **`offscreen`** (Chrome) opens a hidden page of the extension's own to read a PDF's text with pdf.js when you summarize a PDF. It opens only for that, and closes when the PDF has been read.
- **`contextMenus`** adds two items to the right-click menu: **Summarize selection** and **Summarize page**. Nothing is read until you click one, and then only what that summary needs.
- **Access to `localhost` and `127.0.0.1`** lets the extension reach the local inference server you run.
- Chrome's built-in model needs no permission; the extension uses Chrome's Prompt API, which runs the model inside the browser.
- The keyboard shortcut needs no permission. Pressing it does what **Summarize page** in the right-click menu does, on the tab you are looking at.

The extension's content script is registered for all sites, because you may ask for a summary of any page you are reading.
It reads the page's article text, its address, or your selection only when the extension asks it to, and otherwise only counts the characters you have selected.
It fetches a video's captions or a PDF only when you ask for a summary or ask a question, as described above.

## Third parties

There are none.
No data is shared with, sold to, or transferred to any third party, and none is used for advertising, profiling, or creditworthiness.

## Children

The extension collects no data from anyone, including children.

## Changes

Any change to this policy will be published in this file, in the extension's public repository, with an updated date above.

## Contact

Questions or concerns: https://github.com/dkobia/offline-tldr/issues
