// Pure policy for a summary run's error in the panel: whether it is a quiet
// note (auto mode on a page it cannot or will not read) or red error copy,
// and the plain words for it. DOM-free so every branch is testable; main.ts paints.

import type { SummarizeErrorCode } from "@offline-tldr/shared";
import { reprobesEngine } from "./chat-view";

export interface RunErrorView {
  /** A quiet note in the resting placeholder rather than an error. */
  quiet: boolean;
  text: string;
  /** The engine itself is in trouble: probe it again so the header says why. */
  reprobe: boolean;
}

export interface RunErrorContext {
  /** Whether auto mode started the run. */
  auto: boolean;
  platform: "chrome" | "firefox";
  /** Whether file:// pages may be read (Chrome's "Allow access to file URLs"); undefined where there is no such switch. */
  fileAccess: boolean | undefined;
  /** The tab's address, when the panel knows it: whether the page looks like a PDF. */
  url?: string | undefined;
}

/** Auto mode on a page with nothing it can summarize. */
export const NOTHING_TO_SUMMARIZE = "Nothing to summarize on this page.";

export function runErrorView(code: SummarizeErrorCode, message: string, { auto, platform, fileAccess, url }: RunErrorContext): RunErrorView {
  // Auto mode visits pages the user never asked to summarize (index pages,
  // browser-internal pages); an unsummarizable page is expected there, so it
  // gets the quiet resting note instead of red error copy. A video or PDF is
  // read only on a click, which the note asks for. Engine failures stay loud
  // in both modes.
  if (auto && (code === "no-content" || code === "page-unsupported")) {
    return { quiet: true, text: NOTHING_TO_SUMMARIZE, reprobe: false };
  }
  if (code === "needs-click") {
    return { quiet: true, text: message, reprobe: false };
  }
  const friendly: Record<SummarizeErrorCode, string> = {
    "page-unsupported": unreadablePage(platform, fileAccess, looksLikePdf(url)),
    "no-content": "No readable article text was found on this page.",
    "engine-unreachable": "The local model server isn’t reachable. Check the status above.",
    "origin-forbidden": "The model server rejected the extension (set OLLAMA_ORIGINS and restart Ollama).",
    unauthorized: "The model server wants an API key, or rejected the one in settings. Check the status above.",
    "model-missing": `The selected model isn’t available on the server: ${message}`,
    "model-unavailable": `${message}. Check the status above.`,
    "empty-summary": "The model finished without writing a summary (thinking models sometimes spend their whole output budget reasoning). Try again, or pick a different model in settings.",
    "selection-too-short": "Select a longer passage to summarize.",
    "needs-click": message,
    // A video or a PDF: the background's words say what went wrong and what to do.
    "transcript-unavailable": message,
    "pdf-unreadable": message,
    "engine-error": `The model server reported an error: ${message}`,
  };
  return { quiet: false, text: friendly[code] ?? message, reprobe: reprobesEngine(code) };
}

/**
 * A page the extension cannot reach: browser-internal and restricted pages,
 * a local file while file access is off (Chrome), or a PDF in Firefox's own
 * viewer, where extensions cannot run (said only of a tab that looks like a
 * PDF, not of every page Firefox keeps the extension out of).
 */
function unreadablePage(platform: "chrome" | "firefox", fileAccess: boolean | undefined, pdf: boolean): string {
  let text = "This page can’t be summarized (browser-internal pages and some restricted sites don’t allow it). If this is a normal website, reload the tab and try again.";
  if (fileAccess === false) {
    text += " For a file on this computer, turn on “Allow access to file URLs” for Offline TL;DR on the browser’s extensions page.";
  }
  if (platform === "firefox" && pdf) {
    text += " Firefox’s own PDF viewer doesn’t let extensions read PDFs yet.";
  }
  return text;
}

/** Whether an address names a PDF: its path ends in ".pdf" (Firefox's viewer keeps the PDF's own address). */
export function looksLikePdf(url: string | undefined): boolean {
  if (url === undefined) {
    return false;
  }
  try {
    return /\.pdf$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
