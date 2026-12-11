import type { TabInfo, TabPort } from '../domain/types';

const GEMINI_TAB_URL_PATTERN = 'https://gemini.google.com/*';

export type ChromeTabsApi = Pick<
  typeof chrome.tabs,
  'query' | 'create' | 'update' | 'remove' | 'get'
>;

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

  async function createBackgroundTab(url: string): Promise<TabInfo> {
    const api = resolveApi();
    const created = await api.create({ url, active: false });
    const info = toTabInfo(created);
    if (info === null) {
      throw new Error('Failed to create background tab: missing tab id');
    }
    try {
      await api.update(info.id, { autoDiscardable: false });
    } catch {
      void 0;
    }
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
  };
}
