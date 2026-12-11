# Privacy Policy

**Offline TL;DR**

Last updated: 11 December 2026

## Summary

Offline TL;DR does not collect, transmit, store, or sell any personal data.
There are no analytics, no error reporting, no accounts, and no servers operated by the developer.
The extension communicates only with software running on your own computer.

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

No page content, no page address, no question, no prompt, and no metadata is ever sent to the developer or to any third party.

The extension declares access only to `localhost` and `127.0.0.1`.
It requests no other hosts.
In addition, the address you configure is checked against a list of local hostnames before every request, so page content cannot be sent to a remote server even if the stored setting were altered.

## What the extension stores

Two kinds of data are stored locally in your browser profile.
Neither is uploaded anywhere.

- **Settings.** The selected engine, its localhost address, the model name, the summary format, your presets (their names and instructions), and the length cap. These persist until you change them or remove the extension.
- **Summaries and questions.** The summary text for each open tab, and the questions you asked about that page with their answers, kept so that they survive a background restart while your browser is running. A tab's are dropped when it closes, or when the extension next finds it showing another page (when the panel shows that tab, or you summarize or ask there). All of them are cleared when the browser session ends.

Removing the extension deletes both.

If you use Chrome's built-in model, the model itself is Chrome's, not the extension's: Chrome downloads it once, from Google, when you click **Download model** in the extension's status, stores it with the browser, and shares it with every site and extension that uses it.
The extension never starts that download on its own, and removing the extension does not remove the model; Chrome manages it, and `chrome://on-device-internals` shows it.

## Permissions

- **`activeTab` and `scripting`** let the extension read the article text of the page you asked it to summarize.
- **`storage`** keeps your settings and per-tab summaries and questions, as described above.
- **`sidePanel`** displays the extension's own interface. It does not read page content.
- **`contextMenus`** adds two items to the right-click menu: **Summarize selection** and **Summarize page**. Nothing is read until you click one, and then only what that summary needs.
- **Access to `localhost` and `127.0.0.1`** lets the extension reach the local inference server you run.
- Chrome's built-in model needs no permission; the extension uses Chrome's Prompt API, which runs the model inside the browser.

The extension's content script is registered for all sites, because you may ask for a summary of any page you are reading.
It reads the page's article text, its address, or your selection only when the extension asks it to, and otherwise only counts the characters you have selected.

## Third parties

There are none.
No data is shared with, sold to, or transferred to any third party, and none is used for advertising, profiling, or creditworthiness.

## Children

The extension collects no data from anyone, including children.

## Changes

Any change to this policy will be published in this file, in the extension's public repository, with an updated date above.

## Contact

Questions or concerns: https://github.com/dkobia/offline-tldr/issues
