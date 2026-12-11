// A button that copies and says "Copied" for a moment without moving anything.
// Both of its labels are laid out in one grid cell, and the one not in use is
// hidden (visibility, so it still takes its room, and aria-hidden, so it is not
// part of the button's name): the button is always as wide as its wider label,
// and the buttons beside it and the rows under it stay where they are.

/** What a copy button says once its text is on the clipboard. */
export const COPIED = "Copied";

/** How long it says so. */
export const COPIED_MS = 1500;

/** A copy button showing `label`; main.ts wires the click. */
export function createCopyButton(doc: Document, label: string): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "copy-button";
  for (const [face, text] of [
    ["idle", label],
    ["done", COPIED],
  ] as const) {
    const span = doc.createElement("span");
    span.className = "copy-label";
    span.setAttribute("data-face", face);
    span.textContent = text;
    button.append(span);
  }
  setCopied(button, false);
  return button;
}

/** Shows "Copied" or the button's own label; only the shown one is in the button's name. */
export function setCopied(button: HTMLElement, copied: boolean): void {
  for (const span of button.querySelectorAll(".copy-label")) {
    const shown = (span.getAttribute("data-face") === "done") === copied;
    if (shown) {
      span.removeAttribute("aria-hidden");
    } else {
      span.setAttribute("aria-hidden", "true");
    }
  }
}
