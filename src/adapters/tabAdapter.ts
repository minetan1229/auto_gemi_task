import type { TabCommandMessage, TabInfo, TabPort } from '../domain/types';

const GEMINI_TAB_URL_PATTERN = 'https://gemini.google.com/*';

export type ChromeTabsApi = Pick<
  typeof chrome.tabs,
  'query' | 'create' | 'update' | 'remove' | 'get'
> & {
  readonly sendMessage?: (tabId: number, message: TabCommandMessage) => Promise<unknown>;
};

function toTabInfo(tab: chrome.tabs.Tab): TabInfo | null {
  if (typeof tab.id !== 'number') {
    return null;
  }
  return {
    id: tab.id,
    url: tab.url,
    pendingUrl: tab.pendingUrl,
    active: Boolean(tab.active),
  };
}

export function createChromeTabAdapter(tabsApi?: ChromeTabsApi): TabPort {
  const resolveApi = (): ChromeTabsApi => tabsApi ?? chrome.tabs;

  async function queryGeminiTabs(): Promise<TabInfo[]> {
    const rawTabs = await resolveApi().query({ url: GEMINI_TAB_URL_PATTERN });
    const result: TabInfo[] = [];
    for (const rawTab of rawTabs) {
      const info = toTabInfo(rawTab);
      if (info !== null) {
        result.push(info);
      }
    }
    return result;
  }

  async function setAutoDiscardable(tabId: number, autoDiscardable: boolean): Promise<void> {
    try {
      await resolveApi().update(tabId, { autoDiscardable });
    } catch {
      void 0;
    }
  }

  async function sendPingToTab(tabId: number): Promise<void> {
    const api = resolveApi();
    if (!api.sendMessage) {
      return;
    }
    try {
      await api.sendMessage(tabId, { type: 'PING_SCAN' });
    } catch {
      void 0;
    }
  }

  async function createBackgroundTab(url: string): Promise<TabInfo> {
    const api = resolveApi();
    const created = await api.create({ url, active: false });
    const info = toTabInfo(created);
    if (info === null) {
      throw new Error('Failed to create background tab: missing tab id');
    }
    await setAutoDiscardable(info.id, false);
    return info;
  }

  async function closeTab(tabId: number): Promise<void> {
    try {
      await resolveApi().remove(tabId);
    } catch {
      void 0;
    }
  }

  async function getTab(tabId: number): Promise<TabInfo | null> {
    try {
      const tab = await resolveApi().get(tabId);
      return toTabInfo(tab);
    } catch {
      return null;
    }
  }

  return {
    queryGeminiTabs,
    createBackgroundTab,
    closeTab,
    getTab,
    setAutoDiscardable,
    sendPingToTab,
  };
}
