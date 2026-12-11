// The languages a summary can be written in, when the reader picks one
// instead of the article's own. A fixed list, so the prompt always names a
// language the model knows by its English name, and the settings keep only
// a code from it.

export interface SummaryLanguage {
  /** BCP 47 tag, as stored in the settings and declared to the browser's built-in model. */
  readonly code: string;
  /** The name the prompt uses ("Write the summary in German."). */
  readonly name: string;
  /** The name in the language itself, for the settings menu. */
  readonly native: string;
}

/** Widely supported languages, in the order the settings menu lists them. */
export const SUMMARY_LANGUAGES: readonly SummaryLanguage[] = [
  { code: "en", name: "English", native: "English" },
  { code: "es", name: "Spanish", native: "Español" },
  { code: "fr", name: "French", native: "Français" },
  { code: "de", name: "German", native: "Deutsch" },
  { code: "it", name: "Italian", native: "Italiano" },
  { code: "pt", name: "Portuguese", native: "Português" },
  { code: "nl", name: "Dutch", native: "Nederlands" },
  { code: "pl", name: "Polish", native: "Polski" },
  { code: "ru", name: "Russian", native: "Русский" },
  { code: "uk", name: "Ukrainian", native: "Українська" },
  { code: "tr", name: "Turkish", native: "Türkçe" },
  { code: "ar", name: "Arabic", native: "العربية" },
  { code: "hi", name: "Hindi", native: "हिन्दी" },
  { code: "id", name: "Indonesian", native: "Bahasa Indonesia" },
  { code: "ja", name: "Japanese", native: "日本語" },
  { code: "ko", name: "Korean", native: "한국어" },
  { code: "zh-Hans", name: "Simplified Chinese", native: "简体中文" },
  { code: "zh-Hant", name: "Traditional Chinese", native: "繁體中文" },
  { code: "sw", name: "Swahili", native: "Kiswahili" },
  { code: "vi", name: "Vietnamese", native: "Tiếng Việt" },
];

const BY_CODE: ReadonlyMap<string, SummaryLanguage> = new Map(SUMMARY_LANGUAGES.map((language) => [language.code, language]));

/** The language a code names, or undefined for a code not on the list (and for "", the article's own). */
export function summaryLanguage(code: string | undefined): SummaryLanguage | undefined {
  return code === undefined ? undefined : BY_CODE.get(code);
}

/** The English name of a code on the list ("German" for "de"); undefined otherwise. */
export function summaryLanguageName(code: string | undefined): string | undefined {
  return summaryLanguage(code)?.name;
}
