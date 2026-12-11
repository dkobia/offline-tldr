import { describe, expect, it } from "vitest";
import { shortcutView } from "./shortcut-view";

describe("shortcutView", () => {
  it("shows Chrome's keys as Chrome writes them, with its shortcut page", () => {
    expect(shortcutView("Alt+Shift+S", "chrome")).toEqual({ keys: "Alt+Shift+S", lead: "Change it at ", address: "chrome://extensions/shortcuts", tail: "." });
    expect(shortcutView("⌃⇧S", "chrome").keys).toBe("⌃⇧S");
  });

  it("points Firefox readers to the add-ons manager, and writes a Mac's Control key plainly", () => {
    expect(shortcutView("MacCtrl+Shift+S", "firefox")).toEqual({
      keys: "Ctrl+Shift+S",
      lead: "Change it in ",
      address: "about:addons",
      tail: ": the gear menu, then Manage Extension Shortcuts.",
    });
  });

  it("says none is set when the browser has none (taken by another extension, or removed)", () => {
    expect(shortcutView("", "chrome")).toMatchObject({ keys: null, lead: "Set one at " });
    expect(shortcutView("", "firefox")).toMatchObject({ keys: null, lead: "Set one in " });
  });
});
