import { createChromeStorageAdapter } from '../adapters/storageAdapter';
import { createChromeTabAdapter } from '../adapters/tabAdapter';
import {
  computeNextMuteEntry,
  createAutoTabState,
  evaluateHeartbeatTransition,
  extractConversationIdFromUrl,
  findTabsDueToClose,
  pruneSessionState,
  reconcileFlaggedConversations,
} from '../domain/patrolPolicy';
import type {
  AutoTabState,
  IsAutoTabResponse,
  PatrolSessionState,
  PopupStateResponse,
  RuntimeMessage,
  StoragePort,
  TabPort,
} from '../domain/types';

export const SWEEP_ALARM_NAME = 'agt_sweep_auto_tabs';
export const SWEEP_PERIOD_MINUTES = 0.5;

export interface ServiceWorkerDeps {
  readonly storage: StoragePort;
  readonly tabs: TabPort;
  readonly now?: () => number;
}

export interface ServiceWorkerController {
  handleMessage(message: RuntimeMessage, senderTabId?: number): Promise<unknown>;
  sweepTabs(): Promise<void>;
  handleTabRemoved(tabId: number): Promise<void>;
  handleStartup(): Promise<void>;
}

export function createServiceWorkerController(deps: ServiceWorkerDeps): ServiceWorkerController {
  const getNow = deps.now ?? (() => Date.now());
  let queue: Promise<void> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function sweepOrphansAndDueTabs(): Promise<void> {
    await enqueue(async () => {
      const now = getNow();
      const session = await deps.storage.getSessionState();
      const dueIds = new Set(findTabsDueToClose(session.autoTabs, now).map((tab) => tab.tabId));
      const remainingAutoTabs: Record<string, AutoTabState> = {};

      for (const [key, tab] of Object.entries(session.autoTabs)) {
        if (dueIds.has(tab.tabId)) {
          await deps.tabs.closeTab(tab.tabId);
          continue;
        }
        const liveTab = await deps.tabs.getTab(tab.tabId);
        if (liveTab === null) {
          continue;
        }
        remainingAutoTabs[key] = tab;
      }

      const nextState = pruneSessionState(
        {
          ...session,
          autoTabs: remainingAutoTabs,
        },
        now,
      );
      await deps.storage.setSessionState(nextState);
    });
  }

  async function handleTabRemoved(tabId: number): Promise<void> {
    await enqueue(async () => {
      const now = getNow();
      const session = await deps.storage.getSessionState();
      const key = String(tabId);
      if (session.autoTabs[key] === undefined) {
        return;
      }
      const remainingAutoTabs: Record<string, AutoTabState> = {};
      for (const [entryKey, tab] of Object.entries(session.autoTabs)) {
        if (entryKey !== key) {
          remainingAutoTabs[entryKey] = tab;
        }
      }
      const nextState = pruneSessionState(
        {
          ...session,
          autoTabs: remainingAutoTabs,
        },
        now,
      );
      await deps.storage.setSessionState(nextState);
    });
  }

  async function handleMessage(message: RuntimeMessage, senderTabId?: number): Promise<unknown> {
    switch (message.type) {
      case 'FLAGGED_CONVS':
        return enqueue(async () => {
          const settings = await deps.storage.getSettings();
          if (!settings.enabled || !settings.patrolEnabled) {
            return { opened: false };
          }

          const now = getNow();
          const [session, mutedFlags, geminiTabs] = await Promise.all([
            deps.storage.getSessionState(),
            deps.storage.getMutedFlags(),
            deps.tabs.queryGeminiTabs(),
          ]);

          const openConvIds = new Set<string>();
          for (const tab of geminiTabs) {
            const rawUrl = tab.url || tab.pendingUrl;
            if (!rawUrl) {
              continue;
            }
            const convId = extractConversationIdFromUrl(rawUrl);
            if (convId !== null) {
              openConvIds.add(convId);
            }
          }

          const { nextState, toOpen } = reconcileFlaggedConversations({
            state: session,
            mutedFlags,
            convs: message.convs,
            openConvIds,
            sidebarReady: message.sidebarReady,
            now,
          });

          await deps.storage.setSessionState(nextState);

          if (toOpen === null) {
            return { opened: false };
          }

          const createdTab = await deps.tabs.createBackgroundTab(toOpen.url);
          const autoTab = createAutoTabState(createdTab.id, toOpen.convId, now);
          const updatedState: PatrolSessionState = {
            ...nextState,
            autoTabs: {
              ...nextState.autoTabs,
              [String(createdTab.id)]: autoTab,
            },
          };
          await deps.storage.setSessionState(updatedState);

          return { opened: true, tabId: createdTab.id, convId: toOpen.convId };
        });

      case 'HEARTBEAT_STATUS':
        return enqueue(async () => {
          const now = getNow();
          const session = await deps.storage.getSessionState();
          const matchedTab =
            (senderTabId !== undefined ? session.autoTabs[String(senderTabId)] : undefined) ??
            Object.values(session.autoTabs).find((tab) => tab.convId === message.convId);

          if (!matchedTab) {
            return { tracked: false };
          }

          const transition = evaluateHeartbeatTransition(
            matchedTab,
            {
              domReady: message.domReady,
              generating: message.generating,
              hasCard: message.hasCard,
              acted: message.acted,
            },
            now,
          );

          if (transition.shouldMute) {
            const mutedFlags = await deps.storage.getMutedFlags();
            const nextEntry = computeNextMuteEntry(mutedFlags[matchedTab.convId], now);
            await deps.storage.setMutedFlags({
              ...mutedFlags,
              [matchedTab.convId]: nextEntry,
            });
          }

          const matchedKey = String(matchedTab.tabId);
          if (transition.shouldClose) {
            await deps.tabs.closeTab(matchedTab.tabId);
            const remainingAutoTabs: Record<string, AutoTabState> = {};
            for (const [entryKey, tab] of Object.entries(session.autoTabs)) {
              if (entryKey !== matchedKey) {
                remainingAutoTabs[entryKey] = tab;
              }
            }
            const nextState = pruneSessionState(
              {
                ...session,
                autoTabs: remainingAutoTabs,
              },
              now,
            );
            await deps.storage.setSessionState(nextState);
            return { tracked: true, closed: true, muted: transition.shouldMute };
          }

          const nextState = pruneSessionState(
            {
              ...session,
              autoTabs: {
                ...session.autoTabs,
                [matchedKey]: transition.nextTab,
              },
            },
            now,
          );
          await deps.storage.setSessionState(nextState);
          return { tracked: true, closed: false, muted: transition.shouldMute };
        });

      case 'LOG_APPROVAL':
        return enqueue(async () => {
          const logs = await deps.storage.appendApprovalLog(message.entry);
          return { ok: true, count: logs.length };
        });

      case 'IS_AUTO_TAB': {
        const session = await deps.storage.getSessionState();
        const entry = senderTabId !== undefined ? session.autoTabs[String(senderTabId)] : undefined;
        const response: IsAutoTabResponse = {
          isAutoTab: entry !== undefined,
          convId: entry?.convId ?? null,
        };
        return response;
      }

      case 'GET_STATE': {
        const now = getNow();
        const [settings, logs, mutedFlags, session] = await Promise.all([
          deps.storage.getSettings(),
          deps.storage.getApprovalLogs(),
          deps.storage.getMutedFlags(),
          deps.storage.getSessionState(),
        ]);
        const mutedCount = Object.values(mutedFlags).filter(
          (entry) => now < entry.mutedUntil,
        ).length;
        const response: PopupStateResponse = {
          settings,
          logs,
          mutedCount,
          activeAutoTabs: Object.keys(session.autoTabs).length,
        };
        return response;
      }

      case 'RESET_MUTED_FLAGS':
        await deps.storage.clearMutedFlags();
        return { ok: true };
    }
  }

  return {
    handleMessage,
    sweepTabs: sweepOrphansAndDueTabs,
    handleTabRemoved,
    handleStartup: sweepOrphansAndDueTabs,
  };
}

if (
  typeof chrome !== 'undefined' &&
  chrome.runtime &&
  chrome.storage &&
  chrome.tabs &&
  chrome.alarms
) {
  const controller = createServiceWorkerController({
    storage: createChromeStorageAdapter(chrome.storage),
    tabs: createChromeTabAdapter(chrome.tabs),
  });

  const ensureSweepAlarm = (): void => {
    void chrome.alarms.create(SWEEP_ALARM_NAME, { periodInMinutes: SWEEP_PERIOD_MINUTES });
  };

  chrome.runtime.onInstalled.addListener(() => {
    ensureSweepAlarm();
    void controller.handleStartup();
  });

  chrome.runtime.onStartup.addListener(() => {
    ensureSweepAlarm();
    void controller.handleStartup();
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SWEEP_ALARM_NAME) {
      void controller.sweepTabs();
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void controller.handleTabRemoved(tabId);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void controller
      .handleMessage(message as RuntimeMessage, sender.tab?.id)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false }));
    return true;
  });

  ensureSweepAlarm();
}
