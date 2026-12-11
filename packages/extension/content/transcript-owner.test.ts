import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { watchTranscriptOwner } from "./transcript-owner";

const PANEL = readFileSync(new URL("../../../fixtures/youtube/transcript-panel.html", import.meta.url), "utf8");
const NESTED = readFileSync(new URL("../../../fixtures/youtube/transcript-panel-nested.html", import.meta.url), "utf8");
const A = "Orchard0001";
const B = "Orchard0002";
const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`;

/** A watch page whose transcript panel's segment list YouTube fills and empties, at an address the test moves. */
function page(filled: boolean) {
  const document = parseHTML(PANEL).document as unknown as Document;
  const list = document.querySelector("ytd-transcript-segment-list-renderer");
  const lines = list?.innerHTML ?? "";
  const fill = (html: string) => {
    if (list) {
      list.innerHTML = html;
    }
  };
  if (!filled) {
    fill("");
  }
  let url = watch(A);
  return {
    document,
    url: () => url,
    go: (id: string) => {
      url = watch(id);
    },
    fillWith: (html: string) => fill(html),
    fillA: () => fill(lines),
    fillB: () => fill(lines.replaceAll("This tree has not been pruned", "Cut the scion at a long slant")),
  };
}

describe("watchTranscriptOwner", () => {
  it("owns lines YouTube filled the panel with while the reader was on this video", () => {
    const p = page(false);
    const owner = watchTranscriptOwner(p.document, p.url);
    expect(owner.ownedBy(A)).toBe(false);
    p.fillA();
    expect(owner.ownedBy(A)).toBe(true);
    expect(owner.ownedBy(B)).toBe(false);
  });

  it("keeps the earlier video's lines that video's after a move inside YouTube, until the panel shows new ones", () => {
    const p = page(false);
    const owner = watchTranscriptOwner(p.document, p.url);
    p.fillA();
    p.go(B);
    owner.navigated();
    expect(owner.ownedBy(B)).toBe(false);
    p.fillB();
    expect(owner.ownedBy(B)).toBe(true);
    // Back to the first video, with its lines shown again.
    p.go(A);
    owner.navigated();
    p.fillA();
    expect(owner.ownedBy(A)).toBe(true);
  });

  it("gives the lines to the video being left when they changed before a navigation was heard", () => {
    const p = page(false);
    const owner = watchTranscriptOwner(p.document, p.url);
    p.fillA();
    p.go(B);
    owner.navigated();
    p.go(A);
    owner.navigated();
    expect(owner.ownedBy(A)).toBe(true);
  });

  it("owns nothing when the address changed with no navigation heard, or the lines were there before the script started", () => {
    const moved = page(false);
    const unheard = watchTranscriptOwner(moved.document, moved.url);
    moved.go(B);
    moved.fillA();
    expect(unheard.ownedBy(B)).toBe(false);
    expect(unheard.ownedBy(A)).toBe(false);

    const late = page(true);
    expect(watchTranscriptOwner(late.document, late.url).ownedBy(A)).toBe(false);
  });

  it("watches the transcript in an open panel with no transcript target-id, nested in a chapters list", () => {
    const document = parseHTML(NESTED).document as unknown as Document;
    const list = document.querySelector("macro-markers-panel-item-view-model #content");
    const lines = list?.innerHTML ?? "";
    if (list) {
      list.innerHTML = "";
    }
    const owner = watchTranscriptOwner(document, () => watch(A));
    expect(owner.ownedBy(A)).toBe(false);
    if (list) {
      list.innerHTML = lines;
    }
    expect(owner.ownedBy(A)).toBe(true);
  });

  it("owns nothing once the panel is emptied", () => {
    const p = page(false);
    const owner = watchTranscriptOwner(p.document, p.url);
    p.fillA();
    expect(owner.ownedBy(A)).toBe(true);
    p.fillWith("");
    expect(owner.ownedBy(A)).toBe(false);
  });
});
