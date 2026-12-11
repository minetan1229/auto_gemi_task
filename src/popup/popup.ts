import { createChromeStorageAdapter } from '../adapters/storageAdapter';
import {
  type ApprovalLogEntry,
  DEFAULT_SETTINGS,
  type DebugLogEntry,
  type ExtensionSettings,
  type PopupStateResponse,
  type RuntimeMessage,
  type UiLocale,
  type UiLocalePreference,
} from '../domain/types';

export type LocaleMessagesMap = Readonly<Record<string, { readonly message: string }>>;

export interface PopupDeps {
  readonly doc: Document;
  readonly getMessage: (key: string) => string;
  readonly sendMessage: (msg: RuntimeMessage) => Promise<unknown>;
  readonly saveSettings: (partial: Partial<ExtensionSettings>) => Promise<void>;
  readonly loadLocaleMessages?: (locale: UiLocale) => Promise<LocaleMessagesMap | null>;
  readonly getUiLanguage?: () => string;
}

export interface PopupHandle {
  refresh: () => Promise<void>;
}

const VALID_LOCALE_PREFS: ReadonlySet<string> = new Set([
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

function hydrateI18n(doc: Document, translate: (key: string) => string): void {
  const textNodes = doc.querySelectorAll<HTMLElement>('[data-i18n]');
  for (const el of textNodes) {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = translate(key);
    }
  }

  const placeholderNodes = doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    '[data-i18n-placeholder]',
  );
  for (const el of placeholderNodes) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) {
      el.placeholder = translate(key);
    }
  }
}

function parseBlocklist(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function formatTimestamp(ts: number): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) {
    return '--:--:--';
  }
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function renderLogs(
  doc: Document,
  listEl: HTMLElement | null,
  logs: readonly ApprovalLogEntry[],
  noLogsText: string,
): void {
  if (!listEl) {
    return;
  }
  listEl.replaceChildren();

  if (logs.length === 0) {
    const emptyItem = doc.createElement('li');
    emptyItem.className = 'log-item log-item-empty';
    emptyItem.textContent = noLogsText;
    listEl.appendChild(emptyItem);
    return;
  }

  const sorted = [...logs].sort((a, b) => b.ts - a.ts);
  for (const entry of sorted) {
    const li = doc.createElement('li');
    li.className = 'log-item';

    const left = doc.createElement('span');
    left.textContent = `${formatTimestamp(entry.ts)} ${entry.convId} (${entry.actionType})`;

    const right = doc.createElement('span');
    right.className = entry.ok ? 'log-ok' : 'log-fail';
    right.textContent = entry.ok ? 'OK' : 'ERR';

    li.appendChild(left);
    li.appendChild(right);
    listEl.appendChild(li);
  }
}

function renderDebugLogs(
  doc: Document,
  listEl: HTMLElement | null,
  logs: readonly DebugLogEntry[],
  noDebugLogsText: string,
): void {
  if (!listEl) {
    return;
  }
  listEl.replaceChildren();

  if (logs.length === 0) {
    const emptyItem = doc.createElement('li');
    emptyItem.className = 'log-item log-item-empty';
    emptyItem.textContent = noDebugLogsText;
    listEl.appendChild(emptyItem);
    return;
  }

  const sorted = [...logs].sort((a, b) => b.ts - a.ts);
  for (const entry of sorted) {
    const li = doc.createElement('li');
    li.className = 'log-item debug-log-item';
    li.textContent = `${formatTimestamp(entry.ts)} [${entry.source}] ${entry.event}: ${entry.detail}`;
    listEl.appendChild(li);
  }
}

function normalizeState(raw: unknown): PopupStateResponse {
  if (!raw || typeof raw !== 'object') {
    return {
      settings: DEFAULT_SETTINGS,
      logs: [],
      debugLogs: [],
      mutedCount: 0,
      activeAutoTabs: 0,
    };
  }
  const candidate = raw as Partial<PopupStateResponse>;
  return {
    settings: candidate.settings
      ? { ...DEFAULT_SETTINGS, ...candidate.settings }
      : DEFAULT_SETTINGS,
    logs: Array.isArray(candidate.logs) ? candidate.logs : [],
    debugLogs: Array.isArray(candidate.debugLogs) ? candidate.debugLogs : [],
    mutedCount: typeof candidate.mutedCount === 'number' ? candidate.mutedCount : 0,
    activeAutoTabs: typeof candidate.activeAutoTabs === 'number' ? candidate.activeAutoTabs : 0,
  };
}

function toLocalePreference(value: string): UiLocalePreference {
  if (VALID_LOCALE_PREFS.has(value)) {
    return value as UiLocalePreference;
  }
  return 'auto';
}

export async function initPopup(deps: PopupDeps): Promise<PopupHandle> {
  const { doc, getMessage, sendMessage, saveSettings, loadLocaleMessages, getUiLanguage } = deps;
  let overrideMessages: LocaleMessagesMap | null = null;
  let loadedLocale: UiLocalePreference = 'auto';
  let blocklistDirty = false;

  const translate = (key: string): string => {
    const overridden = overrideMessages?.[key]?.message;
    if (typeof overridden === 'string' && overridden.length > 0) {
      return overridden;
    }
    return getMessage(key);
  };

  const applyLocale = async (pref: UiLocalePreference): Promise<void> => {
    loadedLocale = pref;
    if (pref === 'auto' || !loadLocaleMessages) {
      overrideMessages = null;
    } else {
      overrideMessages = await loadLocaleMessages(pref);
    }
    const browserLang = getUiLanguage?.().trim();
    doc.documentElement.lang =
      pref === 'auto'
        ? browserLang && browserLang.length > 0
          ? browserLang
          : 'en'
        : pref.replace('_', '-');
    hydrateI18n(doc, translate);
  };

  hydrateI18n(doc, translate);

  const localeSelectEl = doc.getElementById('locale-select') as HTMLSelectElement | null;
  const enabledEl = doc.getElementById('toggle-enabled') as HTMLInputElement | null;
  const patrolEl = doc.getElementById('toggle-patrol') as HTMLInputElement | null;
  const fallbackEl = doc.getElementById('toggle-fallback') as HTMLInputElement | null;
  const notifyEl = doc.getElementById('toggle-notify') as HTMLInputElement | null;
  const flushEl = doc.getElementById('toggle-flush') as HTMLInputElement | null;
  const debugEl = doc.getElementById('toggle-debug') as HTMLInputElement | null;
  const blocklistEl = doc.getElementById('blocklist-input') as HTMLTextAreaElement | null;
  const saveBtn = doc.getElementById('save-blocklist') as HTMLButtonElement | null;
  const saveStatusEl = doc.getElementById('save-status');
  const mutedCountEl = doc.getElementById('muted-count');
  const activeTabsEl = doc.getElementById('active-tabs-count');
  const resetMutedBtn = doc.getElementById('reset-muted') as HTMLButtonElement | null;
  const logCountEl = doc.getElementById('log-count');
  const logListEl = doc.getElementById('log-list');
  const debugPanelEl = doc.getElementById('debug-panel');
  const debugLogListEl = doc.getElementById('debug-log-list');
  const refreshDebugBtn = doc.getElementById('refresh-debug') as HTMLButtonElement | null;
  const clearDebugBtn = doc.getElementById('clear-debug') as HTMLButtonElement | null;

  const refresh = async (): Promise<void> => {
    const rawState = await sendMessage({ type: 'GET_STATE' });
    const state = normalizeState(rawState);

    if (state.settings.uiLocale !== loadedLocale) {
      await applyLocale(state.settings.uiLocale);
    }
    if (localeSelectEl) {
      localeSelectEl.value = state.settings.uiLocale;
    }
    if (enabledEl) {
      enabledEl.checked = state.settings.enabled;
    }
    if (patrolEl) {
      patrolEl.checked = state.settings.patrolEnabled;
    }
    if (fallbackEl) {
      fallbackEl.checked = state.settings.allowFallback;
    }
    if (notifyEl) {
      notifyEl.checked = state.settings.notifyOnApprove;
    }
    if (flushEl) {
      flushEl.checked = state.settings.flushStuckInput;
    }
    if (debugEl) {
      debugEl.checked = state.settings.debugMode;
    }
    if (debugPanelEl) {
      debugPanelEl.hidden = !state.settings.debugMode;
    }
    if (blocklistEl && !blocklistDirty) {
      blocklistEl.value = state.settings.blocklist.join('\n');
    }
    if (mutedCountEl) {
      mutedCountEl.textContent = String(state.mutedCount);
    }
    if (activeTabsEl) {
      activeTabsEl.textContent = String(state.activeAutoTabs);
    }
    if (logCountEl) {
      logCountEl.textContent = String(state.logs.length);
    }
    renderLogs(doc, logListEl, state.logs, translate('noLogsText'));
    renderDebugLogs(doc, debugLogListEl, state.debugLogs, translate('noDebugLogsText'));
  };

  blocklistEl?.addEventListener('input', () => {
    blocklistDirty = true;
    if (saveStatusEl) {
      saveStatusEl.textContent = '';
    }
  });

  localeSelectEl?.addEventListener('change', () => {
    const nextLocale = toLocalePreference(localeSelectEl.value);
    void saveSettings({ uiLocale: nextLocale })
      .then(() => applyLocale(nextLocale))
      .then(() => refresh());
  });

  enabledEl?.addEventListener('change', () => {
    void saveSettings({ enabled: enabledEl.checked });
  });

  patrolEl?.addEventListener('change', () => {
    void saveSettings({ patrolEnabled: patrolEl.checked });
  });

  fallbackEl?.addEventListener('change', () => {
    void saveSettings({ allowFallback: fallbackEl.checked });
  });

  notifyEl?.addEventListener('change', () => {
    void saveSettings({ notifyOnApprove: notifyEl.checked });
  });

  flushEl?.addEventListener('change', () => {
    void saveSettings({ flushStuckInput: flushEl.checked });
  });

  debugEl?.addEventListener('change', () => {
    const nextDebug = debugEl.checked;
    if (debugPanelEl) {
      debugPanelEl.hidden = !nextDebug;
    }
    void saveSettings({ debugMode: nextDebug }).then(() => refresh());
  });

  saveBtn?.addEventListener('click', () => {
    const entries = parseBlocklist(blocklistEl?.value ?? '');
    void saveSettings({ blocklist: entries }).then(() => {
      blocklistDirty = false;
      if (saveStatusEl) {
        saveStatusEl.textContent = translate('savedNotice');
      }
    });
  });

  resetMutedBtn?.addEventListener('click', () => {
    void sendMessage({ type: 'RESET_MUTED_FLAGS' }).then(() => refresh());
  });

  refreshDebugBtn?.addEventListener('click', () => {
    void refresh();
  });

  clearDebugBtn?.addEventListener('click', () => {
    void sendMessage({ type: 'CLEAR_DEBUG_LOGS' }).then(() => refresh());
  });

  await refresh();
  return { refresh };
}

async function fetchExtensionLocaleMessages(locale: UiLocale): Promise<LocaleMessagesMap | null> {
  try {
    const url = chrome.runtime.getURL(`_locales/${locale}/messages.json`);
    const response = await fetch(url);
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as LocaleMessagesMap;
  } catch {
    return null;
  }
}

if (
  typeof document !== 'undefined' &&
  typeof chrome !== 'undefined' &&
  chrome.runtime &&
  chrome.storage &&
  chrome.i18n
) {
  const storage = createChromeStorageAdapter();
  const bootstrap = (): void => {
    void initPopup({
      doc: document,
      getMessage: (key) => chrome.i18n.getMessage(key) || key,
      sendMessage: (msg) => chrome.runtime.sendMessage(msg),
      saveSettings: async (partial) => {
        await storage.saveSettings(partial);
      },
      loadLocaleMessages: fetchExtensionLocaleMessages,
      getUiLanguage: () => chrome.i18n.getUILanguage(),
    });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
}
