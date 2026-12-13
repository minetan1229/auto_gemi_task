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
  reconcileNetworkFlaggedConversations,
} from '../domain/patrolPolicy';
import type {
  ApprovalLogEntry,
  AutoTabState,
  IsAutoTabResponse,
  PatrolSessionState,
  PopupStateResponse,
  RuntimeMessage,
  StoragePort,
  TabPort,
  UiLocale,
  UiLocalePreference,
} from '../domain/types';

export const SWEEP_ALARM_NAME = 'agt_sweep_auto_tabs';
export const SWEEP_PERIOD_MINUTES = 0.5;

export interface ServiceWorkerDeps {
  readonly storage: StoragePort;
  readonly tabs: TabPort;
  readonly now?: () => number;
  readonly notifyApproval?: (
    entry: ApprovalLogEntry,
    uiLocale?: UiLocalePreference,
  ) => Promise<void>;
}

export interface ServiceWorkerController {
  handleMessage(message: RuntimeMessage, senderTabId?: number): Promise<unknown>;
  sweepTabs(): Promise<void>;
  handleTabRemoved(tabId: number): Promise<void>;
  handleStartup(): Promise<void>;
}

type LocaleMessagesMap = Readonly<Record<string, { readonly message: string }>>;

const localeMessageCache = new Map<UiLocale, LocaleMessagesMap>();

async function loadLocaleMessagesForSw(locale: UiLocale): Promise<LocaleMessagesMap | null> {
  const cached = localeMessageCache.get(locale);
  if (cached) {
    return cached;
  }
  try {
    const url = chrome.runtime.getURL(`_locales/${locale}/messages.json`);
    const response = await fetch(url);
    if (!response.ok) {
      return null;
    }
    const parsed = (await response.json()) as LocaleMessagesMap;
    localeMessageCache.set(locale, parsed);
    return parsed;
  } catch {
    return null;
  }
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

  async function appendSwDebug(event: string, detail: string): Promise<void> {
    const settings = await deps.storage.getSettings();
    if (!settings.debugMode) {
      return;
    }
    await deps.storage.appendDebugLog({
      ts: getNow(),
      source: 'sw',
      event,
      detail,
    });
  }

  async function sweepOrphansAndDueTabs(): Promise<void> {
    await enqueue(async () => {
      const now = getNow();
      const session = await deps.storage.getSessionState();
      const dueIds = new Set(findTabsDueToClose(session.autoTabs, now).map((tab) => tab.tabId));
      const remainingAutoTabs: Record<string, AutoTabState> = {};
      let closedCount = 0;
      let orphanCount = 0;

      for (const [key, tab] of Object.entries(session.autoTabs)) {
        if (dueIds.has(tab.tabId)) {
          await deps.tabs.closeTab(tab.tabId);
          closedCount++;
          continue;
        }
        const liveTab = await deps.tabs.getTab(tab.tabId);
        if (liveTab === null) {
          orphanCount++;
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

      const settings = await deps.storage.getSettings();
      let pingedCount = 0;
      if (settings.enabled) {
        const geminiTabs = await deps.tabs.queryGeminiTabs();
        for (const tab of geminiTabs) {
          if (deps.tabs.setAutoDiscardable) {
            await deps.tabs.setAutoDiscardable(tab.id, false);
          }
          if (deps.tabs.sendPingToTab) {
            await deps.tabs.sendPingToTab(tab.id);
            pingedCount++;
          }
        }
      }

      if (closedCount > 0 || orphanCount > 0 || pingedCount > 0) {
        await appendSwDebug(
          'SWEEP',
          `closed=${closedCount} orphans=${orphanCount} pinged=${pingedCount}`,
        );
      }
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
      await appendSwDebug('TAB_REMOVED', `tabId=${tabId}`);
    });
  }

  async function handleMessage(message: RuntimeMessage, senderTabId?: number): Promise<unknown> {
    switch (message.type) {
      case 'FLAGGED_CONVS':
        return enqueue(async () => {
          const settings = await deps.storage.getSettings();
          if (!settings.enabled || !settings.patrolEnabled) {
            return { opened: false, throttled: false, hasMore: false };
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

          const { nextState, toOpen, throttled, hasMore } = reconcileFlaggedConversations({
            state: session,
            mutedFlags,
            convs: message.convs,
            openConvIds,
            sidebarReady: message.sidebarReady,
            now,
          });

          await deps.storage.setSessionState(nextState);

          if (toOpen === null) {
            if (settings.debugMode) {
              await deps.storage.appendDebugLog({
                ts: now,
                source: 'sw',
                event: 'FLAGGED_CONVS',
                detail: `count=${message.convs.length} ready=${message.sidebarReady} opened=none throttled=${Boolean(throttled)}`,
              });
            }
            return { opened: false, throttled: Boolean(throttled), hasMore: Boolean(hasMore) };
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
          if (settings.debugMode) {
            await deps.storage.appendDebugLog({
              ts: now,
              source: 'sw',
              event: 'TAB_OPENED',
              detail: `conv=${toOpen.convId} tabId=${createdTab.id} hasMore=${Boolean(hasMore)}`,
            });
          }

          return {
            opened: true,
            tabId: createdTab.id,
            convId: toOpen.convId,
            throttled: false,
            hasMore: Boolean(hasMore),
          };
        });

      case 'NET_FLAGGED_CONVS':
        return enqueue(async () => {
          const settings = await deps.storage.getSettings();
          if (!settings.enabled || !settings.patrolEnabled) {
            return { opened: false, throttled: false, hasMore: false };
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

          const { nextState, toOpen, throttled, hasMore } = reconcileNetworkFlaggedConversations({
            state: session,
            mutedFlags,
            convs: message.convs,
            openConvIds,
            now,
          });

          await deps.storage.setSessionState(nextState);

          if (toOpen === null) {
            if (settings.debugMode) {
              await deps.storage.appendDebugLog({
                ts: now,
                source: 'sw',
                event: 'NET_FLAGGED_CONVS',
                detail: `rpc=${message.rpcids ?? ''} count=${message.convs.length} opened=none throttled=${Boolean(throttled)}`,
              });
            }
            return { opened: false, throttled: Boolean(throttled), hasMore: Boolean(hasMore) };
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
          if (settings.debugMode) {
            await deps.storage.appendDebugLog({
              ts: now,
              source: 'sw',
              event: 'NET_TAB_OPENED',
              detail: `rpc=${message.rpcids ?? ''} conv=${toOpen.convId} tabId=${createdTab.id}`,
            });
          }

          return {
            opened: true,
            tabId: createdTab.id,
            convId: toOpen.convId,
            throttled: false,
            hasMore: Boolean(hasMore),
          };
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
              cardSkipped: message.cardSkipped,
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
            await appendSwDebug(
              'FLAG_MUTED',
              `conv=${matchedTab.convId} strikes=${nextEntry.strikes}`,
            );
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
            await appendSwDebug(
              'TAB_CLOSED',
              `conv=${matchedTab.convId} muted=${transition.shouldMute}`,
            );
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
          const settings = await deps.storage.getSettings();
          if (message.entry.ok && settings.notifyOnApprove && deps.notifyApproval) {
            try {
              await deps.notifyApproval(message.entry, settings.uiLocale);
              await appendSwDebug(
                'NOTIFY_SENT',
                `conv=${message.entry.convId} action=${message.entry.actionType}`,
              );
            } catch {
              await appendSwDebug('NOTIFY_ERR', `conv=${message.entry.convId}`);
            }
          }
          return { ok: true, count: logs.length };
        });

      case 'LOG_DEBUG':
        return enqueue(async () => {
          const settings = await deps.storage.getSettings();
          if (!settings.debugMode) {
            return { ok: false, ignored: true };
          }
          const logs = await deps.storage.appendDebugLog(message.entry);
          return { ok: true, count: logs.length };
        });

      case 'CLEAR_DEBUG_LOGS':
        return enqueue(async () => {
          await deps.storage.clearDebugLogs();
          return { ok: true };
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
        const [settings, logs, debugLogs, mutedFlags, session] = await Promise.all([
          deps.storage.getSettings(),
          deps.storage.getApprovalLogs(),
          deps.storage.getDebugLogs(),
          deps.storage.getMutedFlags(),
          deps.storage.getSessionState(),
        ]);
        const mutedCount = Object.values(mutedFlags).filter(
          (entry) => now < entry.mutedUntil,
        ).length;
        const response: PopupStateResponse = {
          settings,
          logs,
          debugLogs,
          mutedCount,
          activeAutoTabs: Object.keys(session.autoTabs).length,
        };
        return response;
      }

      case 'RESET_MUTED_FLAGS':
        await deps.storage.clearMutedFlags();
        await appendSwDebug('RESET_MUTED', 'cleared');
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

async function createChromeApprovalNotification(
  entry: ApprovalLogEntry,
  uiLocale: UiLocalePreference = 'auto',
): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.notifications) {
    return;
  }
  const overrideMessages = uiLocale !== 'auto' ? await loadLocaleMessagesForSw(uiLocale) : null;
  const title =
    overrideMessages?.notifyApprovedTitle?.message ||
    chrome.i18n?.getMessage('notifyApprovedTitle') ||
    'Auto Gemini Task';
  const bodyPrefix =
    overrideMessages?.notifyApprovedBody?.message ||
    chrome.i18n?.getMessage('notifyApprovedBody') ||
    'Auto-approved';
  const iconUrl = chrome.runtime.getURL('icons/icon-128.png');
  await chrome.notifications.create(`agt-${entry.ts}-${entry.convId}`, {
    type: 'basic',
    iconUrl,
    title,
    message: `${bodyPrefix}: ${entry.convId} (${entry.actionType})`,
  });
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
    notifyApproval: createChromeApprovalNotification,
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
