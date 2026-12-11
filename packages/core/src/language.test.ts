import { describe, expect, it } from "vitest";
import { SUMMARY_LANGUAGES, summaryLanguage, summaryLanguageName } from "./language";

describe("SUMMARY_LANGUAGES", () => {
  it("has unique codes, each with an English and a native name", () => {
    expect(new Set(SUMMARY_LANGUAGES.map((language) => language.code)).size).toBe(SUMMARY_LANGUAGES.length);
    for (const language of SUMMARY_LANGUAGES) {
      expect(language.code).toMatch(/^[a-z]{2}(-[A-Z][a-z]{3})?$/);
      expect(language.name.trim()).toBe(language.name);
      expect(language.native.length).toBeGreaterThan(0);
    }
  });

  it("covers the languages the plan lists", () => {
    expect(SUMMARY_LANGUAGES.map((language) => language.code)).toEqual([
      "en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "uk", "tr", "ar", "hi", "id", "ja", "ko", "zh-Hans", "zh-Hant", "sw", "vi",
    ]);
  });
});

describe("summaryLanguageName", () => {
  it("names a code on the list in English", () => {
    expect(summaryLanguageName("de")).toBe("German");
    expect(summaryLanguageName("zh-Hant")).toBe("Traditional Chinese");
    expect(summaryLanguage("ja")?.native).toBe("日本語");
  });

  it("names nothing for the article's own language or a code not on the list", () => {
    for (const code of [undefined, "", "xx", "DE", "de-DE", "zh", "toString", "constructor", "__proto__"]) {
      expect(summaryLanguageName(code), String(code)).toBeUndefined();
    }
  });
});
