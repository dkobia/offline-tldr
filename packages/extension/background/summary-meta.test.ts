import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { formatLabel, modelLabel, runMeta } from "./summary-meta";

describe("summary meta", () => {
  it("names a built-in format by its menu label and a preset by its name", () => {
    expect(formatLabel({ format: "bullets", presets: [] })).toBe("Bullet points");
    expect(formatLabel({ format: "one-liner", presets: [] })).toBe("One-liner");
    const presets = [{ id: "p1", name: "Explain simply", instructions: "Explain it simply." }];
    expect(formatLabel({ format: "preset:p1", presets })).toBe("Explain simply");
  });

  it("names a preset that is gone as the bullet points it falls back to", () => {
    expect(formatLabel({ format: "preset:gone", presets: [] })).toBe("Bullet points");
  });

  it("names the built-in model, a server's model, or the server when no model is named", () => {
    expect(modelLabel({ engine: "builtin", model: "ignored" })).toBe("Gemini Nano");
    expect(modelLabel({ engine: "lmstudio", model: " google/gemma-4-e4b " })).toBe("google/gemma-4-e4b");
    expect(modelLabel({ engine: "ollama", model: "" })).toBe("Ollama");
  });

  it("gives a run's format and model together", () => {
    expect(runMeta({ ...DEFAULT_SETTINGS, engine: "ollama", model: "llama3.2", format: "executive" })).toEqual({ format: "Executive summary", model: "llama3.2" });
  });
});
