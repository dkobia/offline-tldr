import { describe, expect, it } from "vitest";
import type { AutoSites, AutoSitesEdit, Settings } from "@offline-tldr/shared";
import { DEFAULT_SETTINGS, MAX_AUTO_SITES, editAutoSites } from "../lib/settings";
import {
  AUTO_SITES_MODE_LABELS,
  QUICK_SWITCH_FULL,
  SITES_LIMIT_HINT,
  applySiteEdit,
  canAddSite,
  displaySite,
  emptySitesText,
  fitFromStart,
  focusAfterAdd,
  keptSiteError,
  newSite,
  pausedNote,
  quickSwitch,
  quickSwitchEdit,
  quickSwitchShown,
  removeSiteLabel,
  shownSites,
  siteErrorLine,
  siteTitle,
} from "./auto-sites-view";

const except = (...sites: string[]): AutoSites => ({ mode: "except", except: sites, only: [] });
const only = (...sites: string[]): AutoSites => ({ mode: "only", except: [], only: sites });
const fill = (n: number): string[] => Array.from({ length: n }, (_, i) => `s${i}.example`);

describe("quickSwitch", () => {
  it("shows only while auto mode is on, on an http(s) page", () => {
    expect(quickSwitch({ autoSummarize: false, autoSites: except() }, "https://example.com/")).toBeNull();
    expect(quickSwitch({ autoSummarize: true, autoSites: except() }, null)).toBeNull();
    expect(quickSwitch({ autoSummarize: true, autoSites: except() }, "file:///tmp/a.pdf")).toBeNull();
    expect(quickSwitch({ autoSummarize: true, autoSites: except() }, "chrome://newtab/")).toBeNull();
  });

  it("names the page's own site, checked where auto mode runs", () => {
    expect(quickSwitch({ autoSummarize: true, autoSites: except() }, "https://www.example.com/a")).toEqual({
      host: "www.example.com",
      site: "example.com",
      display: "example.com",
      label: "Auto-summarize on example.com",
      title: "Auto-summarize on example.com",
      checked: true,
      full: false,
    });
    expect(quickSwitch({ autoSummarize: true, autoSites: only() }, "https://example.com/")?.checked).toBe(false);
  });

  it("names the rule that rules a page out, so turning it on says what it turns on", () => {
    expect(quickSwitch({ autoSummarize: true, autoSites: except("example.com") }, "https://mail.example.com/")).toEqual({
      host: "mail.example.com",
      site: "example.com",
      display: "example.com",
      label: "Auto-summarize on example.com",
      title: "Auto-summarize on example.com",
      checked: false,
      full: false,
    });
  });

  it("sends an edit that flips the page, which the stored rules then show", () => {
    const settings = { autoSummarize: true, autoSites: except("example.com") };
    const view = quickSwitch(settings, "https://mail.example.com/");
    expect(view).not.toBeNull();
    if (!view) {
      return;
    }
    const edit = quickSwitchEdit(view, true);
    expect(edit).toEqual({ kind: "allow", host: "mail.example.com", allow: true });
    const after = editAutoSites(settings.autoSites, edit);
    expect(quickSwitch({ autoSummarize: true, autoSites: after }, "https://mail.example.com/")?.checked).toBe(true);
    const off = editAutoSites(after, quickSwitchEdit({ ...view, checked: true }, false));
    expect(off.except).toEqual(["mail.example.com"]);
  });

  it("says the list is full, instead of snapping back, when turning it would add a site to a full list", () => {
    const fullExcept: AutoSites = { mode: "except", except: fill(MAX_AUTO_SITES), only: [] };
    const off = quickSwitch({ autoSummarize: true, autoSites: fullExcept }, "https://example.org/");
    expect(off).toMatchObject({ checked: true, full: true });
    expect(off?.label).toBe(`Auto-summarize on example.org. ${SITES_LIMIT_HINT} Remove one in Settings to change this.`);
    // Turning a page on drops rules, which a full list allows.
    expect(quickSwitch({ autoSummarize: true, autoSites: { ...fullExcept, except: [...fill(MAX_AUTO_SITES - 1), "example.org"] } }, "https://example.org/")).toMatchObject({ checked: false, full: false });
    const fullOnly: AutoSites = { mode: "only", except: [], only: fill(MAX_AUTO_SITES) };
    expect(quickSwitch({ autoSummarize: true, autoSites: fullOnly }, "https://example.org/")).toMatchObject({ checked: false, full: true });
    expect(quickSwitch({ autoSummarize: true, autoSites: fullOnly }, "https://s1.example/")).toMatchObject({ checked: true, full: false });
    // Only the mode's own list counts.
    expect(quickSwitch({ autoSummarize: true, autoSites: { ...fullOnly, mode: "except" } }, "https://example.org/")).toMatchObject({ full: false });
    expect(QUICK_SWITCH_FULL).toBe("list full");
  });

  it("shows an international site in Unicode, and its ASCII form in the title", () => {
    const view = quickSwitch({ autoSummarize: true, autoSites: except("xn--mnchen-3ya.test") }, "https://www.xn--mnchen-3ya.test/");
    expect(view).toMatchObject({
      host: "www.xn--mnchen-3ya.test",
      site: "xn--mnchen-3ya.test",
      display: "münchen.test",
      label: "Auto-summarize on münchen.test",
      title: "Auto-summarize on münchen.test (xn--mnchen-3ya.test)",
    });
    // The edit names the host as stored and matched.
    expect(view && quickSwitchEdit(view, true)).toEqual({ kind: "allow", host: "www.xn--mnchen-3ya.test", allow: true });
  });

  it("offers an intranet host's own page, which is a single label", () => {
    expect(quickSwitch({ autoSummarize: true, autoSites: except() }, "http://wiki/start")).toMatchObject({ site: "wiki", checked: true, full: false });
  });

  it("is not offered where turning it would add a public suffix, which cannot be a site", () => {
    expect(quickSwitch({ autoSummarize: true, autoSites: except() }, "https://gov.uk/")).toBeNull();
    expect(quickSwitch({ autoSummarize: true, autoSites: except() }, "https://www.gov.uk/")).toMatchObject({ site: "www.gov.uk", checked: true });
  });
});

describe("fitFromStart", () => {
  const within = (width: number) => (shown: string) => [...shown].length <= width;

  it("keeps a site that fits as it is", () => {
    expect(fitFromStart("example.com", within(11))).toBe("example.com");
  });

  it("cuts a long site from its start, right up to the ellipsis, keeping as much of its end as fits", () => {
    expect(fitFromStart("a-very-long-host.example.co.uk", within(10))).toBe("…ple.co.uk");
    expect(fitFromStart("a-very-long-host.example.co.uk", within(16))).toBe("…t.example.co.uk");
    // Counted in characters, never splitting one.
    expect(fitFromStart("😀😀😀😀.example", within(10))).toBe("…😀.example");
  });

  it("shows the ellipsis alone when nothing more fits", () => {
    expect(fitFromStart("example.com", within(1))).toBe("…");
    expect(fitFromStart("example.com", within(0))).toBe("…");
  });
});

describe("quickSwitchShown", () => {
  const view = { host: "example.com", site: "example.com", display: "example.com", label: "Auto-summarize on example.com", title: "Auto-summarize on example.com", checked: true, full: false };

  it("takes turns on the line under the controls with the run's status and Summarize selection", () => {
    expect(quickSwitchShown(view, { runStatus: false, selection: false })).toBe(true);
    expect(quickSwitchShown(view, { runStatus: true, selection: false })).toBe(false);
    expect(quickSwitchShown(view, { runStatus: false, selection: true })).toBe(false);
    expect(quickSwitchShown(null, { runStatus: false, selection: false })).toBe(false);
  });
});

describe("pausedNote", () => {
  it("says auto mode is paused on a site the reader ruled out, and that a site is not listed in only mode", () => {
    expect(pausedNote({ autoSummarize: true, autoSites: except("example.com") }, "https://mail.example.com/")).toBe("Auto-summarize is paused on example.com.");
    expect(pausedNote({ autoSummarize: true, autoSites: only("example.com") }, "https://www.other.test/")).toBe("other.test isn’t on your auto-summarize list.");
    expect(pausedNote({ autoSummarize: true, autoSites: except("xn--mnchen-3ya.test") }, "https://xn--mnchen-3ya.test/")).toBe("Auto-summarize is paused on münchen.test.");
    expect(pausedNote({ autoSummarize: true, autoSites: except("example.com") }, "https://example.org/")).toBeNull();
    expect(pausedNote({ autoSummarize: false, autoSites: except("example.com") }, "https://example.com/")).toBeNull();
    expect(pausedNote({ autoSummarize: true, autoSites: only() }, "about:blank")).toBeNull();
    expect(pausedNote({ autoSummarize: true, autoSites: only() }, null)).toBeNull();
  });
});

describe("the site list", () => {
  it("labels every mode", () => {
    expect(Object.keys(AUTO_SITES_MODE_LABELS)).toEqual(["except", "only"]);
  });

  it("says what an empty list means in each mode", () => {
    expect(emptySitesText("except")).toMatch(/runs on every site/);
    expect(emptySitesText("only")).toMatch(/runs on none/);
  });

  it("checks a typed site before adding it", () => {
    expect(newSite(except(), "  https://www.Example.com/news ")).toEqual({ ok: true, site: "example.com" });
    expect(newSite(except(), "   ")).toEqual({ ok: false, error: "Type a site, like example.com." });
    expect(newSite(except(), "not a site")).toMatchObject({ ok: false });
    expect(newSite(except("example.com"), "www.example.com")).toEqual({ ok: false, error: "example.com is already on the list." });
    const full = except(...fill(MAX_AUTO_SITES));
    expect(canAddSite(full)).toBe(false);
    expect(canAddSite(except())).toBe(true);
    expect(canAddSite({ ...full, mode: "only" })).toBe(true);
    expect(newSite(full, "more.example")).toEqual({ ok: false, error: SITES_LIMIT_HINT });
  });

  it("checks against the list the mode shows", () => {
    const both: AutoSites = { mode: "only", except: ["example.com"], only: ["news.example"] };
    expect(newSite(both, "example.com")).toEqual({ ok: true, site: "example.com" });
    expect(newSite(both, "news.example")).toEqual({ ok: false, error: "news.example is already on the list." });
  });

  it("refuses a whole top-level domain typed alone, but takes localhost and IP addresses", () => {
    expect(newSite(except(), "com")).toEqual({ ok: false, error: "Type a full site name, like example.com. A one-word intranet host is added from the switch on its own page." });
    expect(newSite(except(), ".org")).toEqual({ ok: false, error: "Type a full site name, like example.com. A one-word intranet host is added from the switch on its own page." });
    expect(newSite(except(), "wiki")).toEqual({ ok: false, error: "Type a full site name, like example.com. A one-word intranet host is added from the switch on its own page." });
    expect(newSite(except(), "localhost:3000")).toEqual({ ok: true, site: "localhost" });
    expect(newSite(except(), "http://[::1]:8000/")).toEqual({ ok: true, site: "[::1]" });
    expect(newSite(except(), "10.0.0.5")).toEqual({ ok: true, site: "10.0.0.5" });
  });

  it("names an international site in Unicode", () => {
    expect(newSite(except("xn--mnchen-3ya.test"), "münchen.test")).toEqual({ ok: false, error: "münchen.test is already on the list." });
    expect(newSite(except(), "https://münchen.test/")).toEqual({ ok: true, site: "xn--mnchen-3ya.test" });
    expect(displaySite("xn--mnchen-3ya.test")).toBe("münchen.test");
    expect(siteTitle("xn--mnchen-3ya.test")).toBe("münchen.test (xn--mnchen-3ya.test)");
    expect(siteTitle("example.com")).toBe("example.com");
    expect(removeSiteLabel("xn--mnchen-3ya.test")).toBe("Remove münchen.test");
  });

  it("keeps focus on the list when an add fills it and disables the box", () => {
    expect(focusAfterAdd(except("a.example"))).toBe("box");
    expect(focusAfterAdd(except(...fill(MAX_AUTO_SITES)))).toBe("new-row");
  });

  it("explains a public suffix, which many sites share", () => {
    expect(newSite(except(), "gov.uk")).toEqual({ ok: false, error: "gov.uk is shared by many sites. Type one of them, like example.gov.uk." });
    expect(newSite(except(), "https://co.uk/")).toMatchObject({ ok: false, error: expect.stringMatching(/^co\.uk is shared/) });
    expect(newSite(except(), "www.gov.uk")).toEqual({ ok: true, site: "www.gov.uk" });
  });

  it("names the site on its Remove button", () => {
    expect(removeSiteLabel("example.com")).toBe("Remove example.com");
  });

  it("shows the sites in the order of their shown names, and leaves the stored order alone", () => {
    // Stored (ASCII) order: cafe, dog, xn--caf-dma (café), xn--rzte-koa (ärzte), zebra.
    const stored = ["cafe.test", "dog.test", "xn--caf-dma.test", "xn--rzte-koa.test", "zebra.test"];
    expect(shownSites(stored).map(displaySite)).toEqual(["ärzte.test", "cafe.test", "café.test", "dog.test", "zebra.test"]);
    expect(stored).toEqual(["cafe.test", "dog.test", "xn--caf-dma.test", "xn--rzte-koa.test", "zebra.test"]);
  });

  it("orders two sites whose names sort as equal by their stored form, so the order never shifts", () => {
    // café written precomposed and as e plus a combining accent: equal to the collator, distinct as stored.
    const tie = ["xn--caf-dma.test", "xn--cafe-yvc.test"];
    expect(displaySite("xn--caf-dma.test").localeCompare(displaySite("xn--cafe-yvc.test"))).toBe(0);
    expect(shownSites(tie)).toEqual(tie);
    expect(shownSites([...tie].reverse())).toEqual(tie);
  });
});

describe("siteErrorLine", () => {
  it("shows an add error under the list it was typed for", () => {
    const error = { text: "foo.test is already on the list.", list: "except" as const };
    expect(siteErrorLine(error, except("foo.test"))).toEqual({ text: "foo.test is already on the list.", muted: false });
    expect(keptSiteError(error, except("foo.test"))).toBe(error);
  });

  it("drops it once the mode switches, so the other list never shows it", () => {
    const error = { text: "foo.test is already on the list.", list: "except" as const };
    const switched: AutoSites = { mode: "only", except: ["foo.test"], only: [] };
    expect(siteErrorLine(error, switched)).toBeNull();
    expect(keptSiteError(error, switched)).toBeNull();
  });

  it("shows the limit, muted, while the shown list is full, and nothing otherwise", () => {
    expect(siteErrorLine(null, except(...fill(MAX_AUTO_SITES)))).toEqual({ text: SITES_LIMIT_HINT, muted: true });
    expect(siteErrorLine(null, except("a.example"))).toBeNull();
    // The other mode's list is not full: no limit there.
    expect(siteErrorLine(null, { mode: "only", except: fill(MAX_AUTO_SITES), only: [] })).toBeNull();
  });
});

describe("applySiteEdit", () => {
  const edit: AutoSitesEdit = { kind: "allow", host: "mail.example.com", allow: true };
  const stored: Settings = { ...DEFAULT_SETTINGS, autoSummarize: true };

  it("shows the edit at once, and lets auto mode look again only once it is stored and adopted", async () => {
    const calls: string[] = [];
    let release: (settings: Settings | null) => void = () => {};
    const done = applySiteEdit(edit, {
      apply: () => calls.push("apply"),
      send: () => {
        calls.push("send");
        return new Promise((resolve) => (release = resolve));
      },
      adopt: () => calls.push("adopt"),
      trigger: () => calls.push("trigger"),
    });
    expect(calls).toEqual(["apply", "send"]);
    await Promise.resolve();
    expect(calls).toEqual(["apply", "send"]);
    release(stored);
    await done;
    expect(calls).toEqual(["apply", "send", "adopt", "trigger"]);
  });

  it("still lets auto mode look again when the answer is superseded or the send fails", async () => {
    const calls: string[] = [];
    const deps = { apply: () => {}, adopt: () => calls.push("adopt"), trigger: () => calls.push("trigger") };
    await applySiteEdit(edit, { ...deps, send: async () => null });
    expect(calls).toEqual(["trigger"]);
    await expect(applySiteEdit(edit, { ...deps, send: async () => Promise.reject(new Error("gone")) })).rejects.toThrow("gone");
    expect(calls).toEqual(["trigger", "trigger"]);
  });
});
