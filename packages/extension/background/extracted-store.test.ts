import { describe, expect, it } from "vitest";
import type { ExtractedText } from "@offline-tldr/shared";
import { MAX_EXTRACTED_CHARS, MAX_EXTRACTED_TOTAL_CHARS, createExtractedStore, extractedKey, keptText } from "./extracted-store";

/** Session storage in a map, with every write run through one chain like the service's. */
function fakeSession(seed: Record<string, unknown> = {}) {
  const session = new Map<string, unknown>(Object.entries(seed));
  const writes: string[] = [];
  let chain: Promise<void> = Promise.resolve();
  const store = createExtractedStore({
    get: async <T>(key: string, fallback: T) => (session.has(key) ? (structuredClone(session.get(key)) as T) : fallback),
    set: async (key, value) => {
      writes.push(`set ${key}`);
      session.set(key, structuredClone(value));
    },
    remove: async (key) => {
      writes.push(`remove ${key}`);
      session.delete(key);
    },
    enqueue: (write) => {
      chain = chain.then(write).catch(() => {});
      return chain;
    },
  });
  return { session, writes, store, settled: () => chain };
}

function textOf(chars: number, url = "https://example.com/a"): ExtractedText {
  return { url, title: "T", text: "x".repeat(chars), totalChars: chars, readChars: chars, words: 1, readWords: 1 };
}

describe("the extracted text store", () => {
  it("applies a change made before the index is read back over it, in order", async () => {
    const { store } = fakeSession({ "extracted:3": textOf(2), "extracted-index": [[3, 2]] });
    store.put(1, textOf(5));
    store.drop(1);
    store.put(2, textOf(6));
    expect(await store.get(1)).toBeNull();
    expect(await store.get(2)).toEqual(textOf(6));
    expect(await store.get(3)).toEqual(textOf(2));
  });

  it("keeps a tab's text under its own key, with an index of what is kept", async () => {
    const { session, store } = fakeSession();
    store.put(4, textOf(10));
    expect(await store.get(4)).toEqual(textOf(10));
    expect(session.get(extractedKey(4))).toEqual(textOf(10));
    expect(session.get("extracted-index")).toEqual([[4, 10]]);
    expect(await store.get(5)).toBeNull();
  });

  it("cuts a text to MAX_EXTRACTED_CHARS, never inside a surrogate pair", async () => {
    const { store } = fakeSession();
    const long = { ...textOf(MAX_EXTRACTED_CHARS + 10), totalChars: MAX_EXTRACTED_CHARS + 10 };
    store.put(1, long);
    const kept = await store.get(1);
    expect(kept?.text).toHaveLength(MAX_EXTRACTED_CHARS);
    expect(kept?.totalChars).toBe(MAX_EXTRACTED_CHARS + 10);
    const emoji = `${"x".repeat(MAX_EXTRACTED_CHARS - 1)}😀tail`;
    expect(keptText(emoji)).toHaveLength(MAX_EXTRACTED_CHARS - 1);
    expect(keptText("short")).toBe("short");
  });

  it("lets the oldest texts go once the kept total passes its bound, never the newest", async () => {
    const { session, store } = fakeSession();
    const quarter = MAX_EXTRACTED_TOTAL_CHARS / 4;
    for (const tabId of [1, 2, 3, 4]) {
      store.put(tabId, { ...textOf(quarter), text: "y".repeat(quarter) });
    }
    // Writing tab 1 again makes it the newest.
    store.put(1, textOf(10));
    store.put(5, textOf(quarter));
    await store.get(5);
    expect(session.has(extractedKey(2))).toBe(false);
    expect([3, 4, 1, 5].every((tabId) => session.has(extractedKey(tabId)))).toBe(true);
    expect(session.get("extracted-index")).toEqual([
      [3, quarter],
      [4, quarter],
      [1, 10],
      [5, quarter],
    ]);
    store.put(6, textOf(MAX_EXTRACTED_CHARS));
    store.put(7, textOf(MAX_EXTRACTED_CHARS));
    store.put(8, textOf(MAX_EXTRACTED_CHARS));
    store.put(9, textOf(MAX_EXTRACTED_CHARS));
    await store.get(9);
    expect([...session.keys()].filter((key) => key.startsWith("extracted:")).sort()).toEqual(["extracted:6", "extracted:7", "extracted:8", "extracted:9"]);
  });

  it("drops a tab's text, and writes nothing for a tab that has none", async () => {
    const { session, writes, store, settled } = fakeSession();
    store.put(1, textOf(5));
    await store.get(1);
    writes.length = 0;
    store.drop(2);
    await settled();
    expect(writes).toEqual([]);
    store.drop(1);
    expect(await store.get(1)).toBeNull();
    expect(session.has(extractedKey(1))).toBe(false);
    expect(writes).toEqual(["remove extracted:1", "set extracted-index"]);
  });

  it("reads the index back after a restart, and drops the texts of tabs not kept", async () => {
    const { session, store } = fakeSession({
      "extracted:1": textOf(3),
      "extracted:2": textOf(4),
      "extracted-index": [
        [1, 3],
        [2, 4],
        ["junk", 1],
      ],
    });
    await store.ready;
    store.retain((tabId) => tabId === 1);
    expect(await store.get(1)).toEqual(textOf(3));
    expect(await store.get(2)).toBeNull();
    expect(session.has("extracted:2")).toBe(false);
    expect(session.get("extracted-index")).toEqual([[1, 3]]);
  });

  it("answers a read only after the writes queued before it, and refuses a stored value of the wrong shape", async () => {
    const { session, store } = fakeSession();
    store.put(1, textOf(3));
    store.drop(1);
    expect(await store.get(1)).toBeNull();
    store.put(2, textOf(3));
    await store.get(2);
    session.set(extractedKey(2), { url: 1 });
    expect(await store.get(2)).toBeNull();
    session.set(extractedKey(2), { ...textOf(3), source: "other" });
    expect(await store.get(2)).toBeNull();
  });
});
