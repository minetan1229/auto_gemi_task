import { EMPTY_SESSION_STATE, MAX_APPROVAL_LOGS } from '../domain/patrolPolicy';
import {
  type ApprovalLogEntry,
  DEFAULT_SETTINGS,
  type DebugLogEntry,
  type ExtensionSettings,
  type MutedFlagEntry,
  type PatrolSessionState,
  type StoragePort,
  type UiLocalePreference,
} from '../domain/types';

const SETTINGS_KEY = 'agt_settings';
const LOGS_KEY = 'agt_logs';
const DEBUG_LOGS_KEY = 'agt_debug_logs';
const MUTED_FLAGS_KEY = 'agt_muted_flags';
const SESSION_STATE_KEY = 'agt_session_state';
const MAX_DEBUG_LOGS = 100;
const MAX_DEBUG_DETAIL_LEN = 160;

const VALID_UI_LOCALES: ReadonlySet<string> = new Set([
  'auto',
  'en',
  'ja',
  'zh_CN',
  'zh_TW',
  'ko',
  'es',
  'fr',
  'de',
]);

export interface ChromeStorageAreas {
  readonly local: Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>;
  readonly session: Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>;
}

function sanitizeLogEntry(entry: ApprovalLogEntry): ApprovalLogEntry {
  return {
    ts: entry.ts,
    convId: entry.convId,
    actionType: entry.actionType,
    ok: entry.ok,
  };
}

function sanitizeDebugEntry(entry: DebugLogEntry): DebugLogEntry {
  const detail = String(entry.detail ?? '').slice(0, MAX_DEBUG_DETAIL_LEN);
  const event = String(entry.event ?? '').slice(0, 64);
  const source =
    entry.source === 'content' || entry.source === 'sw' || entry.source === 'popup'
      ? entry.source
      : 'content';
  return {
    ts: typeof entry.ts === 'number' ? entry.ts : Date.now(),
    source,
    event,
    detail,
  };
}

function resolveUiLocale(value: unknown): UiLocalePreference {
  if (typeof value === 'string' && VALID_UI_LOCALES.has(value)) {
    return value as UiLocalePreference;
  }
  return DEFAULT_SETTINGS.uiLocale;
}

export function sanitizeSettings(partial?: Partial<ExtensionSettings>): ExtensionSettings {
  return {
    enabled: typeof partial?.enabled === 'boolean' ? partial.enabled : DEFAULT_SETTINGS.enabled,
    patrolEnabled:
      typeof partial?.patrolEnabled === 'boolean'
        ? partial.patrolEnabled
        : DEFAULT_SETTINGS.patrolEnabled,
    allowFallback:
      typeof partial?.allowFallback === 'boolean'
        ? partial.allowFallback
        : DEFAULT_SETTINGS.allowFallback,
    flushStuckInput:
      typeof partial?.flushStuckInput === 'boolean'
        ? partial.flushStuckInput
        : DEFAULT_SETTINGS.flushStuckInput,
    notifyOnApprove:
      typeof partial?.notifyOnApprove === 'boolean'
        ? partial.notifyOnApprove
        : DEFAULT_SETTINGS.notifyOnApprove,
    debugMode:
      typeof partial?.debugMode === 'boolean' ? partial.debugMode : DEFAULT_SETTINGS.debugMode,
    uiLocale: resolveUiLocale(partial?.uiLocale),
    blocklist: Array.isArray(partial?.blocklist)
      ? partial.blocklist.filter((item): item is string => typeof item === 'string')
      : [...DEFAULT_SETTINGS.blocklist],
  };
}

export function createChromeStorageAdapter(storageArea?: ChromeStorageAreas): StoragePort {
  const resolveAreas = (): ChromeStorageAreas => storageArea ?? chrome.storage;

  async function getSettings(): Promise<ExtensionSettings> {
    const result = await resolveAreas().local.get(SETTINGS_KEY);
    const stored = result[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
    return sanitizeSettings(stored);
  }

  async function saveSettings(partial: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    const current = await getSettings();
    const next = sanitizeSettings({
      ...current,
      ...partial,
      uiLocale:
        partial.uiLocale !== undefined ? resolveUiLocale(partial.uiLocale) : current.uiLocale,
      blocklist: Array.isArray(partial.blocklist) ? [...partial.blocklist] : [...current.blocklist],
    });
    await resolveAreas().local.set({ [SETTINGS_KEY]: next });
    return next;
  }

  async function getApprovalLogs(): Promise<ApprovalLogEntry[]> {
    const result = await resolveAreas().local.get(LOGS_KEY);
    const raw = result[LOGS_KEY];
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((item) => sanitizeLogEntry(item as ApprovalLogEntry));
  }

  async function appendApprovalLog(entry: ApprovalLogEntry): Promise<ApprovalLogEntry[]> {
    const existing = await getApprovalLogs();
    const combined = [...existing, sanitizeLogEntry(entry)];
    const capped =
      combined.length > MAX_APPROVAL_LOGS
        ? combined.slice(combined.length - MAX_APPROVAL_LOGS)
        : combined;
    await resolveAreas().local.set({ [LOGS_KEY]: capped });
    return capped;
  }

  async function getDebugLogs(): Promise<DebugLogEntry[]> {
    const result = await resolveAreas().local.get(DEBUG_LOGS_KEY);
    const raw = result[DEBUG_LOGS_KEY];
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((item) => sanitizeDebugEntry(item as DebugLogEntry));
  }

  async function appendDebugLog(entry: DebugLogEntry): Promise<DebugLogEntry[]> {
    const existing = await getDebugLogs();
    const combined = [...existing, sanitizeDebugEntry(entry)];
    const capped =
      combined.length > MAX_DEBUG_LOGS
        ? combined.slice(combined.length - MAX_DEBUG_LOGS)
        : combined;
    await resolveAreas().local.set({ [DEBUG_LOGS_KEY]: capped });
    return capped;
  }

  async function clearDebugLogs(): Promise<void> {
    await resolveAreas().local.remove(DEBUG_LOGS_KEY);
  }

  async function getMutedFlags(): Promise<Record<string, MutedFlagEntry>> {
    const result = await resolveAreas().local.get(MUTED_FLAGS_KEY);
    const raw = result[MUTED_FLAGS_KEY];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {};
    }
    return { ...(raw as Record<string, MutedFlagEntry>) };
  }

  async function setMutedFlags(flags: Record<string, MutedFlagEntry>): Promise<void> {
    await resolveAreas().local.set({ [MUTED_FLAGS_KEY]: flags });
  }

  async function clearMutedFlags(): Promise<void> {
    await resolveAreas().local.remove(MUTED_FLAGS_KEY);
  }

  async function getSessionState(): Promise<PatrolSessionState> {
    const result = await resolveAreas().session.get(SESSION_STATE_KEY);
    const raw = result[SESSION_STATE_KEY] as Partial<PatrolSessionState> | undefined;
    if (!raw || typeof raw !== 'object') {
      return {
        autoTabs: { ...EMPTY_SESSION_STATE.autoTabs },
        latchedFlags: { ...EMPTY_SESSION_STATE.latchedFlags },
        recentOpened: { ...EMPTY_SESSION_STATE.recentOpened },
        lastTabOpenedAt: EMPTY_SESSION_STATE.lastTabOpenedAt,
      };
    }
    return {
      autoTabs: raw.autoTabs ?? {},
      latchedFlags: raw.latchedFlags ?? {},
      recentOpened: raw.recentOpened ?? {},
      lastTabOpenedAt: typeof raw.lastTabOpenedAt === 'number' ? raw.lastTabOpenedAt : 0,
    };
  }

  async function setSessionState(state: PatrolSessionState): Promise<void> {
    await resolveAreas().session.set({ [SESSION_STATE_KEY]: state });
  }

  return {
    getSettings,
    saveSettings,
    getApprovalLogs,
    appendApprovalLog,
    getDebugLogs,
    appendDebugLog,
    clearDebugLogs,
    getMutedFlags,
    setMutedFlags,
    clearMutedFlags,
    getSessionState,
    setSessionState,
  };
}
