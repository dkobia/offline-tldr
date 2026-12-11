import { describe, expect, it } from "vitest";
import type { ContextMenuClick } from "../platform/types";
import { MENU_ITEMS, MENU_SUMMARIZE_PAGE, MENU_SUMMARIZE_SELECTION, menuAction } from "./context-menu";

const click = (overrides: Partial<ContextMenuClick>): ContextMenuClick => ({
  menuItemId: MENU_SUMMARIZE_PAGE,
  tabId: 4,
  windowId: 2,
  frameId: 0,
  selectionText: undefined,
  ...overrides,
});

describe("menu items", () => {
  it("offers the selection on selected text and the page everywhere, named for the product", () => {
    // The page item shows on selected text too: a right-click on macOS selects the word under the cursor.
    expect(MENU_ITEMS.map(({ id, contexts }) => [id, contexts])).toEqual([
      [MENU_SUMMARIZE_SELECTION, ["selection"]],
      [MENU_SUMMARIZE_PAGE, ["page", "selection"]],
    ]);
    expect(MENU_ITEMS.every((item) => item.title.endsWith(" with Offline TL;DR"))).toBe(true);
  });

  it("limits neither item to web pages, so frames without a URL of their own (about:blank editors) keep them", () => {
    for (const item of MENU_ITEMS) {
      expect(item).not.toHaveProperty("documentUrlPatterns");
    }
  });
});

describe("menuAction", () => {
  it("summarizes the page in the tab clicked in", () => {
    expect(menuAction(click({ selectionText: "ignored" }))).toEqual({ tabId: 4, windowId: 2 });
  });

  it("summarizes the selection from the frame clicked in, with the menu's text to fall back on", () => {
    expect(menuAction(click({ menuItemId: MENU_SUMMARIZE_SELECTION, frameId: 5, selectionText: "Some text" }))).toEqual({
      tabId: 4,
      windowId: 2,
      selection: { frameId: 5, fallbackText: "Some text" },
    });
    expect(menuAction(click({ menuItemId: MENU_SUMMARIZE_SELECTION, frameId: undefined, selectionText: "  " }))).toEqual({
      tabId: 4,
      windowId: 2,
      selection: {},
    });
  });

  it("does nothing outside a tab or for an item that is not ours", () => {
    expect(menuAction(click({ tabId: undefined }))).toBeNull();
    expect(menuAction(click({ tabId: -1 }))).toBeNull();
    expect(menuAction(click({ menuItemId: "other" }))).toBeNull();
  });
});
