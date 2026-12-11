import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { COPIED, createCopyButton, setCopied } from "./copy-button";

function doc(): Document {
  return parseHTML("<html><body></body></html>").document as unknown as Document;
}

/** The labels as laid out, each with whether it is hidden. */
function faces(button: HTMLElement): Array<[string | null, boolean]> {
  return [...button.querySelectorAll(".copy-label")].map((span) => [span.textContent, span.getAttribute("aria-hidden") === "true"]);
}

/** The name a screen reader reads: the text of the labels not hidden. */
function shownName(button: HTMLElement): string {
  return [...button.querySelectorAll(".copy-label")]
    .filter((span) => span.getAttribute("aria-hidden") !== "true")
    .map((span) => span.textContent)
    .join("");
}

describe("createCopyButton", () => {
  it("lays out both labels, so the button is as wide as the wider one, and shows its own", () => {
    const button = createCopyButton(doc(), "Copy as Markdown");
    expect(button.type).toBe("button");
    expect(button.className).toBe("copy-button");
    expect(button.children).toHaveLength(2);
    expect(faces(button)).toEqual([
      ["Copy as Markdown", false],
      [COPIED, true],
    ]);
    expect(shownName(button)).toBe("Copy as Markdown");
  });

  it("flips which label is shown without adding, removing, or changing any text", () => {
    const button = createCopyButton(doc(), "Copy summary");
    const before = [...button.querySelectorAll(".copy-label")];
    setCopied(button, true);
    expect(faces(button)).toEqual([
      ["Copy summary", true],
      [COPIED, false],
    ]);
    expect(shownName(button)).toBe(COPIED);
    expect([...button.querySelectorAll(".copy-label")]).toEqual(before);
    setCopied(button, false);
    expect(faces(button)).toEqual([
      ["Copy summary", false],
      [COPIED, true],
    ]);
    expect(shownName(button)).toBe("Copy summary");
  });
});
