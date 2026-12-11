// Pure view-model for where auto mode runs: the quick switch under the
// controls, the note on a page auto mode leaves alone, and the site list in
// settings. The rules themselves are in lib/settings.ts; main.ts only paints
// what this returns and sends the edits.

import type { AutoSites, AutoSitesEdit, AutoSitesMode, Settings } from "@offline-tldr/shared";
import { hostToUnicode } from "../lib/punycode";
import { MAX_AUTO_SITES, PUBLIC_SUFFIXES, activeSites, autoSiteRule, normalizeSite, pageHost, siteListFull } from "../lib/settings";

/**
 * A site as the reader writes it: an international name in Unicode. Sites
 * are stored and matched in their ASCII form; only what is shown is decoded.
 */
export function displaySite(site: string): string {
  return hostToUnicode(site);
}

/** A hover title for a shown site: its ASCII form too, when that differs, so a lookalike name can be told apart. */
export function siteTitle(site: string, shown: string = displaySite(site)): string {
  return shown === site ? shown : `${shown} (${site})`;
}

/** The settings menu's modes, in menu order. */
export const AUTO_SITES_MODE_LABELS: Record<AutoSitesMode, string> = {
  except: "Every site except these",
  only: "Only these sites",
};

export const SITES_LIMIT_HINT = `Up to ${MAX_AUTO_SITES} sites.`;

/** Beside the quick switch when its list is full, so the reader sees why it does not change. */
export const QUICK_SWITCH_FULL = "list full";

/** The quick switch for the page on screen: what it says, and whether it is on. */
export interface QuickSwitchView {
  /** The page's host, which the switch's edit names. */
  host: string;
  /** The site the switch turns on or off, as stored. */
  site: string;
  /** The site as shown: an international name in Unicode. */
  display: string;
  /** "Auto-summarize on example.com": the switch's name, with why it cannot change when the list is full. */
  label: string;
  /** The label's hover title: the whole label, with the site's ASCII form when it differs. */
  title: string;
  checked: boolean;
  /**
   * Turning the switch would add the site to the mode's list, which is full:
   * the switch is disabled and says so, rather than snapping back.
   */
  full: boolean;
}

/**
 * The quick switch, shown while auto mode is on and the page on screen is
 * http(s); null otherwise. Unchecked on a page the rules rule out.
 */
export function quickSwitch(settings: Pick<Settings, "autoSummarize" | "autoSites">, url: string | null): QuickSwitchView | null {
  if (!settings.autoSummarize || url === null) {
    return null;
  }
  const rule = autoSiteRule(settings.autoSites, url);
  if (rule === null) {
    return null;
  }
  // Turning the switch adds the page's site in except mode when it is on, and in only mode when it is off.
  const adds = (settings.autoSites.mode === "except") === rule.allowed;
  if (adds && normalizeSite(rule.host) === null) {
    // The page's host cannot be a rule (a public suffix itself): there is nothing to add.
    return null;
  }
  const full = adds && siteListFull(activeSites(settings.autoSites));
  const display = displaySite(rule.site);
  const name = `Auto-summarize on ${display}`;
  const label = full ? `${name}. ${SITES_LIMIT_HINT} Remove one in Settings to change this.` : name;
  const title = display === rule.site ? label : label.replace(name, `Auto-summarize on ${siteTitle(rule.site, display)}`);
  return { host: rule.host, site: rule.site, display, label, title, checked: rule.allowed, full };
}

/**
 * A long site cut from its start to fit: the longest end of it that fits
 * after an ellipsis, so the end that names the site stays. Cut here rather
 * than by CSS, whose start ellipsis leaves a gap after the words before it.
 */
export function fitFromStart(text: string, fits: (shown: string) => boolean): string {
  if (fits(text)) {
    return text;
  }
  const chars = [...text];
  const tail = (count: number): string => `…${chars.slice(chars.length - count).join("")}`;
  // The most characters of the end that fit after the ellipsis.
  let low = 0;
  let high = chars.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(tail(middle))) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return tail(low);
}

/**
 * Whether the quick switch shows on the line under the controls. It takes
 * turns there: the run's status and "Summarize selection" each take its
 * place while they show, so the line never crowds and never moves the card.
 */
export function quickSwitchShown(view: QuickSwitchView | null, line: { runStatus: boolean; selection: boolean }): boolean {
  return view !== null && !line.runStatus && !line.selection;
}

/** The edit the quick switch sends when the reader turns it on or off. */
export function quickSwitchEdit(view: QuickSwitchView, checked: boolean): AutoSitesEdit {
  return { kind: "allow", host: view.host, allow: checked };
}

/**
 * The empty card's line on a page auto mode leaves alone while it is on, in
 * place of the usual guidance; null where auto mode runs (or is off). In
 * except mode the reader paused the site; in only mode it is just not listed.
 */
export function pausedNote(settings: Pick<Settings, "autoSummarize" | "autoSites">, url: string | null): string | null {
  if (!settings.autoSummarize || url === null) {
    return null;
  }
  const rule = autoSiteRule(settings.autoSites, url);
  if (rule === null || rule.allowed) {
    return null;
  }
  const display = displaySite(rule.site);
  return settings.autoSites.mode === "except" ? `Auto-summarize is paused on ${display}.` : `${display} isn’t on your auto-summarize list.`;
}

/** What the site list says while it is empty: what the mode means with nothing on it. */
export function emptySitesText(mode: AutoSitesMode): string {
  return mode === "except" ? "No sites yet, so auto-summarize runs on every site." : "No sites yet, so auto-summarize runs on none. Add the sites it should run on.";
}

/**
 * The sites in the order the list shows them: by the name shown, as the
 * reader's language sorts it, so an international name sits among its
 * neighbours rather than after every ASCII one (its stored form starts
 * with xn--). The stored list keeps its own order.
 */
export function shownSites(sites: readonly string[]): string[] {
  return sites
    .map((site) => ({ site, shown: displaySite(site) }))
    .sort((a, b) => a.shown.localeCompare(b.shown) || (a.site < b.site ? -1 : a.site > b.site ? 1 : 0))
    .map(({ site }) => site);
}

/** Why a typed site was not added, kept with the list it was typed for. */
export interface SiteError {
  text: string;
  list: AutoSitesMode;
}

/** The add error still to show: one typed for the other list is dropped once the mode switches, here or in another window. */
export function keptSiteError(error: SiteError | null, autoSites: AutoSites): SiteError | null {
  return error !== null && error.list === autoSites.mode ? error : null;
}

/** The line under the box: the limit (muted) while the mode's list is full, otherwise an add error typed for this list, otherwise nothing. */
export function siteErrorLine(error: SiteError | null, autoSites: AutoSites): { text: string; muted: boolean } | null {
  if (!canAddSite(autoSites)) {
    return { text: SITES_LIMIT_HINT, muted: true };
  }
  const kept = keptSiteError(error, autoSites);
  return kept === null ? null : { text: kept.text, muted: false };
}

/** Whether another site can be added to the list the mode shows. */
export function canAddSite(autoSites: AutoSites): boolean {
  return !siteListFull(activeSites(autoSites));
}

/**
 * Where focus goes after a site is added: back to the box, or, when the add
 * filled the list and the box is disabled, to the new site's Remove button,
 * so focus never drops to the page.
 */
export function focusAfterAdd(autoSites: AutoSites): "box" | "new-row" {
  return canAddSite(autoSites) ? "box" : "new-row";
}

/** A typed site, ready to add, or why it cannot be. */
export type NewSite = { ok: true; site: string } | { ok: false; error: string };

/** Checks what the reader typed before it is added; the background normalizes it again. */
export function newSite(autoSites: AutoSites, input: string): NewSite {
  if (input.trim().length === 0) {
    return { ok: false, error: "Type a site, like example.com." };
  }
  const site = normalizeSite(input);
  if (site === null) {
    const suffix = typedHost(input);
    return suffix !== null && PUBLIC_SUFFIXES.has(suffix)
      ? { ok: false, error: `${suffix} is shared by many sites. Type one of them, like example.${suffix}.` }
      : { ok: false, error: "That is not a site address. Type one like example.com." };
  }
  if (!site.includes(".") && site !== "localhost" && !site.startsWith("[")) {
    // One label is a whole top-level domain (com) as typed; an intranet host's own page can still be added from its switch.
    return { ok: false, error: "Type a full site name, like example.com. A one-word intranet host is added from the switch on its own page." };
  }
  if (activeSites(autoSites).includes(site)) {
    return { ok: false, error: `${displaySite(site)} is already on the list.` };
  }
  if (!canAddSite(autoSites)) {
    return { ok: false, error: SITES_LIMIT_HINT };
  }
  return { ok: true, site };
}

/** The host a typed entry names, read as `normalizeSite` reads it, or null. */
function typedHost(input: string): string | null {
  const text = input.trim().toLowerCase().replace(/^\*?\./, "");
  return pageHost(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `http://${text}`);
}

/** What applying a site edit needs: the panel's own copy, the background, and auto mode. */
export interface SiteEditDeps {
  /** Applies the edit to the panel's copy at once, so it shows. */
  apply(edit: AutoSitesEdit): void;
  /** Sends the edit to the background; the stored settings after it, or null when a later change supersedes this answer. */
  send(edit: AutoSitesEdit): Promise<Settings | null>;
  /** Takes the stored settings as the panel's own. */
  adopt(settings: Settings): void;
  /** Lets auto mode look at the page again. */
  trigger(): void;
}

/**
 * Applies one site edit: here at once, then in the background over the
 * stored lists. Auto mode looks at the page only once the edit is stored,
 * so the background's check of an auto run reads the edit, not the lists
 * from before it.
 */
export async function applySiteEdit(edit: AutoSitesEdit, deps: SiteEditDeps): Promise<void> {
  deps.apply(edit);
  let stored: Settings | null = null;
  try {
    stored = await deps.send(edit);
  } finally {
    if (stored !== null) {
      deps.adopt(stored);
    }
    deps.trigger();
  }
}

/** The Remove button's accessible name, naming the site. */
export function removeSiteLabel(site: string): string {
  return `Remove ${displaySite(site)}`;
}
