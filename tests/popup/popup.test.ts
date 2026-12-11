import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  ExtensionSettings,
  PopupStateResponse,
  RuntimeMessage,
  UiLocale,
} from '../../src/domain/types';
import { initPopup } from '../../src/popup/popup';

interface JsdomModule {
  JSDOM: new (
    html: string,
  ) => {
    window: {
      document: Document;
      Event: typeof Event;
    };
  };
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

const POPUP_HTML_PATH = resolve(process.cwd(), 'src', 'popup', 'popup.html');
const LOCALES_DIR = resolve(process.cwd(), 'public', '_locales');

const REQUIRED_LOCALES = ['en', 'ja', 'zh_CN', 'zh_TW', 'ko', 'es', 'fr', 'de'] as const;
const REQUIRED_KEYS = [
  'extName',
  'extDescription',
  'popupTitle',
  'toggleEnabled',
  'togglePatrol',
  'toggleFallback',
  'toggleFlushStuckInput',
  'toggleNotify',
  'notifyApprovedTitle',
  'notifyApprovedBody',
  'toggleDebugMode',
  'localeLabel',
  'localeAuto',
  'blocklistLabel',
  'blocklistPlaceholder',
  'saveBlocklistBtn',
  'savedNotice',
  'mutedFlagsLabel',
  'resetMutedBtn',
  'activeTabsLabel',
  'recentLogsTitle',
  'noLogsText',
  'debugLogsTitle',
  'clearDebugBtn',
  'refreshDebugBtn',
  'noDebugLogsText',
  'disclaimerText',
] as const;

function createPopupDom(): { doc: Document; EventCtor: typeof Event } {
  const html = readFileSync(POPUP_HTML_PATH, 'utf8');
  const dom = new JSDOM(html);
  return { doc: dom.window.document, EventCtor: dom.window.Event };
}

function createSampleState(overrides?: Partial<PopupStateResponse>): PopupStateResponse {
  return {
    settings: {
      enabled: true,
      patrolEnabled: false,
      allowFallback: true,
      flushStuckInput: false,
      notifyOnApprove: true,
      debugMode: false,
      uiLocale: 'auto',
      blocklist: ['delete', 'rm -rf'],
    },
    logs: [
      { ts: 1700000001000, convId: 'conv-old', actionType: 'always_allow', ok: true },
      { ts: 1700000005000, convId: 'conv-new', actionType: 'fallback_allow', ok: false },
    ],
    debugLogs: [],
    mutedCount: 3,
    activeAutoTabs: 2,
    ...overrides,
  };
}

describe('popup UI', () => {
  it('hydrates i18n text, placeholders, controls, counts, and newest-first logs', async () => {
    const { doc } = createPopupDom();
    const state = createSampleState();
    const sendMessage = vi.fn(async (_msg: RuntimeMessage): Promise<unknown> => state);
    const saveSettings = vi.fn(async (_partial: Partial<ExtensionSettings>): Promise<void> => {});
    const getMessage = (key: string): string => `msg:${key}`;

    await initPopup({ doc, getMessage, sendMessage, saveSettings });

    expect(sendMessage).toHaveBeenCalledWith({ type: 'GET_STATE' });

    const enabledEl = doc.getElementById('toggle-enabled') as HTMLInputElement;
    const patrolEl = doc.getElementById('toggle-patrol') as HTMLInputElement;
    const fallbackEl = doc.getElementById('toggle-fallback') as HTMLInputElement;
    const flushEl = doc.getElementById('toggle-flush') as HTMLInputElement;
    const debugEl = doc.getElementById('toggle-debug') as HTMLInputElement;
    const debugPanelEl = doc.getElementById('debug-panel') as HTMLElement;
    const blocklistEl = doc.getElementById('blocklist-input') as HTMLTextAreaElement;
    const mutedCountEl = doc.getElementById('muted-count') as HTMLElement;
    const activeTabsEl = doc.getElementById('active-tabs-count') as HTMLElement;
    const disclaimerEl = doc.getElementById('disclaimer') as HTMLElement;
    const logListEl = doc.getElementById('log-list') as HTMLUListElement;

    expect(enabledEl.checked).toBe(true);
    expect(patrolEl.checked).toBe(false);
    expect(fallbackEl.checked).toBe(true);
    expect(flushEl.checked).toBe(false);
    expect(debugEl.checked).toBe(false);
    expect(debugPanelEl.hidden).toBe(true);
    expect(blocklistEl.value).toBe('delete\nrm -rf');
    expect(blocklistEl.placeholder).toBe('msg:blocklistPlaceholder');
    expect(mutedCountEl.textContent).toBe('3');
    expect(activeTabsEl.textContent).toBe('2');
    expect(disclaimerEl.textContent).toBe('msg:disclaimerText');

    const items = Array.from(logListEl.querySelectorAll('li'));
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('conv-new');
    expect(items[0]?.textContent).toContain('fallback_allow');
    expect(items[1]?.textContent).toContain('conv-old');
    expect(items[1]?.textContent).toContain('always_allow');
  });

  it('switches UI language immediately when locale selector changes', async () => {
    const { doc, EventCtor } = createPopupDom();
    let currentState = createSampleState();
    const sendMessage = vi.fn(async (): Promise<unknown> => currentState);
    const saveSettings = vi.fn(async (partial: Partial<ExtensionSettings>): Promise<void> => {
      currentState = {
        ...currentState,
        settings: { ...currentState.settings, ...partial },
      };
    });
    const loadLocaleMessages = vi.fn(async (locale: UiLocale) => {
      const raw = readFileSync(resolve(LOCALES_DIR, locale, 'messages.json'), 'utf8');
      return JSON.parse(raw) as Record<string, { message: string }>;
    });

    await initPopup({
      doc,
      getMessage: (key) => `en:${key}`,
      sendMessage,
      saveSettings,
      loadLocaleMessages,
    });

    const localeSelect = doc.getElementById('locale-select') as HTMLSelectElement;
    localeSelect.value = 'ja';
    localeSelect.dispatchEvent(new EventCtor('change'));

    await vi.waitFor(() => {
      expect(saveSettings).toHaveBeenCalledWith({ uiLocale: 'ja' });
      expect(loadLocaleMessages).toHaveBeenCalledWith('ja');
    });

    const debugTitle = doc.querySelector('[data-i18n="debugLogsTitle"]') as HTMLElement;
    expect(debugTitle.textContent).toBe('デバッグログ');
    expect(doc.documentElement.lang).toBe('ja');
  });

  it('reveals debug log panel when debugMode is enabled and clears debug logs', async () => {
    const { doc, EventCtor } = createPopupDom();
    let currentState = createSampleState({
      settings: {
        ...createSampleState().settings,
        debugMode: false,
      },
      debugLogs: [
        { ts: 1700000002000, source: 'content', event: 'CARD_MATCH', detail: 'conv=c1' },
        { ts: 1700000006000, source: 'sw', event: 'TAB_OPENED', detail: 'conv=c1 tabId=9' },
      ],
    });
    const sendMessage = vi.fn(async (msg: RuntimeMessage): Promise<unknown> => {
      if (msg.type === 'CLEAR_DEBUG_LOGS') {
        currentState = { ...currentState, debugLogs: [] };
        return { ok: true };
      }
      return currentState;
    });
    const saveSettings = vi.fn(async (partial: Partial<ExtensionSettings>): Promise<void> => {
      currentState = {
        ...currentState,
        settings: { ...currentState.settings, ...partial },
      };
    });

    await initPopup({
      doc,
      getMessage: (key) => key,
      sendMessage,
      saveSettings,
    });

    const debugEl = doc.getElementById('toggle-debug') as HTMLInputElement;
    const debugPanelEl = doc.getElementById('debug-panel') as HTMLElement;
    const debugListEl = doc.getElementById('debug-log-list') as HTMLUListElement;
    const clearDebugBtn = doc.getElementById('clear-debug') as HTMLButtonElement;

    expect(debugPanelEl.hidden).toBe(true);

    debugEl.checked = true;
    debugEl.dispatchEvent(new EventCtor('change'));

    await vi.waitFor(() => {
      expect(saveSettings).toHaveBeenCalledWith({ debugMode: true });
      expect(debugPanelEl.hidden).toBe(false);
    });

    const items = Array.from(debugListEl.querySelectorAll('li'));
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('[sw] TAB_OPENED: conv=c1 tabId=9');
    expect(items[1]?.textContent).toContain('[content] CARD_MATCH: conv=c1');

    clearDebugBtn.click();
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({ type: 'CLEAR_DEBUG_LOGS' });
      expect(debugListEl.textContent).toContain('noDebugLogsText');
    });
  });

  it('renders empty state and escapes untrusted log fields via textContent', async () => {
    const { doc } = createPopupDom();
    let currentState = createSampleState({ logs: [] });
    const sendMessage = vi.fn(async (): Promise<unknown> => currentState);
    const saveSettings = vi.fn(async (): Promise<void> => {});
    const getMessage = (key: string): string => `msg:${key}`;

    const handle = await initPopup({ doc, getMessage, sendMessage, saveSettings });

    const logListEl = doc.getElementById('log-list') as HTMLUListElement;
    expect(logListEl.querySelectorAll('li')).toHaveLength(1);
    expect(logListEl.textContent).toContain('msg:noLogsText');

    currentState = createSampleState({
      logs: [
        {
          ts: 1700000009000,
          convId: '<img src=x onerror=alert(1)>',
          actionType: 'flush_input',
          ok: true,
        },
      ],
    });
    await handle.refresh();

    expect(logListEl.querySelector('img')).toBeNull();
    expect(logListEl.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('saves settings when any of the 4 toggles changes', async () => {
    const { doc, EventCtor } = createPopupDom();
    const state = createSampleState();
    const sendMessage = vi.fn(async (): Promise<unknown> => state);
    const saveSettings = vi.fn(async (): Promise<void> => {});

    await initPopup({
      doc,
      getMessage: (key) => key,
      sendMessage,
      saveSettings,
    });

    const enabledEl = doc.getElementById('toggle-enabled') as HTMLInputElement;
    const patrolEl = doc.getElementById('toggle-patrol') as HTMLInputElement;
    const fallbackEl = doc.getElementById('toggle-fallback') as HTMLInputElement;
    const flushEl = doc.getElementById('toggle-flush') as HTMLInputElement;

    enabledEl.checked = false;
    enabledEl.dispatchEvent(new EventCtor('change'));
    patrolEl.checked = true;
    patrolEl.dispatchEvent(new EventCtor('change'));
    fallbackEl.checked = false;
    fallbackEl.dispatchEvent(new EventCtor('change'));
    flushEl.checked = true;
    flushEl.dispatchEvent(new EventCtor('change'));

    await Promise.resolve();

    expect(saveSettings).toHaveBeenNthCalledWith(1, { enabled: false });
    expect(saveSettings).toHaveBeenNthCalledWith(2, { patrolEnabled: true });
    expect(saveSettings).toHaveBeenNthCalledWith(3, { allowFallback: false });
    expect(saveSettings).toHaveBeenNthCalledWith(4, { flushStuckInput: true });
  });

  it('splits, trims, filters blocklist lines on save and updates save status', async () => {
    const { doc } = createPopupDom();
    const state = createSampleState();
    const sendMessage = vi.fn(async (): Promise<unknown> => state);
    const saveSettings = vi.fn(async (): Promise<void> => {});

    await initPopup({
      doc,
      getMessage: (key) => `tr:${key}`,
      sendMessage,
      saveSettings,
    });

    const blocklistEl = doc.getElementById('blocklist-input') as HTMLTextAreaElement;
    const saveBtn = doc.getElementById('save-blocklist') as HTMLButtonElement;
    const statusEl = doc.getElementById('save-status') as HTMLElement;

    blocklistEl.value = '  drop table \r\n\n  sudo rm  \n   \nformat';
    saveBtn.click();

    await vi.waitFor(() => {
      expect(saveSettings).toHaveBeenCalledWith({
        blocklist: ['drop table', 'sudo rm', 'format'],
      });
    });
    expect(statusEl.textContent).toBe('tr:savedNotice');
  });

  it('sends RESET_MUTED_FLAGS and refreshes popup counts on reset click', async () => {
    const { doc } = createPopupDom();
    let mutedCount = 4;
    const sendMessage = vi.fn(async (msg: RuntimeMessage): Promise<unknown> => {
      if (msg.type === 'RESET_MUTED_FLAGS') {
        mutedCount = 0;
        return { ok: true };
      }
      return createSampleState({ mutedCount });
    });
    const saveSettings = vi.fn(async (): Promise<void> => {});

    await initPopup({
      doc,
      getMessage: (key) => key,
      sendMessage,
      saveSettings,
    });

    const mutedCountEl = doc.getElementById('muted-count') as HTMLElement;
    const resetBtn = doc.getElementById('reset-muted') as HTMLButtonElement;
    expect(mutedCountEl.textContent).toBe('4');

    resetBtn.click();

    await vi.waitFor(() => {
      expect(mutedCountEl.textContent).toBe('0');
    });
    expect(sendMessage).toHaveBeenCalledWith({ type: 'RESET_MUTED_FLAGS' });
  });
  it('renders collapsible approval logs folded by default with count pill and saves notifyOnApprove', async () => {
    const { doc, EventCtor } = createPopupDom();
    const state = createSampleState();
    const sendMessage = vi.fn(async (): Promise<unknown> => state);
    const saveSettings = vi.fn(async (): Promise<void> => {});

    await initPopup({
      doc,
      getMessage: (key) => key,
      sendMessage,
      saveSettings,
    });

    const detailsEl = doc.getElementById('logs-details') as HTMLDetailsElement;
    const logCountEl = doc.getElementById('log-count') as HTMLElement;
    const notifyEl = doc.getElementById('toggle-notify') as HTMLInputElement;

    expect(detailsEl.open).toBe(false);
    expect(logCountEl.textContent).toBe('2');
    expect(notifyEl.checked).toBe(true);

    notifyEl.checked = false;
    notifyEl.dispatchEvent(new EventCtor('change'));
    await Promise.resolve();

    expect(saveSettings).toHaveBeenCalledWith({ notifyOnApprove: false });
  });
});

describe('locale message bundles', () => {
  it('provides all 8 locales with identical non-empty keys and distinct zh_CN vs zh_TW', () => {
    const maps = new Map<string, Record<string, { message: string }>>();
    for (const locale of REQUIRED_LOCALES) {
      const raw = readFileSync(resolve(LOCALES_DIR, locale, 'messages.json'), 'utf8');
      const parsed = JSON.parse(raw) as Record<string, { message: string }>;
      maps.set(locale, parsed);
    }

    const enKeys = Object.keys(maps.get('en') ?? {}).sort();
    for (const key of REQUIRED_KEYS) {
      expect(enKeys).toContain(key);
    }

    for (const locale of REQUIRED_LOCALES) {
      const bundle = maps.get(locale);
      expect(bundle).toBeDefined();
      expect(Object.keys(bundle ?? {}).sort()).toEqual(enKeys);
      for (const key of enKeys) {
        expect(bundle?.[key]?.message.trim().length).toBeGreaterThan(0);
      }
    }

    const zhCn = maps.get('zh_CN');
    const zhTw = maps.get('zh_TW');
    expect(zhCn?.extDescription?.message).not.toBe(zhTw?.extDescription?.message);
    expect(zhCn?.disclaimerText?.message).not.toBe(zhTw?.disclaimerText?.message);
  });
});
