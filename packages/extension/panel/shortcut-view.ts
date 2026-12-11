// Pure view-model for the keyboard shortcut in settings: the keys the
// browser has set, and where the reader changes them, which differs by
// browser. main.ts only paints it.

export interface ShortcutView {
  /** The keys as the browser writes them, or null when none are set. */
  keys: string | null;
  /** The hint, around the address of the browser's shortcut settings (shown in mono, selectable). */
  lead: string;
  address: string;
  tail: string;
}

/**
 * The shortcut as settings show it. Firefox reports a Mac's Control key as
 * written in the manifest ("MacCtrl"); Chrome already writes keys for the
 * reader's system ("Alt+Shift+S", "⌃⇧S").
 */
export function shortcutView(shortcut: string, platform: "chrome" | "firefox"): ShortcutView {
  const keys = shortcut.trim().length === 0 ? null : shortcut.replace(/\bMacCtrl\b/g, "Ctrl");
  const verb = keys === null ? "Set one" : "Change it";
  return platform === "chrome"
    ? { keys, lead: `${verb} at `, address: "chrome://extensions/shortcuts", tail: "." }
    : { keys, lead: `${verb} in `, address: "about:addons", tail: ": the gear menu, then Manage Extension Shortcuts." };
}
