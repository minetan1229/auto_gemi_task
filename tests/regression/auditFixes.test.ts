import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIdempotentClicker } from '../../src/adapters/domClicker';
import { createScopedObserver, scanSidebarFlaggedConvs } from '../../src/adapters/domScanner';
import { sanitizeSettings } from '../../src/adapters/storageAdapter';
import { createServiceWorkerController } from '../../src/background/serviceWorker';
import { createContentRuntime } from '../../src/content/index';
import { matchApprovalButton } from '../../src/domain/approvalMatcher';
import { ALL_LOCALE_RULE_SETS } from '../../src/domain/locales/index';
import {
  DOM_READY_NO_ACTION_MS,
  EMPTY_SESSION_STATE,
  IDLE_CLOSE_AFTER_ACTIVITY_MS,
  IDLE_CLOSE_NO_ACTIVITY_MS,
  createAutoTabState,
  evaluateHeartbeatTransition,
  extractConversationIdFromUrl,
  reconcileFlaggedConversations,
} from '../../src/domain/patrolPolicy';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type RuntimeMessage,
  type StoragePort,
  type TabPort,
} from '../../src/domain/types';
import { initPopup } from '../../src/popup/popup';

interface JsdomInstance {
  readonly window: Window & typeof globalThis;
}

interface JsdomModule {
  readonly JSDOM: new (html?: string, options?: { url?: string }) => JsdomInstance;
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

function createDom(html: string, url = 'https://gemini.google.com/app/conv123') {
  const dom = new JSDOM(html, { url });
  return { dom, doc: dom.window.document, win: dom.window };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('audit regression fixes', () => {
  it('decouples DOM button matching locale from popup uiLocale setting', async () => {
    const { doc, win } = createDom(`
      <html lang="ja">
        <body>
          <chat-window>
            <remy-confirmation-card>
              <div data-test-id="header">ツールを実行しますか？</div>
              <button id="deny">許可しない</button>
              <button id="allow">常に許可</button>
            </remy-confirmation-card>
          </chat-window>
        </body>
      </html>
    `);
    Object.defineProperty(doc, 'hidden', { value: true, configurable: true });
    const allowBtn = doc.getElementById('allow') as HTMLButtonElement;
    const clickSpy = vi.fn();
    allowBtn.addEventListener('click', clickSpy);

    const runtime = createContentRuntime({
      doc,
      win,
      now: () => 10_000,
      tickIntervalMs: 60_000,
      getSettings: async () => ({ ...DEFAULT_SETTINGS, uiLocale: 'en' }),
      sendMessage: async (msg) =>
        msg.type === 'IS_AUTO_TAB' ? { isAutoTab: true, convId: 'conv123' } : undefined,
    });

    await runtime.start();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    runtime.stop();
  });

  it('observes chat attributes even when sidebar is absent and re-attaches on SPA remount', async () => {
    vi.useFakeTimers();
    const { doc } = createDom('<chat-window><button id="b" disabled>Allow</button></chat-window>');
    Object.defineProperty(doc, 'hidden', { value: false, configurable: true });
    const onMutation = vi.fn();
    const observer = createScopedObserver(doc, onMutation, 50);

    const btn = doc.getElementById('b') as HTMLButtonElement;
    btn.removeAttribute('disabled');
    await Promise.resolve();
    vi.advanceTimersByTime(50);
    expect(onMutation).toHaveBeenCalledTimes(1);

    onMutation.mockClear();
    doc.querySelector('chat-window')?.remove();
    const nextChat = doc.createElement('chat-window');
    const nextBtn = doc.createElement('button');
    nextBtn.setAttribute('disabled', '');
    nextChat.appendChild(nextBtn);
    doc.body.appendChild(nextChat);
    observer.refresh();

    onMutation.mockClear();
    nextBtn.removeAttribute('disabled');
    await Promise.resolve();
    vi.advanceTimersByTime(50);
    expect(onMutation).toHaveBeenCalledTimes(1);

    observer.disconnect();
  });

  it('allows benign Allow buttons regardless of containerText words unless user blocklisted, while still blocking destructive button labels', () => {
    const allowed = matchApprovalButton(
      'Delete temporary cache in /workspace?',
      [
        { id: 'deny', rawText: 'Cancel', disabled: false, visible: true },
        { id: 'allow', rawText: 'Allow', disabled: false, visible: true },
      ],
      ALL_LOCALE_RULE_SETS,
      { allowFallback: true, blocklist: [], preferredLocale: 'en' },
    );
    expect(allowed.matched).toBe(true);

    const blockedByUser = matchApprovalButton(
      'ワークスペースを初期化しますか？',
      [
        { id: 'deny', rawText: 'キャンセル', disabled: false, visible: true },
        { id: 'allow', rawText: '許可', disabled: false, visible: true },
      ],
      ALL_LOCALE_RULE_SETS,
      { allowFallback: true, blocklist: ['初期化'], preferredLocale: 'ja' },
    );
    expect(blockedByUser).toEqual({ matched: false, reason: 'blocklisted' });

    const destructiveButton = matchApprovalButton(
      'Confirm action',
      [
        { id: 'deny', rawText: 'Cancel', disabled: false, visible: true },
        { id: 'del', rawText: 'Delete', disabled: false, visible: true },
      ],
      ALL_LOCALE_RULE_SETS,
      { allowFallback: true, blocklist: [], preferredLocale: 'en' },
    );
    expect(destructiveButton).toEqual({ matched: false, reason: 'no_allow_button' });
  });

  it('rejects Japanese 許可せず / 許可なし as deny instead of fallback_allow', () => {
    const decision = matchApprovalButton(
      'ツールを実行しますか？',
      [{ id: 'b1', rawText: '許可せず続行', disabled: false, visible: true }],
      ALL_LOCALE_RULE_SETS,
      { allowFallback: true, blocklist: [], preferredLocale: 'ja' },
    );
    expect(decision).toEqual({ matched: false, reason: 'no_allow_button' });
  });

  it('retries FLAGGED_CONVS when service worker reports throttled or hasMore', async () => {
    const { doc, win } = createDom(`
      <html lang="en">
        <body>
          <bard-sidenav>
            <div data-test-id="conversation">
              <a href="/app/c_one">Task One</a>
              <remy-goal-status-badge><gem-icon class="waiting">pending</gem-icon></remy-goal-status-badge>
            </div>
            <div data-test-id="conversation">
              <a href="/app/c_two">Task Two</a>
              <remy-goal-status-badge><gem-icon class="waiting">pending</gem-icon></remy-goal-status-badge>
            </div>
          </bard-sidenav>
        </body>
      </html>
    `);
    let clock = 10_000;
    let flaggedCount = 0;
    const runtime = createContentRuntime({
      doc,
      win,
      now: () => clock,
      sidebarThrottleMs: 1_500,
      tickIntervalMs: 60_000,
      getSettings: async () => DEFAULT_SETTINGS,
      sendMessage: async (msg) => {
        if (msg.type === 'IS_AUTO_TAB') {
          return { isAutoTab: false, convId: null };
        }
        if (msg.type === 'FLAGGED_CONVS') {
          flaggedCount += 1;
          return flaggedCount === 1
            ? { opened: true, tabId: 100, convId: 'one', throttled: false, hasMore: true }
            : { opened: true, tabId: 101, convId: 'two', throttled: false, hasMore: false };
        }
        return undefined;
      },
    });

    await runtime.start();
    expect(flaggedCount).toBe(1);

    clock += 2_000;
    await runtime.runCycle();
    expect(flaggedCount).toBe(2);

    clock += 2_000;
    await runtime.runCycle();
    expect(flaggedCount).toBe(2);
    runtime.stop();
  });

  it('aborts debounced click if button becomes disabled, detached, or canClick turns false', () => {
    vi.useFakeTimers();
    const { doc } = createDom('<button id="allow">Allow</button>');
    const btn = doc.getElementById('allow') as HTMLButtonElement;
    const clickSpy = vi.fn();
    const onClicked = vi.fn();
    btn.addEventListener('click', clickSpy);

    let allowed = true;
    const clicker = createIdempotentClicker({
      now: () => 1_000,
      canClick: () => allowed,
    });

    expect(clicker.scheduleClick(btn, false, onClicked)).toBe(true);
    btn.disabled = true;
    vi.advanceTimersByTime(180);
    expect(clickSpy).not.toHaveBeenCalled();
    expect(onClicked).not.toHaveBeenCalled();

    btn.disabled = false;
    expect(clicker.scheduleClick(btn, false, onClicked)).toBe(true);
    allowed = false;
    vi.advanceTimersByTime(180);
    expect(clickSpy).not.toHaveBeenCalled();
    expect(onClicked).not.toHaveBeenCalled();

    allowed = true;
    expect(clicker.scheduleClick(btn, false, onClicked)).toBe(true);
    btn.remove();
    vi.advanceTimersByTime(180);
    expect(clickSpy).not.toHaveBeenCalled();
    expect(onClicked).not.toHaveBeenCalled();
  });

  it('does not leak auto-tab on skipped card and does not false-mute after generating activity', () => {
    const t0 = 100_000;
    let tab = createAutoTabState(1, 'blocked-conv', t0);

    const step1 = evaluateHeartbeatTransition(
      tab,
      { domReady: true, generating: false, hasCard: true, cardSkipped: true, acted: false },
      t0 + 1_000,
    );
    expect(step1.shouldMute).toBe(false);
    expect(step1.shouldClose).toBe(false);
    expect(step1.nextTab.closeAt).toBe(t0 + IDLE_CLOSE_NO_ACTIVITY_MS);

    const step2 = evaluateHeartbeatTransition(
      step1.nextTab,
      { domReady: true, generating: false, hasCard: true, cardSkipped: true, acted: false },
      t0 + IDLE_CLOSE_NO_ACTIVITY_MS,
    );
    expect(step2.shouldMute).toBe(false);
    expect(step2.shouldClose).toBe(true);

    tab = createAutoTabState(2, 'gen-then-done', t0);
    const genStep = evaluateHeartbeatTransition(
      tab,
      { domReady: true, generating: true, hasCard: false, acted: false },
      t0 + 1_000,
    );
    expect(genStep.shouldMute).toBe(false);
    expect(genStep.nextTab.lastActivityAt).toBe(t0 + 1_000);

    const idleAfterGen = evaluateHeartbeatTransition(
      genStep.nextTab,
      { domReady: true, generating: false, hasCard: false, acted: false },
      t0 + 1_000 + DOM_READY_NO_ACTION_MS,
    );
    expect(idleAfterGen.shouldMute).toBe(false);
    expect(idleAfterGen.shouldClose).toBe(false);

    const closeAfterIdle = evaluateHeartbeatTransition(
      idleAfterGen.nextTab,
      { domReady: true, generating: false, hasCard: false, acted: false },
      t0 + 1_000 + IDLE_CLOSE_AFTER_ACTIVITY_MS,
    );
    expect(closeAfterIdle.shouldMute).toBe(false);
    expect(closeAfterIdle.shouldClose).toBe(true);
  });

  it('detects waiting icon inside multi-icon badge while still excluding top-level spinning/completed badges', () => {
    const { doc } = createDom(`
      <div data-test-id="conversation">
        <a href="/app/mixed1"><span class="conversation-title">Mixed icons</span></a>
        <remy-goal-status-badge>
          <gem-icon class="in-progress">progress_activity</gem-icon>
          <gem-icon class="badge-dot">circle</gem-icon>
        </remy-goal-status-badge>
      </div>
      <div data-test-id="conversation">
        <a href="/app/spin2"><span class="conversation-title">Top-level spinning</span></a>
        <remy-goal-status-badge class="in-progress">
          <gem-icon class="badge-dot">circle</gem-icon>
        </remy-goal-status-badge>
      </div>
    `);
    const result = scanSidebarFlaggedConvs(doc, 'https://gemini.google.com');
    expect(result.sidebarReady).toBe(true);
    expect(result.convs.map((c) => c.convId)).toEqual(['mixed1']);
  });

  it('ignores reserved non-conversation app routes in extractConversationIdFromUrl', () => {
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/settings')).toBeNull();
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/extensions')).toBeNull();
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/new')).toBeNull();
    expect(extractConversationIdFromUrl('https://gemini.google.com/app/abc123')).toBe('abc123');
  });

  it('passes uiLocale to notifyApproval callback in serviceWorker', async () => {
    const notifyApproval = vi.fn(async () => undefined);
    const settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      uiLocale: 'ja',
      notifyOnApprove: true,
    };
    const storage: StoragePort = {
      getSettings: async () => settings,
      saveSettings: async () => settings,
      getApprovalLogs: async () => [],
      appendApprovalLog: async (e) => [e],
      getDebugLogs: async () => [],
      appendDebugLog: async (e) => [e],
      clearDebugLogs: async () => undefined,
      getMutedFlags: async () => ({}),
      setMutedFlags: async () => undefined,
      clearMutedFlags: async () => undefined,
      getSessionState: async () => EMPTY_SESSION_STATE,
      setSessionState: async () => undefined,
    };
    const tabs: TabPort = {
      queryGeminiTabs: async () => [],
      createBackgroundTab: async (url) => ({ id: 1, url, active: false }),
      closeTab: async () => undefined,
      getTab: async () => null,
    };
    const controller = createServiceWorkerController({ storage, tabs, notifyApproval });
    await controller.handleMessage({
      type: 'LOG_APPROVAL',
      entry: { ts: 1, convId: 'c1', actionType: 'always_allow', ok: true },
    });
    expect(notifyApproval).toHaveBeenCalledWith(
      { ts: 1, convId: 'c1', actionType: 'always_allow', ok: true },
      'ja',
    );
  });

  it('preserves unsaved blocklist input during popup refresh and sets auto lang from getUiLanguage', async () => {
    const { doc, win } = createDom(`
      <html lang="en">
        <body>
          <select id="locale-select"><option value="auto">Auto</option><option value="ja">JA</option></select>
          <textarea id="blocklist-input"></textarea>
          <button id="save-blocklist" type="button">Save</button>
          <span id="save-status"></span>
        </body>
      </html>
    `);
    const handle = await initPopup({
      doc,
      getMessage: (k) => k,
      sendMessage: async () => ({
        settings: { ...DEFAULT_SETTINGS, blocklist: ['saved-term'], uiLocale: 'auto' },
        logs: [],
        debugLogs: [],
        mutedCount: 0,
        activeAutoTabs: 0,
      }),
      saveSettings: async () => undefined,
      getUiLanguage: () => 'ja-JP',
    });

    const textarea = doc.getElementById('blocklist-input') as HTMLTextAreaElement;
    expect(textarea.value).toBe('saved-term');

    textarea.value = 'saved-term\nunsaved-draft';
    textarea.dispatchEvent(new win.Event('input'));

    await handle.refresh();
    expect(textarea.value).toBe('saved-term\nunsaved-draft');

    const select = doc.getElementById('locale-select') as HTMLSelectElement;
    select.value = 'auto';
    select.dispatchEvent(new win.Event('change'));
    await Promise.resolve();
    await Promise.resolve();
    expect(doc.documentElement.lang).toBe('ja-JP');
  });

  it('defensively sanitizes corrupted settings via sanitizeSettings', () => {
    const sanitized = sanitizeSettings({
      enabled: 'yes' as unknown as boolean,
      uiLocale: 123 as unknown as ExtensionSettings['uiLocale'],
      blocklist: ['ok', 42 as unknown as string],
    });
    expect(sanitized.enabled).toBe(DEFAULT_SETTINGS.enabled);
    expect(sanitized.uiLocale).toBe('auto');
    expect(sanitized.blocklist).toEqual(['ok']);
  });

  it('reports throttled and hasMore flags from reconcileFlaggedConversations', () => {
    const result1 = reconcileFlaggedConversations({
      state: EMPTY_SESSION_STATE,
      mutedFlags: {},
      convs: [
        { convId: 'c1', url: 'https://gemini.google.com/app/c1', title: 'T1' },
        { convId: 'c2', url: 'https://gemini.google.com/app/c2', title: 'T2' },
      ],
      openConvIds: new Set(),
      sidebarReady: true,
      now: 10_000,
    });
    expect(result1.toOpen?.convId).toBe('c1');
    expect(result1.hasMore).toBe(true);
    expect(result1.throttled).toBe(false);

    const result2 = reconcileFlaggedConversations({
      state: result1.nextState,
      mutedFlags: {},
      convs: [
        { convId: 'c1', url: 'https://gemini.google.com/app/c1', title: 'T1' },
        { convId: 'c2', url: 'https://gemini.google.com/app/c2', title: 'T2' },
      ],
      openConvIds: new Set(),
      sidebarReady: true,
      now: 11_000,
    });
    expect(result2.toOpen).toBeNull();
    expect(result2.throttled).toBe(true);
    expect(result2.hasMore).toBe(true);
  });

  it('flushes observer mutations via microtask without setTimeout delay when document is hidden', async () => {
    vi.useFakeTimers();
    const { doc } = createDom('<chat-window><button id="b" disabled>Allow</button></chat-window>');
    Object.defineProperty(doc, 'hidden', { value: true, configurable: true });
    const onMutation = vi.fn();
    const observer = createScopedObserver(doc, onMutation, 120);

    const btn = doc.getElementById('b') as HTMLButtonElement;
    btn.removeAttribute('disabled');
    await Promise.resolve();
    await Promise.resolve();
    expect(onMutation).toHaveBeenCalledTimes(1);
    observer.disconnect();
  });

  it('protects open Gemini tabs from discarding and pings them during serviceWorker sweepTabs', async () => {
    const setAutoDiscardable = vi.fn(async () => undefined);
    const sendPingToTab = vi.fn(async () => undefined);
    const storage: StoragePort = {
      getSettings: async () => ({ ...DEFAULT_SETTINGS, enabled: true }),
      saveSettings: async () => DEFAULT_SETTINGS,
      getApprovalLogs: async () => [],
      appendApprovalLog: async (e) => [e],
      getDebugLogs: async () => [],
      appendDebugLog: async (e) => [e],
      clearDebugLogs: async () => undefined,
      getMutedFlags: async () => ({}),
      setMutedFlags: async () => undefined,
      clearMutedFlags: async () => undefined,
      getSessionState: async () => EMPTY_SESSION_STATE,
      setSessionState: async () => undefined,
    };
    const tabs: TabPort = {
      queryGeminiTabs: async () => [
        { id: 10, url: 'https://gemini.google.com/app/main', active: false },
        { id: 11, url: 'https://gemini.google.com/app/other', active: false },
      ],
      createBackgroundTab: async (url) => ({ id: 12, url, active: false }),
      closeTab: async () => undefined,
      getTab: async () => null,
      setAutoDiscardable,
      sendPingToTab,
    };
    const controller = createServiceWorkerController({ storage, tabs });
    await controller.sweepTabs();
    expect(setAutoDiscardable).toHaveBeenCalledWith(10, false);
    expect(setAutoDiscardable).toHaveBeenCalledWith(11, false);
    expect(sendPingToTab).toHaveBeenCalledWith(10);
    expect(sendPingToTab).toHaveBeenCalledWith(11);
  });

  it('matches Danish Tillad / Tillad altid with Tillad ikke / Afvis / Annuller and blocks Slet', () => {
    expect(
      matchApprovalButton(
        'Vil du tillade dette værktøj?',
        [
          { id: 'deny', rawText: 'Tillad ikke', disabled: false, visible: true },
          { id: 'allow', rawText: 'Tillad', disabled: false, visible: true },
        ],
        ALL_LOCALE_RULE_SETS,
        { allowFallback: true, blocklist: [], preferredLocale: 'da' },
      ),
    ).toEqual({
      matched: true,
      candidateId: 'allow',
      actionType: 'fallback_allow',
      matchedLocale: 'da',
      normalizedText: 'Tillad',
    });

    expect(
      matchApprovalButton(
        'Vil du tillade dette værktøj?',
        [
          { id: 'deny', rawText: 'Afvis', disabled: false, visible: true },
          { id: 'always', rawText: 'Tillad altid', disabled: false, visible: true },
        ],
        ALL_LOCALE_RULE_SETS,
        { allowFallback: false, blocklist: [], preferredLocale: 'da' },
      ),
    ).toEqual({
      matched: true,
      candidateId: 'always',
      actionType: 'always_allow',
      matchedLocale: 'da',
      normalizedText: 'Tillad altid',
    });

    expect(
      matchApprovalButton(
        'Slet alle filer i mappen?',
        [
          { id: 'deny', rawText: 'Annuller', disabled: false, visible: true },
          { id: 'slet', rawText: 'Slet', disabled: false, visible: true },
        ],
        ALL_LOCALE_RULE_SETS,
        { allowFallback: true, blocklist: [], preferredLocale: 'da' },
      ),
    ).toEqual({ matched: false, reason: 'no_allow_button' });

    expect(
      matchApprovalButton(
        'Slet alle filer i mappen?',
        [
          { id: 'deny', rawText: 'Annuller', disabled: false, visible: true },
          { id: 'allow', rawText: 'Tillad', disabled: false, visible: true },
        ],
        ALL_LOCALE_RULE_SETS,
        { allowFallback: true, blocklist: ['slet'], preferredLocale: 'da' },
      ),
    ).toEqual({ matched: false, reason: 'blocklisted' });
  });

  it('clicks Danish Tillad even when html lang attribute is mismatched (e.g. lang="ja")', async () => {
    const { doc, win } = createDom(`
      <html lang="ja">
        <body>
          <chat-window>
            <remy-confirmation-card>
              <div data-test-id="header">Kør værktøj?</div>
              <button id="deny">Annuller</button>
              <button id="allow">Tillad</button>
            </remy-confirmation-card>
          </chat-window>
        </body>
      </html>
    `);
    Object.defineProperty(doc, 'hidden', { value: true, configurable: true });
    const allowBtn = doc.getElementById('allow') as HTMLButtonElement;
    const clickSpy = vi.fn();
    allowBtn.addEventListener('click', clickSpy);

    const runtime = createContentRuntime({
      doc,
      win,
      now: () => 10_000,
      tickIntervalMs: 60_000,
      getSettings: async () => DEFAULT_SETTINGS,
      sendMessage: async (msg) =>
        msg.type === 'IS_AUTO_TAB' ? { isAutoTab: true, convId: 'conv123' } : undefined,
    });

    await runtime.start();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    runtime.stop();
  });

  it('detects sidebar flagged conversations using jslog IDs without anchor href and preserves /u/N prefix', () => {
    const { doc } = createDom(
      `
      <bard-sidenav>
        <div class="row">
          <div data-test-id="conversation" jslog='186014;track:generic_click;BardVeMetadataKey:[["c_9f8e7d6c5b4a"]]'>
            <span class="conversation-title">Background build</span>
          </div>
          <remy-goal-status-badge><svg class="attention-icon"></svg></remy-goal-status-badge>
        </div>
      </bard-sidenav>
      `,
      'https://gemini.google.com/u/2/app/current123',
    );
    const result = scanSidebarFlaggedConvs(doc, 'https://gemini.google.com');
    expect(result.sidebarReady).toBe(true);
    expect(result.convs).toEqual([
      {
        convId: '9f8e7d6c5b4a',
        url: 'https://gemini.google.com/u/2/app/9f8e7d6c5b4a',
        title: 'Background build',
      },
    ]);
  });
});
