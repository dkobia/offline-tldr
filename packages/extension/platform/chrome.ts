import { builtInModelOf } from "./built-in-model";
import { chromeOffscreenApi, createOffscreenPdfReader } from "./offscreen-pdf";
import type { ActiveTab, CommandInvocation, ContextMenuClick, ContextMenuItem, MessageHandler, Platform, PlatformPort } from "./types";

function wrapPort(port: chrome.runtime.Port): PlatformPort {
  return {
    name: port.name,
    postMessage: (message) => port.postMessage(message),
    onMessage: (callback) => port.onMessage.addListener(callback),
    onDisconnect: (callback) => port.onDisconnect.addListener(callback),
    disconnect: () => port.disconnect(),
  };
}

const CHROME_STORE_REVIEW_URL = "https://chromewebstore.google.com/detail/offline-tldr-private-ai-s/cgibooiickogggdkhpbmflgookgjpbnl/reviews";

export const platform: Platform = {
  name: "chrome",
  version: chrome.runtime.getManifest().version,
  storeReviewUrl: CHROME_STORE_REVIEW_URL,

  // The Prompt API's LanguageModel global exists in the service worker and
  // in extension pages from Chrome 138; an older Chrome has no global and
  // reports the model as unavailable.
  builtInModel: builtInModelOf(typeof LanguageModel === "undefined" ? undefined : LanguageModel),

  // pdf.js in an offscreen document; created only for a PDF the reader asked to summarize.
  pdfReader: createOffscreenPdfReader(chromeOffscreenApi()),

  async fileSchemeAccess(): Promise<boolean | undefined> {
    return chrome.extension.isAllowedFileSchemeAccess();
  },

  async getSetting<T>(key: string, fallback: T): Promise<T> {
    const stored = await chrome.storage.local.get(key);
    return (stored[key] as T | undefined) ?? fallback;
  },

  async setSetting<T>(key: string, value: T): Promise<void> {
    await chrome.storage.local.set({ [key]: value });
  },

  async getSessionValue<T>(key: string, fallback: T): Promise<T> {
    const stored = await chrome.storage.session.get(key);
    return (stored[key] as T | undefined) ?? fallback;
  },

  async setSessionValue<T>(key: string, value: T): Promise<void> {
    await chrome.storage.session.set({ [key]: value });
  },

  async removeSessionValue(key: string): Promise<void> {
    await chrome.storage.session.remove(key);
  },

  sendMessage(message: unknown): Promise<unknown> {
    return chrome.runtime.sendMessage(message);
  },

  sendTabMessage(tabId: number, message: unknown, frameId?: number): Promise<unknown> {
    return frameId === undefined ? chrome.tabs.sendMessage(tabId, message) : chrome.tabs.sendMessage(tabId, message, { frameId });
  },

  onMessage(handler: MessageHandler): void {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      const result = handler(message, sender.tab?.id);
      if (result === undefined) {
        return false;
      }
      result.then(sendResponse, (error: unknown) => {
        console.error("[offline-tldr] message handler failed", error);
        sendResponse(undefined);
      });
      // Keep the response channel open for the async handler.
      return true;
    });
  },

  connect(name: string): PlatformPort {
    return wrapPort(chrome.runtime.connect({ name }));
  },

  onConnect(callback: (port: PlatformPort) => void): void {
    chrome.runtime.onConnect.addListener((port) => callback(wrapPort(port)));
  },

  async getActiveTab(): Promise<ActiveTab | undefined> {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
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
    chrome.tabs.onActivated.addListener(() => listener());
    chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
      // Loads finishing only; intermediate "loading" noise is dropped, and SPA
      // navigations arrive via the content script's page-changed notice.
      if (tab.active && changeInfo.status === "complete") {
        listener();
      }
    });
  },

  onTabRemoved(listener: (tabId: number) => void): void {
    chrome.tabs.onRemoved.addListener((tabId) => listener(tabId));
  },

  async injectContentScript(tabId: number): Promise<void> {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  },

  initPanelBehavior(): void {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((error: unknown) => console.error("[offline-tldr] sidePanel behavior failed", error));
  },

  async createContextMenus(items: readonly ContextMenuItem[]): Promise<void> {
    // The callback form: removeAll returns a promise only in newer browsers.
    await new Promise<void>((resolve) => {
      chrome.contextMenus.removeAll(() => {
        void chrome.runtime.lastError;
        resolve();
      });
    });
    for (const { id, title, contexts } of items) {
      const [first, ...rest] = contexts;
      if (first === undefined) {
        continue;
      }
      await new Promise<void>((resolve) => {
        chrome.contextMenus.create({ id, title, contexts: [first, ...rest] }, () => {
          // Read so Chrome does not report an unchecked error; an item that
          // failed is simply missing from the menu.
          void chrome.runtime.lastError;
          resolve();
        });
      });
    }
  },

  onContextMenuClick(listener: (click: ContextMenuClick) => void): void {
    chrome.contextMenus.onClicked.addListener((info, tab) => {
      listener({
        menuItemId: String(info.menuItemId),
        tabId: tab?.id,
        windowId: tab?.windowId,
        frameId: info.frameId,
        selectionText: info.selectionText,
      });
    });
  },

  openPanel(tabId: number | undefined, windowId: number | undefined): void {
    // Called before any await, so the click's or the shortcut's user gesture still holds.
    const target = tabId !== undefined ? { tabId } : windowId !== undefined ? { windowId } : null;
    if (target) {
      chrome.sidePanel.open(target).catch(() => {});
    }
  },

  onCommand(listener: (invocation: CommandInvocation) => void): void {
    chrome.commands.onCommand.addListener((name, tab) => {
      listener({ name, tabId: tab?.id, windowId: tab?.windowId });
    });
  },

  async commandShortcut(name: string): Promise<string> {
    const commands = await chrome.commands.getAll();
    return commands.find((command) => command.name === name)?.shortcut ?? "";
  },
};
