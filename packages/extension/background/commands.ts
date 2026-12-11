// The keyboard shortcut: its command, and what a press asks the background
// to do. Pure, like the menu's mapping beside it; the service wires it to the
// Platform's command events and runs it the way it runs a menu click.

import type { CommandInvocation } from "../platform/types";

/** The manifest's command (`commands` in manifests/base.json). */
export const COMMAND_SUMMARIZE_PAGE = "summarize-page";

/** What a press starts: a summary of the page in the tab it was pressed in. */
export interface CommandAction {
  /** Undefined when the browser does not say which tab (Firefox before 126): the active tab is asked for after the panel opens. */
  tabId: number | undefined;
  windowId: number | undefined;
}

/** The run a press asks for, or null for a command that is not ours or a press outside a tab. */
export function commandAction(invocation: CommandInvocation): CommandAction | null {
  if (invocation.name !== COMMAND_SUMMARIZE_PAGE) {
    return null;
  }
  if (invocation.tabId !== undefined && invocation.tabId < 0) {
    // A window with no tab of its own (developer tools): nothing to summarize.
    return null;
  }
  return { tabId: invocation.tabId, windowId: invocation.windowId };
}
