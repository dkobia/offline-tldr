// The text each tab's summary was made from, kept so the reader can look at
// what the model was given ("View extracted text"). It lives in session
// storage under one key per tab, never in the tab state broadcast to every
// panel, and is read only when a panel asks for it. The service drops it
// wherever it drops the tab's entry.
//
// Session storage is shared with the tab store, so what is kept is bounded:
// at most MAX_EXTRACTED_CHARS of one text, and MAX_EXTRACTED_TOTAL_CHARS
// across tabs, the oldest text going first. A small index (which tabs have a
// text, and how long, oldest first) is kept beside them, so a restarted
// background knows both without reading every text back.

import type { ExtractedText } from "@offline-tldr/shared";

/** The most characters of one text kept; a longer text is kept up to here, and the panel says so. */
export const MAX_EXTRACTED_CHARS = 500_000;

/** The most characters kept across tabs, well inside the browser's session storage quota. */
export const MAX_EXTRACTED_TOTAL_CHARS = 2_000_000;

const INDEX_KEY = "extracted-index";

/** The session storage key of a tab's text. */
export function extractedKey(tabId: number): string {
  return `extracted:${tabId}`;
}

export interface ExtractedStoreDeps {
  get<T>(key: string, fallback: T): Promise<T>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
  /**
   * Runs a write after every session write queued before it (the tab
   * store's chain, so a text never lands after a newer change), and
   * resolves once it has run, failed or not.
   */
  enqueue(write: () => Promise<void>): Promise<void>;
}

export interface ExtractedStore {
  /** Resolves once the index is read back from storage. */
  readonly ready: Promise<void>;
  /** Keeps the tab's text, replacing any it had. */
  put(tabId: number, extracted: ExtractedText): void;
  /** Drops the tab's text, if it has one. */
  drop(tabId: number): void;
  /** Drops the text of every tab not kept (after a restart, the tabs whose entries did not come back). */
  retain(keep: (tabId: number) => boolean): void;
  /** The tab's text, after every write queued before; null when none is kept. */
  get(tabId: number): Promise<ExtractedText | null>;
}

/** The text as it is kept: cut to MAX_EXTRACTED_CHARS (never between a surrogate pair). */
export function keptText(text: string): string {
  if (text.length <= MAX_EXTRACTED_CHARS) {
    return text;
  }
  const end = isHighSurrogate(text.charCodeAt(MAX_EXTRACTED_CHARS - 1)) ? MAX_EXTRACTED_CHARS - 1 : MAX_EXTRACTED_CHARS;
  return text.slice(0, end);
}

export function createExtractedStore(deps: ExtractedStoreDeps): ExtractedStore {
  /** Tabs with a text and its kept length, oldest first. */
  let index: [tabId: number, chars: number][] = [];
  /** Changes that came before the index was read back, applied over it in order once it is. */
  let pending: (() => void)[] | null = [];
  const ready = deps.get<unknown>(INDEX_KEY, []).then(
    (raw) => {
      index = validIndex(raw);
      flush();
    },
    () => flush(),
  );

  function flush(): void {
    const changes = pending ?? [];
    pending = null;
    for (const change of changes) {
      change();
    }
  }

  /** Runs a change of the index once it is read back, in the order the changes came. */
  function afterReady(change: () => void): void {
    if (pending === null) {
      change();
    } else {
      pending.push(change);
    }
  }

  /** Writes the index as it is now, after `before` (removals and the text itself). */
  function write(before: () => Promise<void>): void {
    const snapshot = index.map(([tabId, chars]) => [tabId, chars]);
    void deps.enqueue(async () => {
      try {
        await before();
      } finally {
        await deps.set(INDEX_KEY, snapshot);
      }
    });
  }

  function remove(tabIds: number[]): void {
    const gone = new Set(tabIds);
    if (!index.some(([tabId]) => gone.has(tabId))) {
      return;
    }
    index = index.filter(([tabId]) => !gone.has(tabId));
    write(async () => {
      for (const tabId of gone) {
        await deps.remove(extractedKey(tabId));
      }
    });
  }

  /** Keeps the tab's text as the newest, letting the oldest go until the rest fit. */
  function put(tabId: number, extracted: ExtractedText): void {
    const kept: ExtractedText = { ...extracted, text: keptText(extracted.text) };
    index = [...index.filter(([id]) => id !== tabId), [tabId, kept.text.length]];
    // The oldest texts go until the rest fit; the newest always stays.
    const evicted: number[] = [];
    while (index.length > 1 && index.reduce((sum, [, chars]) => sum + chars, 0) > MAX_EXTRACTED_TOTAL_CHARS) {
      const oldest = index.shift();
      if (oldest) {
        evicted.push(oldest[0]);
      }
    }
    write(async () => {
      for (const old of evicted) {
        await deps.remove(extractedKey(old));
      }
      await deps.set(extractedKey(tabId), kept);
    });
  }

  return {
    ready,
    put(tabId, extracted) {
      afterReady(() => put(tabId, extracted));
    },
    drop(tabId) {
      afterReady(() => remove([tabId]));
    },
    retain(keep) {
      afterReady(() => remove(index.map(([tabId]) => tabId).filter((tabId) => !keep(tabId))));
    },
    async get(tabId) {
      await ready;
      await deps.enqueue(async () => {});
      if (!index.some(([id]) => id === tabId)) {
        return null;
      }
      return validExtracted(await deps.get<unknown>(extractedKey(tabId), null));
    },
  };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function validIndex(raw: unknown): [number, number][] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return (raw as unknown[]).flatMap((entry): [number, number][] =>
    Array.isArray(entry) && Number.isInteger(entry[0]) && Number.isInteger(entry[1]) ? [[entry[0] as number, entry[1] as number]] : [],
  );
}

function validExtracted(raw: unknown): ExtractedText | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const value = raw as Partial<Record<keyof ExtractedText, unknown>>;
  const numbers = [value.totalChars, value.readChars, value.words, value.readWords];
  if (
    typeof value.url !== "string" ||
    typeof value.title !== "string" ||
    typeof value.text !== "string" ||
    (value.source !== undefined && value.source !== "selection") ||
    !numbers.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    return null;
  }
  return value as ExtractedText;
}
