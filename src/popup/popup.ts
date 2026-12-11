import { createChromeStorageAdapter } from '../adapters/storageAdapter';
import {
  type ApprovalLogEntry,
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type PopupStateResponse,
  type RuntimeMessage,
} from '../domain/types';

export interface PopupDeps {
  readonly doc: Document;
  readonly getMessage: (key: string) => string;
  readonly sendMessage: (msg: RuntimeMessage) => Promise<unknown>;
  readonly saveSettings: (partial: Partial<ExtensionSettings>) => Promise<void>;
}

export interface PopupHandle {
  refresh: () => Promise<void>;
}

function hydrateI18n(doc: Document, getMessage: (key: string) => string): void {
  const textNodes = doc.querySelectorAll<HTMLElement>('[data-i18n]');
  for (const el of textNodes) {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = getMessage(key);
    }
  }

  const placeholderNodes = doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    '[data-i18n-placeholder]',
  );
  for (const el of placeholderNodes) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) {
      el.placeholder = getMessage(key);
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

function normalizeState(raw: unknown): PopupStateResponse {
  if (!raw || typeof raw !== 'object') {
    return {
      settings: DEFAULT_SETTINGS,
      logs: [],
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
    mutedCount: typeof candidate.mutedCount === 'number' ? candidate.mutedCount : 0,
    activeAutoTabs: typeof candidate.activeAutoTabs === 'number' ? candidate.activeAutoTabs : 0,
  };
}

export async function initPopup(deps: PopupDeps): Promise<PopupHandle> {
  const { doc, getMessage, sendMessage, saveSettings } = deps;
  hydrateI18n(doc, getMessage);

  const enabledEl = doc.getElementById('toggle-enabled') as HTMLInputElement | null;
  const patrolEl = doc.getElementById('toggle-patrol') as HTMLInputElement | null;
  const fallbackEl = doc.getElementById('toggle-fallback') as HTMLInputElement | null;
  const flushEl = doc.getElementById('toggle-flush') as HTMLInputElement | null;
  const blocklistEl = doc.getElementById('blocklist-input') as HTMLTextAreaElement | null;
  const saveBtn = doc.getElementById('save-blocklist') as HTMLButtonElement | null;
  const saveStatusEl = doc.getElementById('save-status');
  const mutedCountEl = doc.getElementById('muted-count');
  const activeTabsEl = doc.getElementById('active-tabs-count');
  const resetMutedBtn = doc.getElementById('reset-muted') as HTMLButtonElement | null;
  const logListEl = doc.getElementById('log-list');

  const refresh = async (): Promise<void> => {
    const rawState = await sendMessage({ type: 'GET_STATE' });
    const state = normalizeState(rawState);

    if (enabledEl) {
      enabledEl.checked = state.settings.enabled;
    }
    if (patrolEl) {
      patrolEl.checked = state.settings.patrolEnabled;
    }
    if (fallbackEl) {
      fallbackEl.checked = state.settings.allowFallback;
    }
    if (flushEl) {
      flushEl.checked = state.settings.flushStuckInput;
    }
    if (blocklistEl) {
      blocklistEl.value = state.settings.blocklist.join('\n');
    }
    if (mutedCountEl) {
      mutedCountEl.textContent = String(state.mutedCount);
    }
    if (activeTabsEl) {
      activeTabsEl.textContent = String(state.activeAutoTabs);
    }
    renderLogs(doc, logListEl, state.logs, getMessage('noLogsText'));
  };

  enabledEl?.addEventListener('change', () => {
    void saveSettings({ enabled: enabledEl.checked });
  });

  patrolEl?.addEventListener('change', () => {
    void saveSettings({ patrolEnabled: patrolEl.checked });
  });

  fallbackEl?.addEventListener('change', () => {
    void saveSettings({ allowFallback: fallbackEl.checked });
  });

  flushEl?.addEventListener('change', () => {
    void saveSettings({ flushStuckInput: flushEl.checked });
  });

  saveBtn?.addEventListener('click', () => {
    const entries = parseBlocklist(blocklistEl?.value ?? '');
    void saveSettings({ blocklist: entries }).then(() => {
      if (saveStatusEl) {
        saveStatusEl.textContent = getMessage('savedNotice');
      }
    });
  });

  resetMutedBtn?.addEventListener('click', () => {
    void sendMessage({ type: 'RESET_MUTED_FLAGS' }).then(() => refresh());
  });

  await refresh();
  return { refresh };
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
    });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
}
