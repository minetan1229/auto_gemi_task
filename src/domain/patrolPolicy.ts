import type {
  AutoTabState,
  FlaggedConversation,
  MutedFlagEntry,
  PatrolSessionState,
} from './types';

export const MUTE_BACKOFF_MS = [5 * 60_000, 30 * 60_000, 24 * 60 * 60_000] as const;
export const DOM_READY_NO_ACTION_MS = 8_000;
export const RECENT_OPEN_COOLDOWN_MS = 90_000;
export const TAB_OPEN_MIN_INTERVAL_MS = 2_500;
export const IDLE_CLOSE_AFTER_ACTIVITY_MS = 15_000;
export const IDLE_CLOSE_NO_ACTIVITY_MS = 28_000;
export const MAX_SESSION_MAP_ENTRIES = 200;
export const MAX_APPROVAL_LOGS = 50;

export const EMPTY_SESSION_STATE: PatrolSessionState = {
  autoTabs: {},
  latchedFlags: {},
  recentOpened: {},
  lastTabOpenedAt: 0,
};

const GEMINI_ORIGIN = 'https://gemini.google.com';
const CONVERSATION_PATH_RE = /^(?:\/u\/\d+)?\/(?:app|spark)\/([^/]+)(?:\/|$)/;
const RESERVED_APP_SEGMENTS: ReadonlySet<string> = new Set([
  'new',
  'settings',
  'extensions',
  'gems',
  'gem',
  'saved-info',
  'updates',
  'faq',
  'help',
  'download',
]);

export interface ReconcileFlaggedParams {
  readonly state: PatrolSessionState;
  readonly mutedFlags: Readonly<Record<string, MutedFlagEntry>>;
  readonly convs: readonly FlaggedConversation[];
  readonly openConvIds: ReadonlySet<string>;
  readonly sidebarReady: boolean;
  readonly now: number;
}

export interface ReconcileFlaggedResult {
  readonly nextState: PatrolSessionState;
  readonly toOpen: FlaggedConversation | null;
  readonly throttled?: boolean;
  readonly hasMore?: boolean;
}

export interface HeartbeatSignal {
  readonly domReady: boolean;
  readonly generating: boolean;
  readonly hasCard: boolean;
  readonly cardSkipped?: boolean;
  readonly acted: boolean;
}

export interface HeartbeatTransitionResult {
  readonly nextTab: AutoTabState;
  readonly shouldMute: boolean;
  readonly shouldClose: boolean;
}

function capTimestampMap(
  entries: Readonly<Record<string, number>>,
  maxEntries: number,
): Record<string, number> {
  const pairs = Object.entries(entries);
  if (pairs.length <= maxEntries) {
    return { ...entries };
  }
  pairs.sort((a, b) => b[1] - a[1]);
  const capped: Record<string, number> = {};
  for (const [key, value] of pairs.slice(0, maxEntries)) {
    capped[key] = value;
  }
  return capped;
}

export function extractConversationIdFromUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.origin !== GEMINI_ORIGIN) {
    return null;
  }

  const match = CONVERSATION_PATH_RE.exec(parsed.pathname);
  const rawId = match?.[1];
  if (!rawId) {
    return null;
  }

  const normalized = rawId.replace(/^c_/, '');
  if (normalized.length === 0 || RESERVED_APP_SEGMENTS.has(normalized.toLowerCase())) {
    return null;
  }
  return normalized;
}

export function computeNextMuteEntry(
  prev: MutedFlagEntry | undefined,
  now: number,
): MutedFlagEntry {
  const strikes = (prev?.strikes ?? 0) + 1;
  const idx = Math.min(strikes - 1, MUTE_BACKOFF_MS.length - 1);
  const duration = MUTE_BACKOFF_MS[idx] ?? MUTE_BACKOFF_MS[2];
  return {
    mutedUntil: now + duration,
    strikes,
    lastFlaggedAt: now,
  };
}

export function isConversationMuted(
  mutedFlags: Readonly<Record<string, MutedFlagEntry>>,
  convId: string,
  now: number,
): boolean {
  const entry = mutedFlags[convId];
  return entry !== undefined && now < entry.mutedUntil;
}

export function pruneSessionState(state: PatrolSessionState, now: number): PatrolSessionState {
  const activeRecent: Record<string, number> = {};
  for (const [convId, openedAt] of Object.entries(state.recentOpened)) {
    if (now - openedAt < RECENT_OPEN_COOLDOWN_MS) {
      activeRecent[convId] = openedAt;
    }
  }

  return {
    autoTabs: state.autoTabs,
    latchedFlags: capTimestampMap(state.latchedFlags, MAX_SESSION_MAP_ENTRIES),
    recentOpened: capTimestampMap(activeRecent, MAX_SESSION_MAP_ENTRIES),
    lastTabOpenedAt: state.lastTabOpenedAt,
  };
}

export function reconcileFlaggedConversations(
  params: ReconcileFlaggedParams,
): ReconcileFlaggedResult {
  const { state, mutedFlags, convs, openConvIds, sidebarReady, now } = params;

  if (!sidebarReady) {
    return { nextState: state, toOpen: null, throttled: false, hasMore: false };
  }

  const pruned = pruneSessionState(state, now);
  const flaggedIds = new Set(convs.map((conv) => conv.convId));
  const nextLatchedFlags: Record<string, number> = {};
  for (const [convId, latchedAt] of Object.entries(pruned.latchedFlags)) {
    if (flaggedIds.has(convId)) {
      nextLatchedFlags[convId] = latchedAt;
    }
  }

  const autoTabConvIds = new Set(Object.values(pruned.autoTabs).map((tab) => tab.convId));

  const eligibleCandidates = convs.filter(
    (conv) =>
      !openConvIds.has(conv.convId) &&
      !autoTabConvIds.has(conv.convId) &&
      nextLatchedFlags[conv.convId] === undefined &&
      pruned.recentOpened[conv.convId] === undefined &&
      !isConversationMuted(mutedFlags, conv.convId, now),
  );
  const candidate = eligibleCandidates[0] ?? null;

  const intervalSatisfied =
    pruned.lastTabOpenedAt === 0 || now - pruned.lastTabOpenedAt >= TAB_OPEN_MIN_INTERVAL_MS;

  if (candidate === null || !intervalSatisfied) {
    return {
      nextState: {
        ...pruned,
        latchedFlags: nextLatchedFlags,
      },
      toOpen: null,
      throttled: candidate !== null && !intervalSatisfied,
      hasMore: eligibleCandidates.length > 0 && !intervalSatisfied,
    };
  }

  const updatedLatched = capTimestampMap(
    { ...nextLatchedFlags, [candidate.convId]: now },
    MAX_SESSION_MAP_ENTRIES,
  );
  const updatedRecent = capTimestampMap(
    { ...pruned.recentOpened, [candidate.convId]: now },
    MAX_SESSION_MAP_ENTRIES,
  );

  return {
    nextState: {
      autoTabs: pruned.autoTabs,
      latchedFlags: updatedLatched,
      recentOpened: updatedRecent,
      lastTabOpenedAt: now,
    },
    toOpen: candidate,
    throttled: false,
    hasMore: eligibleCandidates.length > 1,
  };
}

export function reconcileNetworkFlaggedConversations(
  params: Omit<ReconcileFlaggedParams, 'sidebarReady'>,
): ReconcileFlaggedResult {
  const { state, mutedFlags, convs, openConvIds, now } = params;
  const pruned = pruneSessionState(state, now);
  const autoTabConvIds = new Set(Object.values(pruned.autoTabs).map((tab) => tab.convId));

  const eligibleCandidates = convs.filter(
    (conv) =>
      !openConvIds.has(conv.convId) &&
      !autoTabConvIds.has(conv.convId) &&
      pruned.recentOpened[conv.convId] === undefined &&
      !isConversationMuted(mutedFlags, conv.convId, now),
  );
  const candidate = eligibleCandidates[0] ?? null;

  const intervalSatisfied =
    pruned.lastTabOpenedAt === 0 || now - pruned.lastTabOpenedAt >= TAB_OPEN_MIN_INTERVAL_MS;

  if (candidate === null || !intervalSatisfied) {
    return {
      nextState: pruned,
      toOpen: null,
      throttled: candidate !== null && !intervalSatisfied,
      hasMore: eligibleCandidates.length > 0 && !intervalSatisfied,
    };
  }

  const updatedRecent = capTimestampMap(
    { ...pruned.recentOpened, [candidate.convId]: now },
    MAX_SESSION_MAP_ENTRIES,
  );

  return {
    nextState: {
      autoTabs: pruned.autoTabs,
      latchedFlags: pruned.latchedFlags,
      recentOpened: updatedRecent,
      lastTabOpenedAt: now,
    },
    toOpen: candidate,
    throttled: false,
    hasMore: eligibleCandidates.length > 1,
  };
}

export function createAutoTabState(tabId: number, convId: string, now: number): AutoTabState {
  return {
    tabId,
    convId,
    createdAt: now,
    domReadyAt: null,
    lastActivityAt: null,
    closeAt: now + IDLE_CLOSE_NO_ACTIVITY_MS,
    acted: false,
  };
}

export function evaluateHeartbeatTransition(
  tab: AutoTabState,
  signal: HeartbeatSignal,
  now: number,
): HeartbeatTransitionResult {
  const domReadyAt = tab.domReadyAt ?? (signal.domReady ? now : null);
  const acted = tab.acted || signal.acted;
  const hasActionableCard = signal.hasCard && !signal.cardSkipped;
  const hasActivity = signal.generating || hasActionableCard || signal.acted;
  const lastActivityAt = hasActivity ? now : tab.lastActivityAt;

  let closeAt: number;
  if (hasActivity) {
    closeAt = now + IDLE_CLOSE_AFTER_ACTIVITY_MS;
  } else if (lastActivityAt !== null) {
    closeAt = lastActivityAt + IDLE_CLOSE_AFTER_ACTIVITY_MS;
  } else {
    closeAt = tab.createdAt + IDLE_CLOSE_NO_ACTIVITY_MS;
  }

  const isFalseFlag =
    domReadyAt !== null &&
    !acted &&
    lastActivityAt === null &&
    !signal.hasCard &&
    !signal.generating &&
    now - domReadyAt >= DOM_READY_NO_ACTION_MS;

  if (isFalseFlag) {
    return {
      nextTab: {
        ...tab,
        domReadyAt,
        lastActivityAt,
        closeAt: now,
        acted,
      },
      shouldMute: true,
      shouldClose: true,
    };
  }

  return {
    nextTab: {
      ...tab,
      domReadyAt,
      lastActivityAt,
      closeAt,
      acted,
    },
    shouldMute: false,
    shouldClose: now >= closeAt,
  };
}

export function findTabsDueToClose(
  autoTabs: Readonly<Record<string, AutoTabState>>,
  now: number,
): AutoTabState[] {
  return Object.values(autoTabs).filter((tab) => now >= tab.closeAt);
}
