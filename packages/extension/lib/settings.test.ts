import { describe, expect, it } from "vitest";
import type { AutoSites } from "@offline-tldr/shared";
import { MAX_PRESET_INSTRUCTIONS, MAX_PRESET_NAME, MAX_PRESETS } from "@offline-tldr/core";
import {
  DEFAULT_SETTINGS,
  MAX_AUTO_SITES,
  acceptsApiKey,
  autoAllowedOn,
  autoSiteRule,
  editAutoSites,
  normalizeAutoSites,
  normalizeSite,
  pageHost,
  siteCovers,
  siteListFull,
  PUBLIC_SUFFIXES,
  availableEngines,
  defaultSettings,
  formChanges,
  isLocalEndpoint,
  isModelAvailable,
  isServerEngine,
  normalizePresets,
  normalizeSettings,
  presetFormat,
  presetIdOf,
  resolveFormat,
  resolveLanguage,
  summaryLanguageOptions,
} from "./settings";

describe("isModelAvailable", () => {
  it("matches exact names and, for Ollama only, the implicit :latest tag", () => {
    expect(isModelAvailable("llama3.2:latest", ["llama3.2:latest"], "ollama")).toBe(true);
    expect(isModelAvailable("llama3.2", ["llama3.2:latest", "phi3:latest"], "ollama")).toBe(true);
    expect(isModelAvailable("phi3", ["phi3"], "lmstudio")).toBe(true);
  });

  it("requires exact ids on OpenAI-compatible engines", () => {
    expect(isModelAvailable("foo", ["foo:latest"], "lmstudio")).toBe(false);
    expect(isModelAvailable("foo", ["foo:latest"], "custom")).toBe(false);
    expect(isModelAvailable("foo:latest", ["foo:latest"], "lmstudio")).toBe(true);
  });

  it("does not match other tags or different models", () => {
    expect(isModelAvailable("llama3.2", ["llama3.2:8b"], "ollama")).toBe(false);
    expect(isModelAvailable("llama3.2", ["llama3.2-vision:latest"], "ollama")).toBe(false);
    expect(isModelAvailable("mistral", ["llama3.2:latest"], "ollama")).toBe(false);
  });

  it("treats an empty model list as unknown rather than missing", () => {
    expect(isModelAvailable("anything", [], "ollama")).toBe(true);
    expect(isModelAvailable("anything", [], "custom")).toBe(true);
  });
});

describe("isLocalEndpoint", () => {
  it("accepts localhost variants over http and https", () => {
    expect(isLocalEndpoint("http://localhost:11434")).toBe(true);
    expect(isLocalEndpoint("http://127.0.0.1:1234")).toBe(true);
    expect(isLocalEndpoint("https://localhost")).toBe(true);
  });

  it("rejects remote hosts, other protocols, and garbage", () => {
    expect(isLocalEndpoint("http://example.com")).toBe(false);
    expect(isLocalEndpoint("http://192.168.1.10:11434")).toBe(false);
    expect(isLocalEndpoint("http://[::1]:8080")).toBe(false);
    expect(isLocalEndpoint("http://localhost.evil.com")).toBe(false);
    expect(isLocalEndpoint("ws://localhost:11434")).toBe(false);
    expect(isLocalEndpoint("file:///etc/passwd")).toBe(false);
    expect(isLocalEndpoint("not a url")).toBe(false);
    expect(isLocalEndpoint("")).toBe(false);
  });
});

describe("normalizeSettings", () => {
  it("returns defaults for empty or malformed input", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings("nonsense")).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps a valid settings object intact, minus trailing slashes", () => {
    const settings = {
      engine: "lmstudio",
      endpoint: "http://localhost:1234/",
      model: "phi3",
      apiKey: "sk-local",
      format: "preset:p1",
      presets: [{ id: "p1", name: "Simple", instructions: "Explain it simply." }],
      maxWords: 200,
      autoSummarize: true,
      autoSites: { mode: "only", except: ["mail.example"], only: ["example.com", "news.example"] },
      summaryLanguage: "zh-Hant",
    };
    expect(normalizeSettings(settings)).toEqual({ ...settings, endpoint: "http://localhost:1234" });
  });

  it("replaces a non-local endpoint with the engine default", () => {
    const settings = normalizeSettings({ engine: "ollama", endpoint: "http://example.com" });
    expect(settings.endpoint).toBe("http://localhost:11434");
  });

  it("clamps maxWords into range", () => {
    expect(normalizeSettings({ maxWords: 5 }).maxWords).toBe(30);
    expect(normalizeSettings({ maxWords: 10_000 }).maxWords).toBe(600);
    expect(normalizeSettings({ maxWords: NaN }).maxWords).toBe(DEFAULT_SETTINGS.maxWords);
  });

  it("falls back per field on invalid values", () => {
    const settings = normalizeSettings({ engine: "cloud", format: "haiku", model: 42 });
    expect(settings.engine).toBe("ollama");
    expect(settings.format).toBe("bullets");
    expect(settings.model).toBe("");
  });

  it("falls back to the platform's defaults, and keeps a saved engine whatever they are", () => {
    const builtIn = defaultSettings(true);
    expect(normalizeSettings(undefined, builtIn)).toEqual(builtIn);
    expect(normalizeSettings({ engine: "cloud" }, builtIn).engine).toBe("builtin");
    expect(normalizeSettings({ engine: "ollama", model: "llama3.2" }, builtIn)).toMatchObject({ engine: "ollama", model: "llama3.2" });
    expect(normalizeSettings({ engine: "builtin" })).toMatchObject({ engine: "builtin", endpoint: "http://localhost:11434" });
  });

  it("defaults oMLX to the address it listens on", () => {
    expect(normalizeSettings({ engine: "omlx" }).endpoint).toBe("http://127.0.0.1:8000");
  });

  it("keeps a trimmed API key only for engines that take one", () => {
    expect(normalizeSettings({ engine: "omlx", apiKey: "  key  " }).apiKey).toBe("key");
    expect(normalizeSettings({ engine: "llamacpp", apiKey: "key" }).apiKey).toBe("key");
    expect(normalizeSettings({ engine: "ollama", apiKey: "key" }).apiKey).toBe("");
    expect(normalizeSettings({ engine: "builtin", apiKey: "key" }).apiKey).toBe("");
    expect(normalizeSettings({ engine: "omlx", apiKey: 42 }).apiKey).toBe("");
    expect(normalizeSettings({ engine: "omlx" }).apiKey).toBe("");
  });

  it("coerces autoSummarize to a real boolean, defaulting off", () => {
    expect(normalizeSettings({}).autoSummarize).toBe(false);
    expect(normalizeSettings({ autoSummarize: true }).autoSummarize).toBe(true);
    expect(normalizeSettings({ autoSummarize: "yes" }).autoSummarize).toBe(false);
    expect(normalizeSettings({ autoSummarize: 1 }).autoSummarize).toBe(false);
  });
});

describe("presets", () => {
  const preset = (id: string, name = `Preset ${id}`, instructions = "Explain it simply.") => ({ id, name, instructions });

  it("normalizes settings stored before presets existed", () => {
    const old = { engine: "lmstudio", endpoint: "http://localhost:1234", model: "phi3", apiKey: "", format: "one-liner", maxWords: 120, autoSummarize: false };
    expect(normalizeSettings(old)).toEqual({ ...old, presets: [], summaryLanguage: "", autoSites: { mode: "except", except: [], only: [] } });
    expect(normalizeSettings({ format: "executive" })).toMatchObject({ format: "executive", presets: [] });
  });

  it("keeps valid presets in order, trimmed", () => {
    expect(normalizePresets([preset("a", "  One  ", "  Do one.  "), preset("b")])).toEqual([preset("a", "One", "Do one."), preset("b")]);
  });

  it("drops invalid presets and keeps the rest", () => {
    const raw = [
      preset("ok"),
      "nonsense",
      null,
      { id: "no-name", instructions: "x" },
      preset("blank", "   "),
      preset("empty", "Empty", "  "),
      preset("long-name", "n".repeat(MAX_PRESET_NAME + 1)),
      preset("long-text", "Long", "x".repeat(MAX_PRESET_INSTRUCTIONS + 1)),
      { id: 7, name: "Number id", instructions: "x" },
      preset("", "No id"),
      preset("ok", "Duplicate id"),
      preset("edge", "n".repeat(MAX_PRESET_NAME), "x".repeat(MAX_PRESET_INSTRUCTIONS)),
    ];
    expect(normalizePresets(raw).map((entry) => entry.id)).toEqual(["ok", "edge"]);
    expect(normalizePresets("nonsense")).toEqual([]);
    expect(normalizePresets({ 0: preset("a") })).toEqual([]);
  });

  it("keeps at most MAX_PRESETS", () => {
    const many = Array.from({ length: MAX_PRESETS + 3 }, (_, i) => preset(`p${i}`));
    expect(normalizePresets(many)).toEqual(many.slice(0, MAX_PRESETS));
    // A dropped entry does not take a place.
    expect(normalizePresets([preset("bad", ""), ...many]).at(-1)?.id).toBe(`p${MAX_PRESETS - 1}`);
  });

  it("keeps a format that names a kept preset and falls back to bullet points otherwise", () => {
    const presets = [preset("a"), preset("b")];
    expect(normalizeSettings({ presets, format: "preset:b" }).format).toBe("preset:b");
    expect(normalizeSettings({ presets, format: "preset:gone" }).format).toBe("bullets");
    expect(normalizeSettings({ presets: [preset("a", "")], format: "preset:a" }).format).toBe("bullets");
    expect(normalizeSettings({ format: "preset:a" }).format).toBe("bullets");
    expect(normalizeSettings({ presets, format: "preset:" }).format).toBe("bullets");
    expect(normalizeSettings({ presets, format: "custom" }).format).toBe("bullets");
    expect(normalizeSettings({ presets, format: "toString" }).format).toBe("bullets");
  });

  it("names a preset in the format menu by id", () => {
    expect(presetFormat("abc")).toBe("preset:abc");
    expect(presetIdOf("preset:abc")).toBe("abc");
    expect(presetIdOf("bullets")).toBeNull();
  });
});

describe("resolveFormat", () => {
  const presets = [{ id: "a", name: "Simple", instructions: "Explain it simply." }];

  it("asks for a built-in format as it is", () => {
    expect(resolveFormat({ format: "executive", presets })).toEqual({ format: "executive" });
    expect(resolveFormat(DEFAULT_SETTINGS)).toEqual({ format: "bullets" });
  });

  it("asks for a custom summary with the chosen preset's instructions", () => {
    expect(resolveFormat({ format: "preset:a", presets })).toEqual({ format: "custom", instructions: "Explain it simply." });
  });

  it("reads a preset that is gone as bullet points", () => {
    expect(resolveFormat({ format: "preset:gone", presets })).toEqual({ format: "bullets" });
  });
});

describe("defaultSettings", () => {
  it("is the built-in model where the browser has one and Ollama elsewhere", () => {
    expect(defaultSettings(true)).toEqual({ ...DEFAULT_SETTINGS, engine: "builtin" });
    expect(defaultSettings(false)).toEqual(DEFAULT_SETTINGS);
  });
});

describe("availableEngines", () => {
  it("offers the built-in model first, and only where the browser has one", () => {
    expect(availableEngines(true)).toEqual(["builtin", "ollama", "lmstudio", "llamacpp", "omlx", "custom"]);
    expect(availableEngines(false)).toEqual(["ollama", "lmstudio", "llamacpp", "omlx", "custom"]);
  });
});

describe("acceptsApiKey", () => {
  it("is the OpenAI-compatible servers: not Ollama, which has no auth, nor the built-in model", () => {
    expect(acceptsApiKey("omlx")).toBe(true);
    expect(acceptsApiKey("lmstudio")).toBe(true);
    expect(acceptsApiKey("llamacpp")).toBe(true);
    expect(acceptsApiKey("custom")).toBe(true);
    expect(acceptsApiKey("ollama")).toBe(false);
    expect(acceptsApiKey("builtin")).toBe(false);
  });
});

describe("isServerEngine", () => {
  it("is every engine but the built-in model", () => {
    expect(isServerEngine("builtin")).toBe(false);
    expect(isServerEngine("ollama")).toBe(true);
    expect(isServerEngine("custom")).toBe(true);
  });
});

describe("summary language", () => {
  it("defaults to the page's own language, also for settings stored before the setting existed", () => {
    expect(DEFAULT_SETTINGS.summaryLanguage).toBe("");
    expect(normalizeSettings({ engine: "ollama", model: "llama3.2" }).summaryLanguage).toBe("");
  });

  it("keeps a code on the list and drops anything else to the page's own", () => {
    expect(normalizeSettings({ summaryLanguage: "ja" }).summaryLanguage).toBe("ja");
    expect(normalizeSettings({ summaryLanguage: "zh-Hans" }).summaryLanguage).toBe("zh-Hans");
    for (const value of ["xx", "DE", "de-DE", "German", " de", "toString", "__proto__", 7, null, true, {}]) {
      expect(normalizeSettings({ summaryLanguage: value }).summaryLanguage, String(value)).toBe("");
    }
  });

  it("puts the language on the request only when one is chosen", () => {
    expect(resolveLanguage({ summaryLanguage: "es" })).toEqual({ language: "es" });
    expect(resolveLanguage({ summaryLanguage: "" })).toEqual({});
    expect(resolveLanguage({ summaryLanguage: "xx" })).toEqual({});
  });

  it("lists the page's own language first, then each language by its native name, with the English name where it differs", () => {
    const options = summaryLanguageOptions();
    expect(options[0]).toEqual({ value: "", label: "Same as the page" });
    expect(options).toContainEqual({ value: "en", label: "English" });
    expect(options).toContainEqual({ value: "de", label: "Deutsch (German)" });
    expect(options).toContainEqual({ value: "zh-Hans", label: "简体中文 (Simplified Chinese)" });
    expect(options.slice(1).every((option) => normalizeSettings({ summaryLanguage: option.value }).summaryLanguage === option.value)).toBe(true);
  });
});

describe("formChanges", () => {
  it("carries only the form's own fields, never the ones that apply at once", () => {
    const settings = normalizeSettings({ format: "executive", autoSummarize: true, summaryLanguage: "de", maxWords: 200 }, defaultSettings(false));
    const changes = formChanges(settings);
    expect(Object.keys(changes).sort()).toEqual(["apiKey", "endpoint", "engine", "maxWords", "model", "presets"]);
    expect(changes.maxWords).toBe(200);
  });
});

describe("auto sites", () => {
  it("reads a typed site, URL, or host as the bare lowercase host", () => {
    expect(normalizeSite("Example.com")).toBe("example.com");
    expect(normalizeSite("  https://www.Example.com:8443/path?q=1#top ")).toBe("example.com");
    expect(normalizeSite("http://mail.example.com/")).toBe("mail.example.com");
    expect(normalizeSite("www.example.co.uk/news")).toBe("example.co.uk");
    expect(normalizeSite("*.example.com")).toBe("example.com");
    expect(normalizeSite(".example.com")).toBe("example.com");
    expect(normalizeSite("example.com.")).toBe("example.com");
    expect(normalizeSite("my_host.example.com")).toBe("my_host.example.com");
    // An international name as the URL parser spells it, so it matches the page's host.
    expect(normalizeSite("bücher.example")).toBe("xn--bcher-kva.example");
  });

  it("keeps localhost and IP addresses as written, and www. when nothing else is left", () => {
    expect(normalizeSite("localhost:3000")).toBe("localhost");
    expect(normalizeSite("http://127.0.0.1:8080/x")).toBe("127.0.0.1");
    expect(normalizeSite("192.168.1.20")).toBe("192.168.1.20");
    expect(normalizeSite("http://[::1]:8000/")).toBe("[::1]");
    expect(normalizeSite("www.com")).toBe("www.com");
    expect(normalizeSite("www")).toBe("www");
  });

  it("never widens a rule to a public suffix: keeps www. before one, and refuses one typed alone", () => {
    expect(normalizeSite("www.gov.uk")).toBe("www.gov.uk");
    expect(normalizeSite("https://www.co.uk/")).toBe("www.co.uk");
    expect(normalizeSite("www.example.gov.uk")).toBe("example.gov.uk");
    for (const suffix of ["gov.uk", "co.uk", "*.com.au", "https://co.jp/"]) {
      expect(normalizeSite(suffix), suffix).toBeNull();
    }
    for (const suffix of PUBLIC_SUFFIXES) {
      expect(suffix.split(".").length, suffix).toBeGreaterThan(1);
    }
    // A page on such a host names itself, never the suffix.
    expect(autoSiteRule({ mode: "except", except: [], only: [] }, "https://www.gov.uk/")?.site).toBe("www.gov.uk");
  });

  it("rejects what names no web host", () => {
    for (const input of ["", "   ", "not a site", "exa mple.com", "999.1.1.1", "-example.com", "example..com", "ftp://example.com", "file:///tmp/a.html", "about:blank", "a".repeat(64) + ".com", `${"a.".repeat(127)}com`]) {
      expect(normalizeSite(input), input).toBeNull();
    }
  });

  it("covers a site and its subdomains, never a lookalike, and an IP only exactly", () => {
    expect(siteCovers("example.com", "example.com")).toBe(true);
    expect(siteCovers("example.com", "mail.example.com")).toBe(true);
    expect(siteCovers("example.com", "www.example.com")).toBe(true);
    expect(siteCovers("example.com", "badexample.com")).toBe(false);
    expect(siteCovers("example.com", "example.com.evil.test")).toBe(false);
    expect(siteCovers("mail.example.com", "example.com")).toBe(false);
    expect(siteCovers("1.1.1", "10.1.1.1")).toBe(false);
  });

  it("reads a page's host only for http(s) pages", () => {
    expect(pageHost("https://WWW.Example.com./a")).toBe("www.example.com");
    expect(pageHost("file:///tmp/a.pdf")).toBeNull();
    expect(pageHost("chrome://extensions")).toBeNull();
    expect(pageHost("nonsense")).toBeNull();
  });

  it("normalizes each mode's stored list: deduplicated, sorted, capped, and the default for any other shape", () => {
    expect(normalizeAutoSites({ mode: "only", except: ["mail.example"], only: ["www.b.com", "A.com", "b.com", 4, "bad site", null] })).toEqual({
      mode: "only",
      except: ["mail.example"],
      only: ["a.com", "b.com"],
    });
    expect(normalizeAutoSites({ mode: "except", except: ["a.com"] })).toEqual({ mode: "except", except: ["a.com"], only: [] });
    const many = Array.from({ length: MAX_AUTO_SITES + 5 }, (_, i) => `site${String(i).padStart(3, "0")}.com`);
    expect(normalizeAutoSites({ mode: "except", except: many, only: many }).except).toHaveLength(MAX_AUTO_SITES);
    // Lists under an unknown mode, or one list shared by both modes, are dropped, never read under the wrong mode.
    for (const raw of [undefined, null, "only", [], { mode: "never", except: ["a.com"] }, { except: ["a.com"] }, { mode: "only", sites: ["a.com"] }, { mode: "except" }]) {
      expect(normalizeAutoSites(raw), JSON.stringify(raw)).toEqual({ mode: "except", except: [], only: [] });
    }
    expect(normalizeSettings({}).autoSites).toEqual({ mode: "except", except: [], only: [] });
    expect(normalizeSettings({ autoSites: { mode: "only", except: [], only: ["https://news.example/"] } }).autoSites).toEqual({ mode: "only", except: [], only: ["news.example"] });
  });

  it("runs everywhere by default, nowhere on the except list in except mode, and only on the only list in only mode", () => {
    const none: AutoSites = { mode: "except", except: [], only: [] };
    expect(autoAllowedOn("https://example.com/a", none)).toBe(true);
    const except: AutoSites = { mode: "except", except: ["example.com"], only: ["example.org"] };
    expect(autoAllowedOn("https://mail.example.com/inbox", except)).toBe(false);
    expect(autoAllowedOn("https://example.org/", except)).toBe(true);
    expect(autoAllowedOn("https://example.net/", except)).toBe(true);
    const only: AutoSites = { ...except, mode: "only" };
    expect(autoAllowedOn("https://www.example.org/", only)).toBe(true);
    expect(autoAllowedOn("https://example.com/", only)).toBe(false);
    expect(autoAllowedOn("https://example.net/", only)).toBe(false);
    expect(autoAllowedOn("https://example.org/", { mode: "only", except: ["example.org"], only: [] })).toBe(false);
    // Never on a page that is not http(s), whatever the rules.
    expect(autoAllowedOn("file:///tmp/a.html", none)).toBe(false);
  });

  it("names a page by the broadest rule on the mode's list that covers it, or by its own site", () => {
    const sites: AutoSites = { mode: "except", except: ["a.example.com", "example.com"], only: [] };
    expect(autoSiteRule(sites, "https://b.a.example.com/")).toEqual({ host: "b.a.example.com", site: "example.com", allowed: false });
    expect(autoSiteRule(sites, "https://www.example.org/")).toEqual({ host: "www.example.org", site: "example.org", allowed: true });
    expect(autoSiteRule({ ...sites, mode: "only" }, "https://b.a.example.com/")).toEqual({ host: "b.a.example.com", site: "b.a.example.com", allowed: false });
    expect(autoSiteRule(sites, "about:blank")).toBeNull();
  });

  describe("editAutoSites", () => {
    const except: AutoSites = { mode: "except", except: ["example.com", "news.example"], only: ["docs.example"] };
    const only: AutoSites = { ...except, mode: "only" };

    it("switches the mode, and each mode keeps its own list", () => {
      const switched = editAutoSites(except, { kind: "mode", mode: "only" });
      expect(switched).toEqual(only);
      // The sites kept off in except mode never become the only ones auto mode runs on.
      expect(autoAllowedOn("https://example.com/", switched)).toBe(false);
      expect(autoAllowedOn("https://docs.example/", switched)).toBe(true);
      expect(editAutoSites(switched, { kind: "mode", mode: "except" })).toEqual(except);
      expect(editAutoSites(except, { kind: "mode", mode: "except" })).toBe(except);
    });

    it("adds a site normalized, once, to the list named, and not past the limit", () => {
      expect(editAutoSites(except, { kind: "add", list: "except", site: "https://www.Alpha.example/x" }).except).toEqual(["alpha.example", "example.com", "news.example"]);
      expect(editAutoSites(except, { kind: "add", list: "only", site: "alpha.example" })).toEqual({ ...except, only: ["alpha.example", "docs.example"] });
      expect(editAutoSites(except, { kind: "add", list: "except", site: "EXAMPLE.com" })).toBe(except);
      expect(editAutoSites(except, { kind: "add", list: "except", site: "not a site" })).toBe(except);
      expect(editAutoSites(except, { kind: "add", list: "except", site: "gov.uk" })).toBe(except);
      const full: AutoSites = { mode: "except", except: Array.from({ length: MAX_AUTO_SITES }, (_, i) => `s${i}.example`), only: [] };
      expect(siteListFull(full.except)).toBe(true);
      expect(editAutoSites(full, { kind: "add", list: "except", site: "more.example" })).toBe(full);
      // The other mode's list is not full.
      expect(editAutoSites(full, { kind: "add", list: "only", site: "more.example" }).only).toEqual(["more.example"]);
    });

    it("removes a site from the list named", () => {
      expect(editAutoSites(except, { kind: "remove", list: "except", site: "news.example" }).except).toEqual(["example.com"]);
      expect(editAutoSites(except, { kind: "remove", list: "only", site: "news.example" })).toBe(except);
      expect(editAutoSites(except, { kind: "remove", list: "except", site: "other.example" })).toBe(except);
    });

    it("turns a page on or off in except mode: drops every rule that covers it, or adds its site", () => {
      const nested: AutoSites = { mode: "except", except: ["a.example.com", "example.com", "other.example"], only: ["a.example.com"] };
      expect(editAutoSites(nested, { kind: "allow", host: "b.a.example.com", allow: true })).toEqual({ ...nested, except: ["other.example"] });
      expect(editAutoSites(except, { kind: "allow", host: "www.example.org", allow: false }).except).toEqual(["example.com", "example.org", "news.example"]);
      // Already as asked: nothing changes.
      expect(editAutoSites(except, { kind: "allow", host: "mail.example.com", allow: false })).toBe(except);
      expect(editAutoSites(except, { kind: "allow", host: "example.org", allow: true })).toBe(except);
    });

    it("turns a page on or off in only mode: adds its site, or drops every rule that covers it", () => {
      expect(editAutoSites(only, { kind: "allow", host: "www.example.org", allow: true })).toEqual({ ...only, only: ["docs.example", "example.org"] });
      expect(editAutoSites(only, { kind: "allow", host: "api.docs.example", allow: false })).toEqual({ ...only, only: [] });
      expect(editAutoSites(only, { kind: "allow", host: "docs.example", allow: true })).toBe(only);
    });

    it("reads the host as a page's URL gives it: no port or path, an international name as the parser spells it", () => {
      const ported: AutoSites = { mode: "except", except: ["example.com", "xn--bcher-kva.example"], only: [] };
      expect(editAutoSites(ported, { kind: "allow", host: "Mail.Example.com:8443", allow: true }).except).toEqual(["xn--bcher-kva.example"]);
      expect(editAutoSites(ported, { kind: "allow", host: "bücher.example/shelf", allow: true }).except).toEqual(["example.com"]);
      expect(editAutoSites(except, { kind: "allow", host: "example.org:8080", allow: false }).except).toEqual(["example.com", "example.org", "news.example"]);
    });

    it("does not add past the limit when a page is turned off", () => {
      const full: AutoSites = { mode: "except", except: Array.from({ length: MAX_AUTO_SITES }, (_, i) => `s${i}.example`), only: [] };
      expect(editAutoSites(full, { kind: "allow", host: "example.org", allow: false })).toBe(full);
    });

    it("ignores a malformed edit", () => {
      for (const edit of [
        undefined,
        {},
        { kind: "mode", mode: "never" },
        { kind: "allow", host: "bad host", allow: true },
        { kind: "allow", host: "example.org" },
        { kind: "allow", host: 5, allow: true },
        { kind: "remove", list: "except", site: 5 },
        { kind: "remove", site: "example.com" },
        { kind: "add", list: "never", site: "a.example" },
      ]) {
        expect(editAutoSites(except, edit as never), JSON.stringify(edit)).toBe(except);
      }
    });
  });
});
