import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { emptyCard, repaintGuidance } from "./empty-card";

const GUIDANCE = "The summary of the current page will appear here.";

function setup(): { doc: Document; template: Element; host: HTMLElement } {
  const { document } = parseHTML(`<html><body><div class="summary-empty"><svg class="glyph"></svg><p>${GUIDANCE}</p></div></body></html>`);
  const doc = document as unknown as Document;
  const template = doc.querySelector(".summary-empty");
  if (!template) {
    throw new Error("no template");
  }
  return { doc, template, host: doc.createElement("article") };
}

describe("empty cards", () => {
  it("repaints a resting card's line as where auto mode runs changes", () => {
    const { template, host } = setup();
    host.append(emptyCard(template, { kind: "resting", guidance: GUIDANCE }));
    repaintGuidance(host, "Auto-summarize is paused on example.com.");
    expect(host.querySelector("p")?.textContent).toBe("Auto-summarize is paused on example.com.");
    repaintGuidance(host, GUIDANCE);
    expect(host.querySelector("p")?.textContent).toBe(GUIDANCE);
  });

  it("never repaints a quiet run error's note", () => {
    const { template, host } = setup();
    host.append(emptyCard(template, { kind: "note", text: "Click Summarize to read this PDF." }));
    repaintGuidance(host, "Auto-summarize is paused on example.com.");
    expect(host.querySelector("p")?.textContent).toBe("Click Summarize to read this PDF.");
    expect(host.querySelector(".summary-empty")?.classList.contains("working")).toBe(false);
  });

  it("never repaints a working card, and keeps the template pristine", () => {
    const { template, host } = setup();
    host.append(emptyCard(template, { kind: "working" }));
    repaintGuidance(host, "Auto-summarize is paused on example.com.");
    expect(host.querySelector(".summary-empty")?.classList.contains("working")).toBe(true);
    expect(host.querySelector("p")?.textContent).toBe(GUIDANCE);
    emptyCard(template, { kind: "resting", guidance: "Other." });
    expect(template.hasAttribute("data-guidance")).toBe(false);
    expect(template.querySelector("p")?.textContent).toBe(GUIDANCE);
  });
});
