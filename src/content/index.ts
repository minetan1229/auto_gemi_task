import { createIdempotentClicker } from '../adapters/domClicker';
import {
  createScopedObserver,
  scanConfirmationCards,
  scanSidebarFlaggedConvs,
} from '../adapters/domScanner';
import { createGeneratingTracker, isChatDomReady } from '../adapters/heartbeat';
import { tryFlushStuckInput } from '../adapters/stuckInputFlusher';
import { matchApprovalButton } from '../domain/approvalMatcher';
import { getOrderedLocaleRuleSets, resolveLocaleFromLang } from '../domain/locales/index';
import { extractConversationIdFromUrl } from '../domain/patrolPolicy';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type IsAutoTabResponse,
  type RuntimeMessage,
  type SupportedLocale,
} from '../domain/types';

export interface ContentRuntimeDeps {
  readonly doc: Document;
  readonly win: Window;
  readonly sendMessage: (message: RuntimeMessage) => Promise<unknown>;
  readonly getSettings: () => Promise<ExtensionSettings>;
  readonly now?: () => number;
  readonly sidebarThrottleMs?: number;
  readonly tickIntervalMs?: number;
}

export interface ContentRuntimeController {
  start(): Promise<void>;
  stop(): void;
  runCycle(): Promise<void>;
  updateSettings(next: ExtensionSettings): void;
}

const DEFAULT_SIDEBAR_THROTTLE_MS = 1_500;
const DEFAULT_TICK_INTERVAL_MS = 1_500;

function buildFlagSignature(convIds: readonly string[], sidebarReady: boolean): string {
  const sorted = [...convIds].sort();
  return `${sidebarReady ? '1' : '0'}:${sorted.join(',')}`;
}

export function createContentRuntime(deps: ContentRuntimeDeps): ContentRuntimeController {
  const now = deps.now ?? (() => Date.now());
  const sidebarThrottleMs = deps.sidebarThrottleMs ?? DEFAULT_SIDEBAR_THROTTLE_MS;
  const tickIntervalMs = deps.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;

  const clicker = createIdempotentClicker({ now });
  const generatingTracker = createGeneratingTracker(1_200, now);

  let settings: ExtensionSettings = DEFAULT_SETTINGS;
  let isAutoTab = false;
  let autoConvId: string | null = null;
  let lastHref = deps.win.location.href;
  let lastAutoApproveClickAt: number | null = null;
  let lastAutoApproveRespCount = 0;
  let hasUserInteracted = false;
  let lastSidebarScanAt = 0;
  let lastFlagSignature: string | null = null;
  let actedSinceLastHeartbeat = false;
  let observer: { disconnect(): void } | null = null;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const markUserInteraction = (): void => {
    hasUserInteracted = true;
  };

  function emitDebug(event: string, detail: string): void {
    if (!settings.debugMode) {
      return;
    }
    void deps.sendMessage({
      type: 'LOG_DEBUG',
      entry: {
        ts: now(),
        source: 'content',
        event,
        detail,
      },
    });
  }

  function resolvePreferredLocale(): SupportedLocale | undefined {
    if (settings.uiLocale !== 'auto') {
      const fromSetting = resolveLocaleFromLang(settings.uiLocale.replace('_', '-'));
      if (fromSetting) {
        return fromSetting;
      }
    }
    return resolveLocaleFromLang(deps.doc.documentElement.lang);
  }

  function checkRouteChange(): void {
    const currentHref = deps.win.location.href;
    if (currentHref !== lastHref) {
      lastHref = currentHref;
      lastAutoApproveClickAt = null;
      lastAutoApproveRespCount = 0;
      actedSinceLastHeartbeat = false;
      generatingTracker.reset();
      clicker.cancelAll();
      emitDebug('ROUTE_CHANGE', `conv=${currentConvId()}`);
    }
  }

  function currentConvId(): string {
    return extractConversationIdFromUrl(deps.win.location.href) ?? autoConvId ?? 'unknown';
  }

  async function processConfirmationCards(): Promise<boolean> {
    const scannedCards = scanConfirmationCards(deps.doc, deps.win);
    if (!settings.enabled || scannedCards.length === 0) {
      return scannedCards.length > 0;
    }

    const preferredLocale = resolvePreferredLocale();
    const ruleSets = getOrderedLocaleRuleSets(preferredLocale);

    for (const scanned of scannedCards) {
      const decision = matchApprovalButton(scanned.containerText, scanned.candidates, ruleSets, {
        allowFallback: settings.allowFallback,
        blocklist: settings.blocklist,
        preferredLocale,
      });
      if (!decision.matched) {
        emitDebug('CARD_SKIP', `conv=${currentConvId()} reason=${decision.reason}`);
        continue;
      }
      const targetButton = scanned.elementMap.get(decision.candidateId);
      if (!targetButton) {
        continue;
      }
      const convId = currentConvId();
      const actionType = decision.actionType;
      const scheduled = clicker.scheduleClick(targetButton, deps.doc.hidden, () => {
        lastAutoApproveClickAt = now();
        lastAutoApproveRespCount = deps.doc.querySelectorAll('model-response').length;
        actedSinceLastHeartbeat = true;
        emitDebug('CLICK_DISPATCHED', `conv=${convId} action=${actionType}`);
        void deps.sendMessage({
          type: 'LOG_APPROVAL',
          entry: {
            ts: now(),
            convId,
            actionType,
            ok: true,
          },
        });
      });
      if (scheduled) {
        emitDebug(
          'CARD_MATCH',
          `conv=${convId} action=${actionType} locale=${decision.matchedLocale}`,
        );
      }
    }

    return true;
  }

  async function processStuckInputFlush(generating: boolean): Promise<void> {
    if (!settings.enabled || !settings.flushStuckInput || !isAutoTab) {
      return;
    }
    const preferredLocale = resolvePreferredLocale();
    const ruleSets = getOrderedLocaleRuleSets(preferredLocale);
    const flushed = tryFlushStuckInput({
      doc: deps.doc,
      ruleSets,
      enabled: settings.flushStuckInput,
      isAutoTab,
      hasUserInteracted,
      lastAutoApproveClickAt,
      lastAutoApproveRespCount,
      generating,
      now: now(),
    });
    if (flushed) {
      actedSinceLastHeartbeat = true;
      emitDebug('FLUSH_INPUT', `conv=${currentConvId()}`);
      await deps.sendMessage({
        type: 'LOG_APPROVAL',
        entry: {
          ts: now(),
          convId: currentConvId(),
          actionType: 'flush_input',
          ok: true,
        },
      });
    }
  }

  async function processSidebarPatrol(): Promise<void> {
    if (isAutoTab || !settings.enabled || !settings.patrolEnabled) {
      return;
    }
    const timestamp = now();
    if (timestamp - lastSidebarScanAt < sidebarThrottleMs) {
      return;
    }
    lastSidebarScanAt = timestamp;
    const scanned = scanSidebarFlaggedConvs(deps.doc, deps.win.location.origin);
    const signature = buildFlagSignature(
      scanned.convs.map((c) => c.convId),
      scanned.sidebarReady,
    );
    if (signature === lastFlagSignature) {
      return;
    }
    lastFlagSignature = signature;
    emitDebug('PATROL_DELTA', `ready=${scanned.sidebarReady} flagged=${scanned.convs.length}`);
    await deps.sendMessage({
      type: 'FLAGGED_CONVS',
      convs: scanned.convs,
      sidebarReady: scanned.sidebarReady,
    });
  }

  async function processHeartbeat(generating: boolean, hasCard: boolean): Promise<void> {
    if (!isAutoTab) {
      return;
    }
    const acted = actedSinceLastHeartbeat;
    actedSinceLastHeartbeat = false;
    await deps.sendMessage({
      type: 'HEARTBEAT_STATUS',
      convId: currentConvId(),
      domReady: isChatDomReady(deps.doc),
      generating,
      hasCard,
      acted,
    });
  }

  async function runCycle(): Promise<void> {
    checkRouteChange();
    const generating = generatingTracker.sample(deps.doc, deps.win);
    const hasCard = await processConfirmationCards();
    await processStuckInputFlush(generating);
    await processSidebarPatrol();
    await processHeartbeat(generating, hasCard);
  }

  async function start(): Promise<void> {
    if (running) {
      return;
    }
    running = true;
    settings = await deps.getSettings();
    const autoTabInfo = (await deps.sendMessage({
      type: 'IS_AUTO_TAB',
    })) as IsAutoTabResponse | undefined;
    isAutoTab = Boolean(autoTabInfo?.isAutoTab);
    autoConvId = autoTabInfo?.convId ?? null;

    deps.doc.addEventListener('keydown', markUserInteraction, { capture: true, passive: true });
    deps.doc.addEventListener('input', markUserInteraction, { capture: true, passive: true });
    deps.doc.addEventListener('pointerdown', markUserInteraction, { capture: true, passive: true });

    observer = createScopedObserver(deps.doc, () => {
      void runCycle();
    });
    tickTimer = setInterval(() => {
      void runCycle();
    }, tickIntervalMs);
    await runCycle();
  }

  function stop(): void {
    if (!running) {
      return;
    }
    running = false;
    observer?.disconnect();
    observer = null;
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    clicker.cancelAll();
    deps.doc.removeEventListener('keydown', markUserInteraction, { capture: true });
    deps.doc.removeEventListener('input', markUserInteraction, { capture: true });
    deps.doc.removeEventListener('pointerdown', markUserInteraction, { capture: true });
  }

  function updateSettings(next: ExtensionSettings): void {
    settings = next;
  }

  return {
    start,
    stop,
    runCycle,
    updateSettings,
  };
}

function bootstrapContentScript(): void {
  const sendMessage = (message: RuntimeMessage): Promise<unknown> =>
    chrome.runtime.sendMessage(message).catch(() => undefined);

  const getSettings = async (): Promise<ExtensionSettings> => {
    const raw = await chrome.storage.local.get('agt_settings');
    const stored = raw.agt_settings as Partial<ExtensionSettings> | undefined;
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      blocklist: Array.isArray(stored?.blocklist)
        ? stored.blocklist.filter((item): item is string => typeof item === 'string')
        : DEFAULT_SETTINGS.blocklist,
    };
  };

  const runtime = createContentRuntime({
    doc: document,
    win: window,
    sendMessage,
    getSettings,
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes.agt_settings) {
      return;
    }
    const next = changes.agt_settings.newValue as Partial<ExtensionSettings> | undefined;
    runtime.updateSettings({
      ...DEFAULT_SETTINGS,
      ...next,
      blocklist: Array.isArray(next?.blocklist)
        ? next.blocklist.filter((item): item is string => typeof item === 'string')
        : DEFAULT_SETTINGS.blocklist,
    });
  });

  void runtime.start();
}

if (
  typeof window !== 'undefined' &&
  typeof document !== 'undefined' &&
  typeof chrome !== 'undefined' &&
  chrome.runtime &&
  chrome.storage
) {
  bootstrapContentScript();
}
