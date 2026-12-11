// The summary card while it holds no summary: working (its glyph pulses),
// resting (the guidance line, which follows where auto mode runs), or a
// note (a quiet run error's own text, such as "Click Summarize to read this
// PDF."). Only a resting card's line is ever repainted, so a note is never
// overwritten by the guidance or the paused note.

export type EmptyCard = { kind: "working" } | { kind: "resting"; guidance: string } | { kind: "note"; text: string };

/** A card built from the pristine empty-state template (index.html's `.summary-empty`). */
export function emptyCard(template: Element, card: EmptyCard): HTMLElement {
  const node = template.cloneNode(true) as HTMLElement;
  node.classList.toggle("working", card.kind === "working");
  node.removeAttribute("data-guidance");
  const line = node.querySelector("p");
  if (card.kind === "resting") {
    node.setAttribute("data-guidance", "");
    if (line) {
      line.textContent = card.guidance;
    }
  } else if (card.kind === "note" && line) {
    line.textContent = card.text;
  }
  return node;
}

/** Repaints the line of a resting card in `container`, if it shows one; a working card or a note is left as it is. */
export function repaintGuidance(container: ParentNode, guidance: string): void {
  const line = container.querySelector(".summary-empty[data-guidance]:not(.working) p");
  if (line) {
    line.textContent = guidance;
  }
}
