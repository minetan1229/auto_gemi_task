import { describe, expect, it, vi } from 'vitest';
import {
  SWEEP_ALARM_NAME,
  SWEEP_PERIOD_MINUTES,
  createServiceWorkerController,
} from '../../src/background/serviceWorker';
import {
  DOM_READY_NO_ACTION_MS,
  EMPTY_SESSION_STATE,
  IDLE_CLOSE_NO_ACTIVITY_MS,
  MUTE_BACKOFF_MS,
} from '../../src/domain/patrolPolicy';
import {
  type ApprovalLogEntry,
  DEFAULT_SETTINGS,
  type DebugLogEntry,
  type ExtensionSettings,
  type MutedFlagEntry,
  type PatrolSessionState,
  type StoragePort,
  type TabInfo,
  type TabPort,
} from '../../src/domain/types';

function createFakeStorage(initial?: {
  settings?: Partial<ExtensionSettings>;
  logs?: ApprovalLogEntry[];
  mutedFlags?: Record<string, MutedFlagEntry>;
  sessionState?: PatrolSessionState;
}) {
  let settings: ExtensionSettings = { ...DEFAULT_SETTINGS, ...(initial?.settings ?? {}) };
  let logs: ApprovalLogEntry[] = [...(initial?.logs ?? [])];
  let debugLogs: DebugLogEntry[] = [];
  let mutedFlags: Record<string, MutedFlagEntry> = { ...(initial?.mutedFlags ?? {}) };
  let sessionState: PatrolSessionState = structuredClone(
    initial?.sessionState ?? EMPTY_SESSION_STATE,
  );

  const storage: StoragePort = {
    getSettings: vi.fn(async () => ({ ...settings, blocklist: [...settings.blocklist] })),
    saveSettings: vi.fn(async (partial) => {
      settings = { ...settings, ...partial };
      return { ...settings, blocklist: [...settings.blocklist] };
    }),
    getApprovalLogs: vi.fn(async () => [...logs]),
    appendApprovalLog: vi.fn(async (entry) => {
      logs = [
        ...logs,
        { ts: entry.ts, convId: entry.convId, actionType: entry.actionType, ok: entry.ok },
      ];
      return [...logs];
    }),
    getDebugLogs: vi.fn(async () => [...debugLogs]),
    appendDebugLog: vi.fn(async (entry) => {
      debugLogs = [...debugLogs, entry];
      return [...debugLogs];
    }),
    clearDebugLogs: vi.fn(async () => {
      debugLogs = [];
    }),
    getMutedFlags: vi.fn(async () => structuredClone(mutedFlags)),
    setMutedFlags: vi.fn(async (next) => {
      mutedFlags = structuredClone(next);
    }),
    clearMutedFlags: vi.fn(async () => {
      mutedFlags = {};
    }),
    getSessionState: vi.fn(async () => structuredClone(sessionState)),
    setSessionState: vi.fn(async (next) => {
      sessionState = structuredClone(next);
    }),
  };

  return {
    storage,
    getCurrentSession: () => sessionState,
    getCurrentMuted: () => mutedFlags,
  };
}

function createFakeTabs(initialTabs: TabInfo[] = []) {
  let nextId = 100;
  const tabMap = new Map<number, TabInfo>();
  for (const tab of initialTabs) {
    tabMap.set(tab.id, tab);
  }

  const tabs: TabPort = {
    queryGeminiTabs: vi.fn(async () => Array.from(tabMap.values())),
    createBackgroundTab: vi.fn(async (url: string) => {
      const id = nextId++;
      const created: TabInfo = { id, pendingUrl: url, active: false };
      tabMap.set(id, created);
      return created;
    }),
    closeTab: vi.fn(async (tabId: number) => {
      tabMap.delete(tabId);
    }),
    getTab: vi.fn(async (tabId: number) => tabMap.get(tabId) ?? null),
  };

  return { tabs, tabMap };
}

describe('serviceWorker', () => {
  it('exports expected alarm constants', () => {
    expect(SWEEP_ALARM_NAME).toBe('agt_sweep_auto_tabs');
    expect(SWEEP_PERIOD_MINUTES).toBe(0.5);
  });

  it('does not open tabs on FLAGGED_CONVS when extension or patrol is disabled', async () => {
    const fakeStorage = createFakeStorage({ settings: { enabled: true, patrolEnabled: false } });
    const fakeTabs = createFakeTabs();
    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => 10_000,
    });

    const result = await controller.handleMessage({
      type: 'FLAGGED_CONVS',
      sidebarReady: true,
      convs: [{ convId: 'abc', url: 'https://gemini.google.com/app/abc', title: 'Task' }],
    });

    expect(result).toEqual({ opened: false, throttled: false, hasMore: false });
    expect(fakeTabs.tabs.queryGeminiTabs).not.toHaveBeenCalled();
    expect(fakeTabs.tabs.createBackgroundTab).not.toHaveBeenCalled();
  });

  it('deduplicates open tabs via url and pendingUrl and opens only unopen flagged conversations', async () => {
    const fakeStorage = createFakeStorage();
    const fakeTabs = createFakeTabs([
      { id: 1, url: 'https://gemini.google.com/u/0/app/c_already1', active: true },
      { id: 2, pendingUrl: 'https://gemini.google.com/spark/already2', active: false },
    ]);
    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => 50_000,
    });

    const result = await controller.handleMessage({
      type: 'FLAGGED_CONVS',
      sidebarReady: true,
      convs: [
        { convId: 'already1', url: 'https://gemini.google.com/app/already1', title: 'One' },
        { convId: 'already2', url: 'https://gemini.google.com/spark/already2', title: 'Two' },
        { convId: 'fresh3', url: 'https://gemini.google.com/app/fresh3', title: 'Three' },
      ],
    });

    expect(result).toEqual({
      opened: true,
      tabId: 100,
      convId: 'fresh3',
      throttled: false,
      hasMore: false,
    });
    expect(fakeTabs.tabs.createBackgroundTab).toHaveBeenCalledTimes(1);
    expect(fakeTabs.tabs.createBackgroundTab).toHaveBeenCalledWith(
      'https://gemini.google.com/app/fresh3',
    );
    expect(fakeStorage.getCurrentSession().autoTabs['100']).toMatchObject({
      tabId: 100,
      convId: 'fresh3',
      createdAt: 50_000,
      closeAt: 50_000 + IDLE_CLOSE_NO_ACTIVITY_MS,
    });
  });

  it('serializes concurrent FLAGGED_CONVS mutations so duplicate tabs are never opened', async () => {
    const fakeStorage = createFakeStorage();
    const fakeTabs = createFakeTabs();
    const origCreate = fakeTabs.tabs.createBackgroundTab;
    fakeTabs.tabs.createBackgroundTab = vi.fn(async (url: string) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return origCreate(url);
    });

    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => 10_000,
    });

    const payload = {
      type: 'FLAGGED_CONVS' as const,
      sidebarReady: true,
      convs: [{ convId: 'race1', url: 'https://gemini.google.com/app/race1', title: 'Race' }],
    };

    const [first, second] = await Promise.all([
      controller.handleMessage(payload),
      controller.handleMessage(payload),
    ]);

    expect(first).toEqual({
      opened: true,
      tabId: 100,
      convId: 'race1',
      throttled: false,
      hasMore: false,
    });
    expect(second).toEqual({ opened: false, throttled: false, hasMore: false });
    expect(fakeTabs.tabs.createBackgroundTab).toHaveBeenCalledTimes(1);
  });

  it('handles HEARTBEAT_STATUS by updating active tabs, muting false flags, and closing idle tabs', async () => {
    let clock = 10_000;
    const fakeStorage = createFakeStorage({
      sessionState: {
        ...EMPTY_SESSION_STATE,
        autoTabs: {
          '100': {
            tabId: 100,
            convId: 'false-flag',
            createdAt: 10_000,
            domReadyAt: null,
            lastActivityAt: null,
            closeAt: 10_000 + IDLE_CLOSE_NO_ACTIVITY_MS,
            acted: false,
          },
        },
      },
    });
    const fakeTabs = createFakeTabs([
      { id: 100, url: 'https://gemini.google.com/app/false-flag', active: false },
    ]);
    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => clock,
    });

    await controller.handleMessage(
      {
        type: 'HEARTBEAT_STATUS',
        convId: 'false-flag',
        domReady: true,
        generating: false,
        hasCard: false,
        acted: false,
      },
      100,
    );
    expect(fakeStorage.getCurrentSession().autoTabs['100']?.domReadyAt).toBe(10_000);
    expect(fakeTabs.tabs.closeTab).not.toHaveBeenCalled();

    clock += DOM_READY_NO_ACTION_MS;
    await controller.handleMessage(
      {
        type: 'HEARTBEAT_STATUS',
        convId: 'false-flag',
        domReady: true,
        generating: false,
        hasCard: false,
        acted: false,
      },
      100,
    );

    expect(fakeTabs.tabs.closeTab).toHaveBeenCalledWith(100);
    expect(fakeStorage.getCurrentSession().autoTabs['100']).toBeUndefined();
    expect(fakeStorage.getCurrentMuted()['false-flag']).toEqual({
      mutedUntil: clock + MUTE_BACKOFF_MS[0],
      strikes: 1,
      lastFlaggedAt: clock,
    });
  });

  it('handles IS_AUTO_TAB, LOG_APPROVAL, GET_STATE, and RESET_MUTED_FLAGS', async () => {
    const fakeStorage = createFakeStorage({
      mutedFlags: {
        activeMute: { mutedUntil: 20_000, strikes: 1, lastFlaggedAt: 5_000 },
        expiredMute: { mutedUntil: 9_000, strikes: 1, lastFlaggedAt: 1_000 },
      },
      sessionState: {
        ...EMPTY_SESSION_STATE,
        autoTabs: {
          '55': {
            tabId: 55,
            convId: 'conv-55',
            createdAt: 10_000,
            domReadyAt: null,
            lastActivityAt: null,
            closeAt: 38_000,
            acted: false,
          },
        },
      },
    });
    const fakeTabs = createFakeTabs();
    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => 10_000,
    });

    expect(await controller.handleMessage({ type: 'IS_AUTO_TAB' }, 55)).toEqual({
      isAutoTab: true,
      convId: 'conv-55',
    });
    expect(await controller.handleMessage({ type: 'IS_AUTO_TAB' }, 99)).toEqual({
      isAutoTab: false,
      convId: null,
    });

    await controller.handleMessage({
      type: 'LOG_APPROVAL',
      entry: { ts: 10_000, convId: 'conv-55', actionType: 'always_allow', ok: true },
    });

    const state = await controller.handleMessage({ type: 'GET_STATE' });
    expect(state).toEqual({
      settings: DEFAULT_SETTINGS,
      logs: [{ ts: 10_000, convId: 'conv-55', actionType: 'always_allow', ok: true }],
      debugLogs: [],
      mutedCount: 1,
      activeAutoTabs: 1,
    });

    expect(await controller.handleMessage({ type: 'RESET_MUTED_FLAGS' })).toEqual({ ok: true });
    expect(fakeStorage.getCurrentMuted()).toEqual({});
  });

  it('sweeps due tabs and orphaned tabs on sweepTabs and handleStartup, and cleans up on handleTabRemoved', async () => {
    const fakeStorage = createFakeStorage({
      sessionState: {
        autoTabs: {
          '10': {
            tabId: 10,
            convId: 'due',
            createdAt: 1_000,
            domReadyAt: null,
            lastActivityAt: null,
            closeAt: 5_000,
            acted: false,
          },
          '20': {
            tabId: 20,
            convId: 'orphan',
            createdAt: 1_000,
            domReadyAt: null,
            lastActivityAt: null,
            closeAt: 50_000,
            acted: false,
          },
          '30': {
            tabId: 30,
            convId: 'healthy',
            createdAt: 1_000,
            domReadyAt: null,
            lastActivityAt: null,
            closeAt: 50_000,
            acted: false,
          },
        },
        latchedFlags: { due: 1_000 },
        recentOpened: { old: 1_000, recent: 9_000 },
        lastTabOpenedAt: 9_000,
      },
    });
    const fakeTabs = createFakeTabs([
      { id: 10, url: 'https://gemini.google.com/app/due', active: false },
      { id: 30, url: 'https://gemini.google.com/app/healthy', active: false },
    ]);
    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => 10_000,
    });

    await controller.sweepTabs();

    expect(fakeTabs.tabs.closeTab).toHaveBeenCalledWith(10);
    expect(fakeStorage.getCurrentSession().autoTabs['10']).toBeUndefined();
    expect(fakeStorage.getCurrentSession().autoTabs['20']).toBeUndefined();
    expect(fakeStorage.getCurrentSession().autoTabs['30']).toBeDefined();

    await controller.handleTabRemoved(30);
    expect(fakeStorage.getCurrentSession().autoTabs['30']).toBeUndefined();

    await controller.handleStartup();
    expect(fakeStorage.getCurrentSession().autoTabs).toEqual({});
  });

  it('stores and clears debug logs only when debugMode is enabled', async () => {
    const fakeStorage = createFakeStorage({ settings: { debugMode: false } });
    const fakeTabs = createFakeTabs();
    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => 50_000,
    });

    const ignored = await controller.handleMessage({
      type: 'LOG_DEBUG',
      entry: { ts: 50_000, source: 'content', event: 'CARD_SKIP', detail: 'no_deny_guard' },
    });
    expect(ignored).toEqual({ ok: false, ignored: true });

    await fakeStorage.storage.saveSettings({ debugMode: true });
    const stored = await controller.handleMessage({
      type: 'LOG_DEBUG',
      entry: { ts: 50_001, source: 'content', event: 'CARD_MATCH', detail: 'conv=abc' },
    });
    expect(stored).toEqual({ ok: true, count: 1 });

    const state = (await controller.handleMessage({ type: 'GET_STATE' })) as {
      debugLogs: DebugLogEntry[];
    };
    expect(state.debugLogs).toHaveLength(1);
    expect(state.debugLogs[0]?.event).toBe('CARD_MATCH');

    await controller.handleMessage({ type: 'CLEAR_DEBUG_LOGS' });
    const clearedState = (await controller.handleMessage({ type: 'GET_STATE' })) as {
      debugLogs: DebugLogEntry[];
    };
    expect(clearedState.debugLogs).toHaveLength(0);
  });

  it('triggers approval notification only when notifyOnApprove is enabled and entry is ok', async () => {
    const fakeStorage = createFakeStorage({ settings: { notifyOnApprove: true } });
    const fakeTabs = createFakeTabs();
    const notifyApproval = vi.fn(async () => {});
    const controller = createServiceWorkerController({
      storage: fakeStorage.storage,
      tabs: fakeTabs.tabs,
      now: () => 60_000,
      notifyApproval,
    });

    await controller.handleMessage({
      type: 'LOG_APPROVAL',
      entry: { ts: 60_000, convId: 'conv-n1', actionType: 'always_allow', ok: true },
    });
    expect(notifyApproval).toHaveBeenCalledTimes(1);

    await fakeStorage.storage.saveSettings({ notifyOnApprove: false });
    await controller.handleMessage({
      type: 'LOG_APPROVAL',
      entry: { ts: 60_001, convId: 'conv-n2', actionType: 'always_allow', ok: true },
    });
    expect(notifyApproval).toHaveBeenCalledTimes(1);
  });
});
