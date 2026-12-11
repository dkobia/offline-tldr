// The right-click menu: its two items, and what a click on one asks the
// background to do. Pure, so the mapping is testable without a browser; the
// service wires it to the Platform's menu events.

import type { ContextMenuClick, ContextMenuItem } from "../platform/types";

export const MENU_SUMMARIZE_SELECTION = "summarize-selection";
export const MENU_SUMMARIZE_PAGE = "summarize-page";

// No documentUrlPatterns: they would hide the items in about:blank and
// about:srcdoc frames (iframe editors), the very case the menu's own copy of
// the selection is for. The items show in the extension's own panel too,
// where a click has no tab and menuAction ignores it.
/** Shown on selected text, and on the page anywhere else. Nothing is read until one is clicked. */
export const MENU_ITEMS: readonly ContextMenuItem[] = [
  { id: MENU_SUMMARIZE_SELECTION, title: "Summarize selection with Offline TL;DR", contexts: ["selection"] },
  // Also on selected text: Chrome on macOS selects the word under the cursor on a right-click, which hides page-only items.
  { id: MENU_SUMMARIZE_PAGE, title: "Summarize page with Offline TL;DR", contexts: ["page", "selection"] },
];

/** Where a selection run reads the selected text from. */
export interface SelectionSource {
  /** The frame the selection is in; the content script there is asked for it (absent: the top frame). */
  frameId?: number;
  /** The text the menu already has, used when no content script can read the selection (a frame it does not run in). */
  fallbackText?: string;
}

/** What a menu click starts: a summary of the page, or of the selection, in the tab clicked in. */
export interface MenuAction {
  tabId: number;
  windowId: number | undefined;
  /** Absent for a page summary. */
  selection?: SelectionSource;
}

/** The run a click asks for, or null for a click outside a tab or on an item that is not ours. */
export function menuAction(click: ContextMenuClick): MenuAction | null {
  if (click.tabId === undefined || click.tabId < 0) {
    return null;
  }
  const target = { tabId: click.tabId, windowId: click.windowId };
  switch (click.menuItemId) {
    case MENU_SUMMARIZE_PAGE:
      return target;
    case MENU_SUMMARIZE_SELECTION: {
      const selection: SelectionSource = {};
      if (click.frameId !== undefined) {
        selection.frameId = click.frameId;
      }
      if (click.selectionText !== undefined && click.selectionText.trim().length > 0) {
        selection.fallbackText = click.selectionText;
      }
      return { ...target, selection };
    }
    default:
      return null;
  }
}
