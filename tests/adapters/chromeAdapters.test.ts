import { describe, expect, it, vi } from 'vitest';
import { createChromeStorageAdapter } from '../../src/adapters/storageAdapter';
import { createChromeTabAdapter } from '../../src/adapters/tabAdapter';
import { EMPTY_SESSION_STATE, MAX_APPROVAL_LOGS } from '../../src/domain/patrolPolicy';
import { type ApprovalLogEntry, DEFAULT_SETTINGS } from '../../src/domain/types';

function createMemoryStorageArea() {
  const store = new Map<string, unknown>();

  const get = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
    if (typeof keys === 'string') {
      const value = store.get(keys);
      return value === undefined ? {} : { [keys]: structuredClone(value) };
    }
    if (Array.isArray(keys)) {
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        const value = store.get(key);
        if (value !== undefined) {
          result[key] = structuredClone(value);
        }
      }
      return result;
    }
    const all: Record<string, unknown> = {};
    for (const [key, value] of store.entries()) {
      all[key] = structuredClone(value);
    }
    return all;
  });

  const set = vi.fn(async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) {
      store.set(key, structuredClone(value));
    }
  });

  const remove = vi.fn(async (keys: string | string[]) => {
    const keyList = Array.isArray(keys) ? keys : [keys];
    for (const key of keyList) {
      store.delete(key);
    }
  });

  return {
    store,
    area: {
      get: get as unknown as chrome.storage.StorageArea['get'],
      set: set as unknown as chrome.storage.StorageArea['set'],
      remove: remove as unknown as chrome.storage.StorageArea['remove'],
    },
    spies: { get, set, remove },
  };
}

describe('createChromeStorageAdapter', () => {
  it('merges partial settings with DEFAULT_SETTINGS and saves updates under agt_settings', async () => {
    const local = createMemoryStorageArea();
    const session = createMemoryStorageArea();
    const adapter = createChromeStorageAdapter({ local: local.area, session: session.area });

    expect(await adapter.getSettings()).toEqual(DEFAULT_SETTINGS);

    local.store.set('agt_settings', { enabled: false, blocklist: ['delete'] });
    expect(await adapter.getSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      enabled: false,
      blocklist: ['delete'],
    });

    const saved = await adapter.saveSettings({ flushStuckInput: true });
    expect(saved).toEqual({
      ...DEFAULT_SETTINGS,
      enabled: false,
      flushStuckInput: true,
      blocklist: ['delete'],
    });
    expect(local.store.get('agt_settings')).toEqual(saved);
  });

  it('caps approval logs at MAX_APPROVAL_LOGS and strips extra properties', async () => {
    const local = createMemoryStorageArea();
    const session = createMemoryStorageArea();
    const adapter = createChromeStorageAdapter({ local: local.area, session: session.area });

    for (let i = 0; i < MAX_APPROVAL_LOGS + 5; i++) {
      const entryWithExtra = {
        ts: 1000 + i,
        convId: `conv-${i}`,
        actionType: 'always_allow' as const,
        ok: true,
        secretBody: 'should-not-be-stored',
      } as ApprovalLogEntry;
      await adapter.appendApprovalLog(entryWithExtra);
    }

    const logs = await adapter.getApprovalLogs();
    expect(logs).toHaveLength(MAX_APPROVAL_LOGS);
    expect(logs[0]?.convId).toBe('conv-5');
    expect(logs[MAX_APPROVAL_LOGS - 1]?.convId).toBe(`conv-${MAX_APPROVAL_LOGS + 4}`);
    for (const log of logs) {
      expect(Object.keys(log).sort()).toEqual(['actionType', 'convId', 'ok', 'ts']);
    }
    expect(local.store.has('agt_logs')).toBe(true);
  });

  it('reads, writes, and clears muted flags under agt_muted_flags', async () => {
    const local = createMemoryStorageArea();
    const session = createMemoryStorageArea();
    const adapter = createChromeStorageAdapter({ local: local.area, session: session.area });

    expect(await adapter.getMutedFlags()).toEqual({});

    const flags = {
      abc: { mutedUntil: 5000, strikes: 1, lastFlaggedAt: 1000 },
    };
    await adapter.setMutedFlags(flags);
    expect(await adapter.getMutedFlags()).toEqual(flags);
    expect(local.store.get('agt_muted_flags')).toEqual(flags);

    await adapter.clearMutedFlags();
    expect(await adapter.getMutedFlags()).toEqual({});
    expect(local.store.has('agt_muted_flags')).toBe(false);
  });

  it('returns EMPTY_SESSION_STATE by default and persists session state under agt_session_state', async () => {
    const local = createMemoryStorageArea();
    const session = createMemoryStorageArea();
    const adapter = createChromeStorageAdapter({ local: local.area, session: session.area });

    expect(await adapter.getSessionState()).toEqual(EMPTY_SESSION_STATE);

    const nextState = {
      autoTabs: {
        '42': {
          tabId: 42,
          convId: 'abc',
          createdAt: 1000,
          domReadyAt: null,
          lastActivityAt: null,
          closeAt: 29000,
          acted: false,
        },
      },
      latchedFlags: { abc: 1000 },
      recentOpened: { abc: 1000 },
      lastTabOpenedAt: 1000,
    };
    await adapter.setSessionState(nextState);
    expect(await adapter.getSessionState()).toEqual(nextState);
    expect(session.store.get('agt_session_state')).toEqual(nextState);
  });
});

describe('createChromeTabAdapter', () => {
  it('queries Gemini tabs by URL pattern and filters tabs without id', async () => {
    const query = vi.fn(async () => [
      { id: 1, url: 'https://gemini.google.com/app/111', active: true },
      { id: undefined, url: 'https://gemini.google.com/app/222', active: false },
      { id: 3, pendingUrl: 'https://gemini.google.com/spark/333', active: false },
    ]);
    const tabsApi = {
      query: query as unknown as typeof chrome.tabs.query,
      create: vi.fn() as unknown as typeof chrome.tabs.create,
      update: vi.fn() as unknown as typeof chrome.tabs.update,
      remove: vi.fn() as unknown as typeof chrome.tabs.remove,
      get: vi.fn() as unknown as typeof chrome.tabs.get,
    };

    const adapter = createChromeTabAdapter(tabsApi);
    const tabs = await adapter.queryGeminiTabs();

    expect(query).toHaveBeenCalledWith({ url: 'https://gemini.google.com/*' });
    expect(tabs).toEqual([
      { id: 1, url: 'https://gemini.google.com/app/111', pendingUrl: undefined, active: true },
      {
        id: 3,
        url: undefined,
        pendingUrl: 'https://gemini.google.com/spark/333',
        active: false,
      },
    ]);
  });

  it('creates a background tab and disables autoDiscardable, ignoring update errors', async () => {
    const create = vi.fn(async () => ({
      id: 10,
      pendingUrl: 'https://gemini.google.com/app/abc',
      active: false,
    }));
    const update = vi.fn(async () => {
      throw new Error('autoDiscardable unsupported');
    });
    const tabsApi = {
      query: vi.fn() as unknown as typeof chrome.tabs.query,
      create: create as unknown as typeof chrome.tabs.create,
      update: update as unknown as typeof chrome.tabs.update,
      remove: vi.fn() as unknown as typeof chrome.tabs.remove,
      get: vi.fn() as unknown as typeof chrome.tabs.get,
    };

    const adapter = createChromeTabAdapter(tabsApi);
    const created = await adapter.createBackgroundTab('https://gemini.google.com/app/abc');

    expect(create).toHaveBeenCalledWith({
      url: 'https://gemini.google.com/app/abc',
      active: false,
    });
    expect(update).toHaveBeenCalledWith(10, { autoDiscardable: false });
    expect(created).toEqual({
      id: 10,
      url: undefined,
      pendingUrl: 'https://gemini.google.com/app/abc',
      active: false,
    });
  });

  it('throws when create returns a tab without an id', async () => {
    const tabsApi = {
      query: vi.fn() as unknown as typeof chrome.tabs.query,
      create: vi.fn(async () => ({ active: false })) as unknown as typeof chrome.tabs.create,
      update: vi.fn() as unknown as typeof chrome.tabs.update,
      remove: vi.fn() as unknown as typeof chrome.tabs.remove,
      get: vi.fn() as unknown as typeof chrome.tabs.get,
    };

    const adapter = createChromeTabAdapter(tabsApi);
    await expect(
      adapter.createBackgroundTab('https://gemini.google.com/app/abc'),
    ).rejects.toThrow();
  });

  it('ignores errors when closing an already-closed tab and returns null for missing getTab', async () => {
    const remove = vi.fn(async () => {
      throw new Error('No tab with id');
    });
    const get = vi
      .fn()
      .mockResolvedValueOnce({ id: 7, url: 'https://gemini.google.com/app/xyz', active: false })
      .mockRejectedValueOnce(new Error('No tab with id'));

    const tabsApi = {
      query: vi.fn() as unknown as typeof chrome.tabs.query,
      create: vi.fn() as unknown as typeof chrome.tabs.create,
      update: vi.fn() as unknown as typeof chrome.tabs.update,
      remove: remove as unknown as typeof chrome.tabs.remove,
      get: get as unknown as typeof chrome.tabs.get,
    };

    const adapter = createChromeTabAdapter(tabsApi);

    await expect(adapter.closeTab(99)).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith(99);

    expect(await adapter.getTab(7)).toEqual({
      id: 7,
      url: 'https://gemini.google.com/app/xyz',
      pendingUrl: undefined,
      active: false,
    });
    expect(await adapter.getTab(99)).toBeNull();
  });
});
