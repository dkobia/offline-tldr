import { describe, expect, it } from "vitest";
import { MAX_PRESET_INSTRUCTIONS, MAX_PRESET_NAME, MAX_PRESETS } from "@offline-tldr/core";
import {
  DEFAULT_SETTINGS,
  acceptsApiKey,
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
    expect(normalizeSettings(old)).toEqual({ ...old, presets: [], summaryLanguage: "" });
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
