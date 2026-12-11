import { describe, expect, it } from 'vitest';
import {
  DOM_READY_NO_ACTION_MS,
  EMPTY_SESSION_STATE,
  IDLE_CLOSE_AFTER_ACTIVITY_MS,
  IDLE_CLOSE_NO_ACTIVITY_MS,
  MAX_APPROVAL_LOGS,
  MAX_SESSION_MAP_ENTRIES,
  MUTE_BACKOFF_MS,
  RECENT_OPEN_COOLDOWN_MS,
  TAB_OPEN_MIN_INTERVAL_MS,
  computeNextMuteEntry,
  createAutoTabState,
  evaluateHeartbeatTransition,
  extractConversationIdFromUrl,
  findTabsDueToClose,
  isConversationMuted,
  pruneSessionState,
  reconcileFlaggedConversations,
} from '../../src/domain/patrolPolicy';
import type {
  AutoTabState,
  FlaggedConversation,
  MutedFlagEntry,
  PatrolSessionState,
} from '../../src/domain/types';

const makeConv = (convId: string): FlaggedConversation => ({
  convId,
  url: `https://gemini.google.com/app/${convId}`,
  title: `Chat ${convId}`,
});

describe('patrolPolicy constants', () => {
  it('exposes expected policy timing and cap constants', () => {
    expect(MUTE_BACKOFF_MS).toEqual([5 * 60_000, 30 * 60_000, 24 * 60 * 60_000]);
    expect(DOM_READY_NO_ACTION_MS).toBe(8_000);
    expect(RECENT_OPEN_COOLDOWN_MS).toBe(90_000);
    expect(TAB_OPEN_MIN_INTERVAL_MS).toBe(2_500);
    expect(IDLE_CLOSE_AFTER_ACTIVITY_MS).toBe(15_000);
    expect(IDLE_CLOSE_NO_ACTIVITY_MS).toBe(28_000);
    expect(MAX_SESSION_MAP_ENTRIES).toBe(200);
    expect(MAX_APPROVAL_LOGS).toBe(50);
    expect(EMPTY_SESSION_STATE).toEqual({
      autoTabs: {},
      latchedFlags: {},
      recentOpened: {},
      lastTabOpenedAt: 0,
    });
  });
});

describe('extractConversationIdFromUrl', () => {
  it('extracts conversation ID from /app/<id> and /spark/<id>', () => {
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/abc123')).toBe('abc123');
    expect(extractConversationIdFromUrl('https://gemini.google.com/spark/xyz789')).toBe('xyz789');
  });

  it('supports optional /u/<index>/ account prefix', () => {
    expect(extractConversationIdFromUrl('https://gemini.google.com/u/0/app/abc123')).toBe('abc123');
    expect(extractConversationIdFromUrl('https://gemini.google.com/u/12/spark/xyz789')).toBe(
      'xyz789',
    );
  });

  it('strips leading c_ prefix from conversation IDs', () => {
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/c_abc123')).toBe('abc123');
    expect(extractConversationIdFromUrl('https://gemini.google.com/u/1/spark/c_xyz789')).toBe(
      'xyz789',
    );
  });

  it('handles query parameters, hashes, and trailing slashes', () => {
    expect(
      extractConversationIdFromUrl('https://gemini.google.com/app/c_abc123/?hl=en#section'),
    ).toBe('abc123');
  });

  it('returns null for non-Gemini origins, non-https, malformed URLs, or missing IDs', () => {
    expect(extractConversationIdFromUrl('http://gemini.google.com/app/abc123')).toBeNull();
    expect(extractConversationIdFromUrl('https://evil.com/app/abc123')).toBeNull();
    expect(
      extractConversationIdFromUrl('https://gemini.google.com.evil.com/app/abc123'),
    ).toBeNull();
    expect(extractConversationIdFromUrl('https://gemini.google.com/app')).toBeNull();
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/')).toBeNull();
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/c_')).toBeNull();
    expect(extractConversationIdFromUrl('https://gemini.google.com/gems/abc123')).toBeNull();
    expect(extractConversationIdFromUrl('not a valid url')).toBeNull();
    expect(extractConversationIdFromUrl('')).toBeNull();
  });
});

describe('computeNextMuteEntry & isConversationMuted', () => {
  it('applies graduated mute backoff 5m -> 30m -> 24h and caps at 24h', () => {
    const t0 = 1_000_000;
    const first = computeNextMuteEntry(undefined, t0);
    expect(first).toEqual({
      mutedUntil: t0 + 5 * 60_000,
      strikes: 1,
      lastFlaggedAt: t0,
    });

    const t1 = t0 + 400_000;
    const second = computeNextMuteEntry(first, t1);
    expect(second).toEqual({
      mutedUntil: t1 + 30 * 60_000,
      strikes: 2,
      lastFlaggedAt: t1,
    });

    const t2 = t1 + 2_000_000;
    const third = computeNextMuteEntry(second, t2);
    expect(third).toEqual({
      mutedUntil: t2 + 24 * 60 * 60_000,
      strikes: 3,
      lastFlaggedAt: t2,
    });

    const t3 = t2 + 90_000_000;
    const fourth = computeNextMuteEntry(third, t3);
    expect(fourth).toEqual({
      mutedUntil: t3 + 24 * 60 * 60_000,
      strikes: 4,
      lastFlaggedAt: t3,
    });
  });

  it('evaluates mute status against current timestamp', () => {
    const mutedFlags: Record<string, MutedFlagEntry> = {
      conv1: { mutedUntil: 500_000, strikes: 1, lastFlaggedAt: 200_000 },
    };
    expect(isConversationMuted(mutedFlags, 'conv1', 499_999)).toBe(true);
    expect(isConversationMuted(mutedFlags, 'conv1', 500_000)).toBe(false);
    expect(isConversationMuted(mutedFlags, 'conv1', 500_001)).toBe(false);
    expect(isConversationMuted(mutedFlags, 'missing', 100_000)).toBe(false);
  });
});

describe('pruneSessionState', () => {
  it('removes recentOpened entries older than or equal to 90s cooldown', () => {
    const now = 200_000;
    const state: PatrolSessionState = {
      autoTabs: {},
      latchedFlags: { a: 100_000 },
      recentOpened: {
        expiredExact: now - RECENT_OPEN_COOLDOWN_MS,
        expiredOld: now - RECENT_OPEN_COOLDOWN_MS - 1,
        active: now - RECENT_OPEN_COOLDOWN_MS + 1,
      },
      lastTabOpenedAt: 150_000,
    };

    const pruned = pruneSessionState(state, now);
    expect(pruned.recentOpened).toEqual({ active: now - RECENT_OPEN_COOLDOWN_MS + 1 });
    expect(pruned.latchedFlags).toEqual({ a: 100_000 });
    expect(pruned.lastTabOpenedAt).toBe(150_000);
  });

  it('caps latchedFlags and recentOpened to MAX_SESSION_MAP_ENTRIES keeping newest timestamps', () => {
    const now = 1_000_000;
    const latchedFlags: Record<string, number> = {};
    const recentOpened: Record<string, number> = {};

    for (let i = 0; i < MAX_SESSION_MAP_ENTRIES + 25; i += 1) {
      latchedFlags[`l_${i}`] = now - i;
      recentOpened[`r_${i}`] = now - i;
    }

    const state: PatrolSessionState = {
      autoTabs: {},
      latchedFlags,
      recentOpened,
      lastTabOpenedAt: now,
    };

    const pruned = pruneSessionState(state, now);
    expect(Object.keys(pruned.latchedFlags)).toHaveLength(MAX_SESSION_MAP_ENTRIES);
    expect(Object.keys(pruned.recentOpened)).toHaveLength(MAX_SESSION_MAP_ENTRIES);
    expect(pruned.latchedFlags.l_0).toBe(now);
    expect(pruned.latchedFlags[`l_${MAX_SESSION_MAP_ENTRIES - 1}`]).toBe(
      now - (MAX_SESSION_MAP_ENTRIES - 1),
    );
    expect(pruned.latchedFlags[`l_${MAX_SESSION_MAP_ENTRIES}`]).toBeUndefined();
    expect(pruned.recentOpened.r_0).toBe(now);
    expect(pruned.recentOpened[`r_${MAX_SESSION_MAP_ENTRIES}`]).toBeUndefined();
  });
});

describe('reconcileFlaggedConversations', () => {
  it('preserves latchedFlags and opens nothing when sidebarReady is false', () => {
    const state: PatrolSessionState = {
      autoTabs: {},
      latchedFlags: { conv1: 10_000 },
      recentOpened: { conv1: 10_000 },
      lastTabOpenedAt: 10_000,
    };

    const result = reconcileFlaggedConversations({
      state,
      mutedFlags: {},
      convs: [],
      openConvIds: new Set(),
      sidebarReady: false,
      now: 200_000,
    });

    expect(result.toOpen).toBeNull();
    expect(result.nextState).toBe(state);
    expect(result.nextState.latchedFlags).toEqual({ conv1: 10_000 });
  });

  it('releases latchedFlags for conversations no longer flagged when sidebarReady is true', () => {
    const state: PatrolSessionState = {
      autoTabs: {},
      latchedFlags: { gone: 10_000, stillFlagged: 12_000 },
      recentOpened: {},
      lastTabOpenedAt: 10_000,
    };

    const result = reconcileFlaggedConversations({
      state,
      mutedFlags: {},
      convs: [makeConv('stillFlagged')],
      openConvIds: new Set(),
      sidebarReady: true,
      now: 20_000,
    });

    expect(result.toOpen).toBeNull();
    expect(result.nextState.latchedFlags).toEqual({ stillFlagged: 12_000 });
  });

  it('skips open, autoTab, latched, active recentOpened, and muted conversations', () => {
    const now = 200_000;
    const autoTab = createAutoTabState(99, 'inAutoTab', now - 5_000);
    const state: PatrolSessionState = {
      autoTabs: { '99': autoTab },
      latchedFlags: { latched: now - 10_000 },
      recentOpened: {
        recent: now - 30_000,
        expiredRecent: now - RECENT_OPEN_COOLDOWN_MS - 1_000,
      },
      lastTabOpenedAt: now - 10_000,
    };
    const mutedFlags: Record<string, MutedFlagEntry> = {
      muted: { mutedUntil: now + 60_000, strikes: 1, lastFlaggedAt: now - 1_000 },
    };

    const convs = [
      makeConv('alreadyOpen'),
      makeConv('inAutoTab'),
      makeConv('latched'),
      makeConv('recent'),
      makeConv('muted'),
      makeConv('expiredRecent'),
      makeConv('secondEligible'),
    ];

    const result = reconcileFlaggedConversations({
      state,
      mutedFlags,
      convs,
      openConvIds: new Set(['alreadyOpen']),
      sidebarReady: true,
      now,
    });

    expect(result.toOpen).toEqual(makeConv('expiredRecent'));
    expect(result.nextState.latchedFlags.expiredRecent).toBe(now);
    expect(result.nextState.recentOpened.expiredRecent).toBe(now);
    expect(result.nextState.lastTabOpenedAt).toBe(now);
  });

  it('enforces TAB_OPEN_MIN_INTERVAL_MS between tab opens', () => {
    const now = 50_000;
    const state: PatrolSessionState = {
      autoTabs: {},
      latchedFlags: {},
      recentOpened: {},
      lastTabOpenedAt: now - (TAB_OPEN_MIN_INTERVAL_MS - 1),
    };

    const blocked = reconcileFlaggedConversations({
      state,
      mutedFlags: {},
      convs: [makeConv('c1')],
      openConvIds: new Set(),
      sidebarReady: true,
      now,
    });
    expect(blocked.toOpen).toBeNull();
    expect(blocked.nextState.lastTabOpenedAt).toBe(state.lastTabOpenedAt);
    expect(blocked.nextState.latchedFlags).toEqual({});

    const allowed = reconcileFlaggedConversations({
      state,
      mutedFlags: {},
      convs: [makeConv('c1')],
      openConvIds: new Set(),
      sidebarReady: true,
      now: now + 1,
    });
    expect(allowed.toOpen).toEqual(makeConv('c1'));
    expect(allowed.nextState.lastTabOpenedAt).toBe(now + 1);
    expect(allowed.nextState.latchedFlags.c1).toBe(now + 1);
    expect(allowed.nextState.recentOpened.c1).toBe(now + 1);
  });

  it('opens immediately on initial EMPTY_SESSION_STATE', () => {
    const now = 10_000;
    const result = reconcileFlaggedConversations({
      state: EMPTY_SESSION_STATE,
      mutedFlags: {},
      convs: [makeConv('first')],
      openConvIds: new Set(),
      sidebarReady: true,
      now,
    });

    expect(result.toOpen).toEqual(makeConv('first'));
    expect(result.nextState.lastTabOpenedAt).toBe(now);
    expect(result.nextState.latchedFlags).toEqual({ first: now });
    expect(result.nextState.recentOpened).toEqual({ first: now });
  });
});

describe('createAutoTabState', () => {
  it('initializes auto tab state with no-activity close deadline', () => {
    const tab = createAutoTabState(42, 'convA', 100_000);
    expect(tab).toEqual({
      tabId: 42,
      convId: 'convA',
      createdAt: 100_000,
      domReadyAt: null,
      lastActivityAt: null,
      closeAt: 100_000 + IDLE_CLOSE_NO_ACTIVITY_MS,
      acted: false,
    });
  });
});

describe('evaluateHeartbeatTransition', () => {
  it('anchors domReadyAt on first domReady signal and keeps it stable', () => {
    const tab0 = createAutoTabState(1, 'c1', 10_000);
    const r1 = evaluateHeartbeatTransition(
      tab0,
      { domReady: false, generating: false, hasCard: false, acted: false },
      12_000,
    );
    expect(r1.nextTab.domReadyAt).toBeNull();
    expect(r1.shouldMute).toBe(false);
    expect(r1.shouldClose).toBe(false);

    const r2 = evaluateHeartbeatTransition(
      r1.nextTab,
      { domReady: true, generating: false, hasCard: false, acted: false },
      15_000,
    );
    expect(r2.nextTab.domReadyAt).toBe(15_000);
    expect(r2.shouldMute).toBe(false);
    expect(r2.shouldClose).toBe(false);

    const r3 = evaluateHeartbeatTransition(
      r2.nextTab,
      { domReady: true, generating: false, hasCard: false, acted: false },
      22_999,
    );
    expect(r3.nextTab.domReadyAt).toBe(15_000);
    expect(r3.shouldMute).toBe(false);
    expect(r3.shouldClose).toBe(false);
  });

  it('mutes and closes immediately when 8s elapse after domReady with no card, generating, or action', () => {
    const tab0 = createAutoTabState(1, 'c1', 10_000);
    const r1 = evaluateHeartbeatTransition(
      tab0,
      { domReady: true, generating: false, hasCard: false, acted: false },
      15_000,
    );
    const r2 = evaluateHeartbeatTransition(
      r1.nextTab,
      { domReady: true, generating: false, hasCard: false, acted: false },
      15_000 + DOM_READY_NO_ACTION_MS,
    );
    expect(r2.shouldMute).toBe(true);
    expect(r2.shouldClose).toBe(true);
    expect(r2.nextTab.closeAt).toBe(15_000 + DOM_READY_NO_ACTION_MS);
  });

  it('closes without muting if DOM never becomes ready before 28s no-activity timeout', () => {
    const tab0 = createAutoTabState(1, 'c1', 10_000);
    const r1 = evaluateHeartbeatTransition(
      tab0,
      { domReady: false, generating: false, hasCard: false, acted: false },
      10_000 + IDLE_CLOSE_NO_ACTIVITY_MS,
    );
    expect(r1.shouldMute).toBe(false);
    expect(r1.shouldClose).toBe(true);
    expect(r1.nextTab.closeAt).toBe(10_000 + IDLE_CLOSE_NO_ACTIVITY_MS);
  });

  it('extends closeAt by 15s on activity and closes without muting once 15s idle after acting', () => {
    const tab0 = createAutoTabState(1, 'c1', 10_000);
    const r1 = evaluateHeartbeatTransition(
      tab0,
      { domReady: true, generating: false, hasCard: true, acted: true },
      14_000,
    );
    expect(r1.nextTab.acted).toBe(true);
    expect(r1.nextTab.lastActivityAt).toBe(14_000);
    expect(r1.nextTab.closeAt).toBe(14_000 + IDLE_CLOSE_AFTER_ACTIVITY_MS);
    expect(r1.shouldMute).toBe(false);
    expect(r1.shouldClose).toBe(false);

    const r2 = evaluateHeartbeatTransition(
      r1.nextTab,
      { domReady: true, generating: false, hasCard: false, acted: false },
      28_999,
    );
    expect(r2.nextTab.acted).toBe(true);
    expect(r2.shouldMute).toBe(false);
    expect(r2.shouldClose).toBe(false);

    const r3 = evaluateHeartbeatTransition(
      r2.nextTab,
      { domReady: true, generating: false, hasCard: false, acted: false },
      29_000,
    );
    expect(r3.shouldMute).toBe(false);
    expect(r3.shouldClose).toBe(true);
  });

  it('keeps tab open while generating even past 8s from domReady', () => {
    const tab0 = createAutoTabState(1, 'c1', 10_000);
    const r1 = evaluateHeartbeatTransition(
      tab0,
      { domReady: true, generating: true, hasCard: false, acted: false },
      12_000,
    );
    const r2 = evaluateHeartbeatTransition(
      r1.nextTab,
      { domReady: true, generating: true, hasCard: false, acted: false },
      25_000,
    );
    expect(r2.shouldMute).toBe(false);
    expect(r2.shouldClose).toBe(false);
    expect(r2.nextTab.lastActivityAt).toBe(25_000);
    expect(r2.nextTab.closeAt).toBe(25_000 + IDLE_CLOSE_AFTER_ACTIVITY_MS);
  });
});

describe('findTabsDueToClose', () => {
  it('returns only tabs whose closeAt is less than or equal to now', () => {
    const t1: AutoTabState = { ...createAutoTabState(1, 'c1', 0), closeAt: 10_000 };
    const t2: AutoTabState = { ...createAutoTabState(2, 'c2', 0), closeAt: 20_000 };
    const t3: AutoTabState = { ...createAutoTabState(3, 'c3', 0), closeAt: 20_001 };

    const due = findTabsDueToClose({ '1': t1, '2': t2, '3': t3 }, 20_000);
    expect(due).toEqual([t1, t2]);
  });
});
