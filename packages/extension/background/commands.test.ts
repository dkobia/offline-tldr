import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMAND_SUMMARIZE_PAGE, commandAction } from "./commands";

describe("commandAction", () => {
  it("summarizes the page in the tab the shortcut was pressed in", () => {
    expect(commandAction({ name: COMMAND_SUMMARIZE_PAGE, tabId: 4, windowId: 2 })).toEqual({ tabId: 4, windowId: 2 });
  });

  it("still summarizes when the browser does not say which tab (Firefox before 126)", () => {
    expect(commandAction({ name: COMMAND_SUMMARIZE_PAGE, tabId: undefined, windowId: undefined })).toEqual({ tabId: undefined, windowId: undefined });
  });

  it("does nothing for another command or a window without a tab", () => {
    expect(commandAction({ name: "_execute_action", tabId: 4, windowId: 2 })).toBeNull();
    expect(commandAction({ name: COMMAND_SUMMARIZE_PAGE, tabId: -1, windowId: 2 })).toBeNull();
  });
});

describe("the manifest's shortcut", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../manifests/base.json", import.meta.url), "utf8")) as {
    commands?: Record<string, { description?: string; suggested_key?: Record<string, string> }>;
  };

  it("declares the command the background listens for, described for the browser's shortcut settings", () => {
    expect(Object.keys(manifest.commands ?? {})).toEqual([COMMAND_SUMMARIZE_PAGE]);
    expect(manifest.commands?.[COMMAND_SUMMARIZE_PAGE]?.description).toBe("Summarize the current page");
  });

  it("suggests keys both browsers accept, away from the ones they or the system keep", () => {
    const keys = manifest.commands?.[COMMAND_SUMMARIZE_PAGE]?.suggested_key ?? {};
    expect(keys).toEqual({
      default: "Alt+Shift+S",
      // Option+Shift+S types a character on a Mac; Control+Shift+S is free in both browsers there.
      mac: "MacCtrl+Shift+S",
      // ChromeOS opens its status area on Alt+Shift+S.
      chromeos: "Alt+Shift+U",
    });
    for (const [platform, key] of Object.entries(keys)) {
      const parts = key.split("+");
      // Chrome wants Ctrl or Alt (MacCtrl on a Mac), and never Ctrl+Alt (AltGr).
      expect(parts.some((part) => part === "Ctrl" || part === "Alt" || (platform === "mac" && part === "MacCtrl")), key).toBe(true);
      expect(parts.includes("Ctrl") && parts.includes("Alt"), key).toBe(false);
      expect(platform === "mac" || !parts.includes("MacCtrl"), key).toBe(true);
    }
  });
});
