import type { ActiveTab, CommandInvocation, ContextMenuClick, ContextMenuItem, MessageHandler, Platform, PlatformPort } from "./types";

function wrapPort(port: browser.runtime.Port): PlatformPort {
  return {
    name: port.name,
    postMessage: (message) => port.postMessage(message),
    onMessage: (callback) => port.onMessage.addListener(callback),
    onDisconnect: (callback) => port.onDisconnect.addListener(() => callback()),
    disconnect: () => port.disconnect(),
  };
}

export const platform: Platform = {
  name: "firefox",
  version: browser.runtime.getManifest().version,
  // Firefox Add-ons is not yet listed.
  storeReviewUrl: undefined,

  // Firefox ships no Prompt API; the settings offer local servers only.
  builtInModel: undefined,

  // Firefox shows PDFs in its own viewer, where extensions' content scripts
  // never run, so no PDF tab can hand the extension its bytes.
  pdfReader: undefined,

  async fileSchemeAccess(): Promise<boolean | undefined> {
    return undefined;
  },

  async getSetting<T>(key: string, fallback: T): Promise<T> {
    const stored = await browser.storage.local.get(key);
    return (stored[key] as T | undefined) ?? fallback;
  },

  async setSetting<T>(key: string, value: T): Promise<void> {
    await browser.storage.local.set({ [key]: value });
  },

  async getSessionValue<T>(key: string, fallback: T): Promise<T> {
    const stored = await browser.storage.session.get(key);
    return (stored[key] as T | undefined) ?? fallback;
  },

  async setSessionValue<T>(key: string, value: T): Promise<void> {
    await browser.storage.session.set({ [key]: value });
  },

  async removeSessionValue(key: string): Promise<void> {
    await browser.storage.session.remove(key);
  },

  sendMessage(message: unknown): Promise<unknown> {
    return browser.runtime.sendMessage(message);
  },

  sendTabMessage(tabId: number, message: unknown, frameId?: number): Promise<unknown> {
    return frameId === undefined ? browser.tabs.sendMessage(tabId, message) : browser.tabs.sendMessage(tabId, message, { frameId });
  },

  onMessage(handler: MessageHandler): void {
    browser.runtime.onMessage.addListener((message, sender) => {
      // Returning a promise answers the message; undefined leaves it unhandled.
      return handler(message, sender.tab?.id) as Promise<unknown>;
    });
  },

  connect(name: string): PlatformPort {
    return wrapPort(browser.runtime.connect({ name }));
  },

  onConnect(callback: (port: PlatformPort) => void): void {
    browser.runtime.onConnect.addListener((port) => callback(wrapPort(port)));
  },

  async getActiveTab(): Promise<ActiveTab | undefined> {
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id === undefined) {
      return undefined;
    }
    const active: ActiveTab = { id: tab.id, complete: tab.status === "complete" };
    if (tab.url) {
      active.url = tab.url;
    }
    return active;
  },

  onActiveTabChanged(listener: () => void): void {
    browser.tabs.onActivated.addListener(() => listener());
    browser.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
      // Loads finishing only; intermediate "loading" noise is dropped, and SPA
      // navigations arrive via the content script's page-changed notice.
      if (tab.active && changeInfo.status === "complete") {
        listener();
      }
    });
  },

  onTabRemoved(listener: (tabId: number) => void): void {
    browser.tabs.onRemoved.addListener((tabId) => listener(tabId));
  },

  async injectContentScript(tabId: number): Promise<void> {
    await browser.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  },

  initPanelBehavior(): void {
    // Firefox uses an action popup; nothing to configure.
  },

  // The manifest asks for "contextMenus", which Firefox grants as an alias of
  // "menus" under this name.
  async createContextMenus(items: readonly ContextMenuItem[]): Promise<void> {
    await browser.contextMenus.removeAll();
    for (const { id, title, contexts } of items) {
      await new Promise<void>((resolve) => {
        browser.contextMenus.create({ id, title, contexts: [...contexts] }, () => {
          // Read so Firefox does not report an unchecked error; an item that
          // failed is simply missing from the menu.
          void browser.runtime.lastError;
          resolve();
        });
      });
    }
  },

  onContextMenuClick(listener: (click: ContextMenuClick) => void): void {
    browser.contextMenus.onClicked.addListener((info, tab) => {
      listener({
        menuItemId: String(info.menuItemId),
        tabId: tab?.id,
        windowId: tab?.windowId,
        frameId: info.frameId,
        selectionText: info.selectionText,
      });
    });
  },

  openPanel(): void {
    // The popup opens over the focused window, the one the click or the
    // shortcut was in; called before any await, so it still counts as the
    // user's action (Firefox before 149 refuses it otherwise).
    browser.action.openPopup().catch(() => {});
  },

  onCommand(listener: (invocation: CommandInvocation) => void): void {
    // Firefox passes the tab from 126 on; before that the background asks for the active tab after opening the popup.
    browser.commands.onCommand.addListener((name: string, tab?: browser.tabs.Tab) => {
      listener({ name, tabId: tab?.id, windowId: tab?.windowId });
    });
  },

  async commandShortcut(name: string): Promise<string> {
    const commands = await browser.commands.getAll();
    return commands.find((command) => command.name === name)?.shortcut ?? "";
  },
};
