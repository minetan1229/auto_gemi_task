import { createIdempotentClicker } from '../adapters/domClicker';
import {
  type ScopedObserverHandle,
  createScopedObserver,
  scanConfirmationCards,
  scanSidebarFlaggedConvs,
} from '../adapters/domScanner';
import { createGeneratingTracker, isChatDomReady } from '../adapters/heartbeat';
import { sanitizeSettings } from '../adapters/storageAdapter';
import { tryFlushStuckInput } from '../adapters/stuckInputFlusher';
import { matchApprovalButton } from '../domain/approvalMatcher';
import {
  ALL_LOCALE_RULE_SETS,
  getOrderedLocaleRuleSets,
  resolveLocaleFromLang,
} from '../domain/locales/index';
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

interface CardScanOutcome {
  readonly hasCard: boolean;
  readonly cardSkipped: boolean;
}

interface FlaggedConvsResponse {
  readonly opened?: boolean;
  readonly throttled?: boolean;
  readonly hasMore?: boolean;
}

const DEFAULT_SIDEBAR_THROTTLE_MS = 1_500;
const DEFAULT_TICK_INTERVAL_MS = 1_500;
const MAZIQC_POLL_INTERVAL_MS = 15_000;
const ACCOUNT_PREFIX_RE = /^(\/u\/\d+)(?:\/|$)/;

function buildFlagSignature(convIds: readonly string[], sidebarReady: boolean): string {
  const sorted = [...convIds].sort();
  return `${sidebarReady ? '1' : '0'}:${sorted.join(',')}`;
}

export function createContentRuntime(deps: ContentRuntimeDeps): ContentRuntimeController {
  const now = deps.now ?? (() => Date.now());
  const sidebarThrottleMs = deps.sidebarThrottleMs ?? DEFAULT_SIDEBAR_THROTTLE_MS;
  const tickIntervalMs = deps.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;

  let settings: ExtensionSettings = DEFAULT_SETTINGS;
  const clicker = createIdempotentClicker({
    now,
    canClick: () => settings.enabled,
  });
  const generatingTracker = createGeneratingTracker(1_200, now);

  let isAutoTab = false;
  let autoConvId: string | null = null;
  let lastHref = deps.win.location.href;
  let lastAutoApproveClickAt: number | null = null;
  let lastAutoApproveRespCount = 0;
  let hasUserInteracted = false;
  let lastSidebarScanAt = 0;
  let lastNetPollAt = 0;
  let lastFlagSignature: string | null = null;
  let actedSinceLastHeartbeat = false;
  let observer: ScopedObserverHandle | null = null;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const markUserInteraction = (): void => {
    hasUserInteracted = true;
  };

  const handleVisibilityChange = (): void => {
    if (running) {
      void runCycle();
    }
  };

  const handleWindowMessage = (event: MessageEvent): void => {
    if (!running || event.source !== deps.win || event.origin !== deps.win.location.origin) {
      return;
    }
    const payload = event.data as {
      source?: unknown;
      kind?: unknown;
      convIds?: unknown;
      titles?: unknown;
      rpcids?: unknown;
      frameCount?: unknown;
      convCount?: unknown;
      matchedCount?: unknown;
    } | null;
    if (!payload || payload.source !== 'agt-net-probe') {
      return;
    }

    const rpcids = typeof payload.rpcids === 'string' ? payload.rpcids : '';
    if (payload.kind === 'telemetry') {
      const frames = typeof payload.frameCount === 'number' ? payload.frameCount : 0;
      const convs = typeof payload.convCount === 'number' ? payload.convCount : 0;
      const matched = typeof payload.matchedCount === 'number' ? payload.matchedCount : 0;
      emitDebug('NET_RPC', `rpc=${rpcids} frames=${frames} convs=${convs} matched=${matched}`);
      return;
    }

    if (
      isAutoTab ||
      !settings.enabled ||
      !settings.patrolEnabled ||
      !Array.isArray(payload.convIds)
    ) {
      return;
    }
    const activeConvId = currentConvId();
    const prefixMatch = ACCOUNT_PREFIX_RE.exec(deps.win.location.pathname);
    const accountPrefix = prefixMatch?.[1] ?? '';
    const titleMap =
      payload.titles && typeof payload.titles === 'object'
        ? (payload.titles as Record<string, unknown>)
        : null;
    const convs = payload.convIds
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && id !== activeConvId)
      .map((convId) => {
        const rawTitle = titleMap?.[convId];
        const title =
          typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.trim() : convId;
        return {
          convId,
          url: `${deps.win.location.origin}${accountPrefix}/app/${convId}`,
          title,
        };
      });
    if (convs.length === 0) {
      return;
    }
    emitDebug(
      'NET_SIGNAL',
      `rpc=${rpcids} convs=${convs
        .map((c) => c.convId)
        .slice(0, 3)
        .join(',')}`,
    );
    void deps.sendMessage({
      type: 'NET_FLAGGED_CONVS',
      convs,
      rpcids,
    });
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
      observer?.refresh();
      emitDebug('ROUTE_CHANGE', `conv=${currentConvId()}`);
    }
  }

  function currentConvId(): string {
    return extractConversationIdFromUrl(deps.win.location.href) ?? autoConvId ?? 'unknown';
  }

  async function processConfirmationCards(): Promise<CardScanOutcome> {
    const scannedCards = scanConfirmationCards(deps.doc, deps.win);
    if (scannedCards.length === 0) {
      return { hasCard: false, cardSkipped: false };
    }
    if (!settings.enabled) {
      return { hasCard: true, cardSkipped: true };
    }

    const preferredLocale = resolvePreferredLocale();
    const ruleSets = getOrderedLocaleRuleSets(preferredLocale);
    let anyMatched = false;

    for (const scanned of scannedCards) {
      let decision = matchApprovalButton(scanned.containerText, scanned.candidates, ruleSets, {
        allowFallback: settings.allowFallback,
        blocklist: settings.blocklist,
        preferredLocale,
      });
      if (
        !decision.matched &&
        decision.reason === 'no_deny_guard' &&
        preferredLocale !== undefined
      ) {
        decision = matchApprovalButton(
          scanned.containerText,
          scanned.candidates,
          ALL_LOCALE_RULE_SETS,
          {
            allowFallback: settings.allowFallback,
            blocklist: settings.blocklist,
          },
        );
      }
      if (!decision.matched) {
        emitDebug('CARD_SKIP', `conv=${currentConvId()} reason=${decision.reason}`);
        continue;
      }
      anyMatched = true;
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

    return { hasCard: true, cardSkipped: !anyMatched };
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
      lastAutoApproveClickAt = null;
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

  function triggerMaZiqcPollIfDue(timestamp: number): void {
    if (timestamp - lastNetPollAt < MAZIQC_POLL_INTERVAL_MS) {
      return;
    }
    lastNetPollAt = timestamp;
    try {
      deps.win.postMessage(
        { source: 'agt-content', kind: 'poll-maziqc' },
        deps.win.location.origin,
      );
    } catch {
      void 0;
    }
  }

  async function processSidebarPatrol(): Promise<void> {
    if (isAutoTab || !settings.enabled || !settings.patrolEnabled) {
      return;
    }
    const timestamp = now();
    triggerMaZiqcPollIfDue(timestamp);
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
    emitDebug(
      'PATROL_DELTA',
      `ready=${scanned.sidebarReady} items=${scanned.itemCount ?? 0} badges=${scanned.badgeCount ?? 0} flagged=${scanned.convs.length}`,
    );
    const response = (await deps.sendMessage({
      type: 'FLAGGED_CONVS',
      convs: scanned.convs,
      sidebarReady: scanned.sidebarReady,
    })) as FlaggedConvsResponse | undefined;
    if (response?.throttled || response?.hasMore) {
      lastFlagSignature = null;
    }
  }

  async function processHeartbeat(
    generating: boolean,
    cardOutcome: CardScanOutcome,
  ): Promise<void> {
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
      hasCard: cardOutcome.hasCard,
      cardSkipped: cardOutcome.cardSkipped,
      acted,
    });
  }

  async function runCycle(): Promise<void> {
    checkRouteChange();
    observer?.refresh();
    const generating = generatingTracker.sample(deps.doc, deps.win);
    const cardOutcome = await processConfirmationCards();
    await processStuckInputFlush(generating);
    await processSidebarPatrol();
    await processHeartbeat(generating, cardOutcome);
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
    deps.doc.addEventListener('visibilitychange', handleVisibilityChange);
    deps.win.addEventListener('message', handleWindowMessage);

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
    deps.doc.removeEventListener('visibilitychange', handleVisibilityChange);
    deps.win.removeEventListener('message', handleWindowMessage);
  }

  function updateSettings(next: ExtensionSettings): void {
    settings = next;
    if (!next.enabled) {
      clicker.cancelAll();
    }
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
    return sanitizeSettings(stored);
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
    runtime.updateSettings(sanitizeSettings(next));
  });

  chrome.runtime.onMessage.addListener((message: unknown) => {
    if (
      message !== null &&
      typeof message === 'object' &&
      (message as { type?: unknown }).type === 'PING_SCAN'
    ) {
      void runtime.runCycle();
    }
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
