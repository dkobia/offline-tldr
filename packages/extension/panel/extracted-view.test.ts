import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import type { ExtractedText } from "@offline-tldr/shared";
import { EXTRACTED_UNAVAILABLE, STOPPED_MARKER, extractedView, renderExtracted } from "./extracted-view";

function doc(): Document {
  return parseHTML("<html><body></body></html>").document as unknown as Document;
}

const WHOLE: ExtractedText = { url: "https://example.com/a", title: "River survey", text: "First paragraph.\n\nSecond paragraph.", totalChars: 35, readChars: 35, words: 4, readWords: 4 };

describe("extractedView", () => {
  it("shows the whole text with nothing more when the model read it all", () => {
    expect(extractedView(WHOLE)).toEqual({ kind: "text", title: "River survey", read: WHOLE.text, unread: "", readLine: null, keptLine: null });
  });

  it("splits the text where the model stopped, and says how much it read", () => {
    const cut = { ...WHOLE, readChars: 16, readWords: 2 };
    expect(extractedView(cut)).toEqual({
      kind: "text",
      title: "River survey",
      read: "First paragraph.",
      unread: "Second paragraph.",
      readLine: "The model read the first 2 of 4 words.",
      keptLine: null,
    });
  });

  it("says the kept text stops short of a text too long to keep", () => {
    const capped = { ...WHOLE, totalChars: 600_000, readChars: 600_000, words: 90_000, readWords: 90_000 };
    expect(extractedView(capped)).toMatchObject({ read: WHOLE.text, unread: "", readLine: null, keptLine: "Only the first 35 characters are kept here." });
    const both = { ...capped, readChars: 200_000, readWords: 30_000 };
    expect(extractedView(both)).toMatchObject({ readLine: "The model read the first 30,000 of 90,000 words." });
  });

  it("says plainly when no text is kept", () => {
    expect(extractedView(null)).toEqual({ kind: "unavailable", text: EXTRACTED_UNAVAILABLE });
  });
});

describe("renderExtracted", () => {
  it("sets the page's text as text, so markup in it stays characters and runs nothing", () => {
    const hostile = {
      ...WHOLE,
      title: '<img src=x onerror="alert(1)">Title',
      text: '<script>alert(1)</script>\n\n<b>bold</b> [link](javascript:alert(1)) **strong**',
      totalChars: 200,
      readChars: 25,
      readWords: 2,
    };
    const document = doc();
    const body = renderExtracted(document, extractedView(hostile));
    expect(body.querySelector("script, img, b, a, strong")).toBeNull();
    expect(body.querySelector(".extracted-title")?.textContent).toBe(hostile.title);
    const box = body.querySelector(".extracted-text");
    expect(box?.textContent).toContain("<script>alert(1)</script>");
    expect(box?.textContent).toContain("[link](javascript:alert(1)) **strong**");
  });

  it("marks where the model stopped between what it read and the rest", () => {
    const body = renderExtracted(doc(), extractedView({ ...WHOLE, readChars: 16, readWords: 2 }));
    const box = body.querySelector(".extracted-text");
    expect([...(box?.children ?? [])].map((node) => node.textContent)).toEqual(["River survey", "First paragraph.", STOPPED_MARKER, "Second paragraph."]);
    // Read out as text: a separator role would hide its words from a screen reader.
    expect(body.querySelector(".extracted-marker")?.hasAttribute("role")).toBe(false);
    expect(body.querySelector(".truncated-note")?.textContent).toBe("The model read the first 2 of 4 words.");
    expect(box?.getAttribute("tabindex")).toBe("0");
  });

  it("draws no marker and no note for a text read whole, and a plain line when none is kept", () => {
    const whole = renderExtracted(doc(), extractedView(WHOLE));
    expect(whole.querySelector(".extracted-marker, .truncated-note")).toBeNull();
    const none = renderExtracted(doc(), extractedView(null));
    expect(none.textContent).toBe(EXTRACTED_UNAVAILABLE);
    expect(renderExtracted(doc(), { kind: "loading" }).textContent).toBe("Loading…");
  });
});
