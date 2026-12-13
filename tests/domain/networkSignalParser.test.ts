import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { createServiceWorkerController } from '../../src/background/serviceWorker';
import { createContentRuntime } from '../../src/content/index';
import { installNetworkProbe } from '../../src/content/networkProbe';
import {
  extractRpcIdsFromUrl,
  extractWaitingConvIdsFromPayload,
  isGeminiDataEndpoint,
} from '../../src/domain/networkSignalParser';
import { EMPTY_SESSION_STATE } from '../../src/domain/patrolPolicy';
import {
  DEFAULT_SETTINGS,
  type PatrolSessionState,
  type RuntimeMessage,
  type StoragePort,
  type TabPort,
} from '../../src/domain/types';

interface JsdomInstance {
  readonly window: Window & typeof globalThis;
}

interface JsdomModule {
  readonly JSDOM: new (html?: string, options?: { url?: string }) => JsdomInstance;
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

describe('networkSignalParser', () => {
  it('matches only same-origin Gemini RPC data endpoints', () => {
    expect(
      isGeminiDataEndpoint(
        'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=MaZiqc',
      ),
    ).toBe(true);
    expect(
      isGeminiDataEndpoint(
        '/u/1/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate',
      ),
    ).toBe(true);
    expect(isGeminiDataEndpoint('https://evil.example.com/_/BardChatUi/data/batchexecute')).toBe(
      false,
    );
    expect(isGeminiDataEndpoint('https://gemini.google.com/app/abc123')).toBe(false);
    expect(
      extractRpcIdsFromUrl(
        'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=MaZiqc,hNvQHb',
      ),
    ).toBe('MaZiqc,hNvQHb');
  });

  it('extracts only waiting conversation IDs and scopes to local window in multi-conv batches', () => {
    const single = `)]}'\n[["wrb.fr","MaZiqc","[\\"c_a1b2c3d4e5f6\\",\\"WAITING_FOR_USER\\"]"]]`;
    expect(extractWaitingConvIdsFromPayload(single)).toEqual(['a1b2c3d4e5f6']);

    const padding = 'x'.repeat(1000);
    const multi = `["c_idle11111111","COMPLETED"]${padding}["c_wait22222222","needs_approval"]`;
    expect(extractWaitingConvIdsFromPayload(multi)).toEqual(['wait22222222']);

    const benign = `["c_normal123456","COMPLETED","hello world"]`;
    expect(extractWaitingConvIdsFromPayload(benign)).toEqual([]);
  });

  it('captures fetch responses in MAIN probe and forwards NET_FLAGGED_CONVS to Service Worker', async () => {
    const dom = new JSDOM('<html lang="en"><body><chat-window></chat-window></body></html>', {
      url: 'https://gemini.google.com/u/1/app/current0000',
    });
    const win = dom.window;
    const doc = win.document;

    const posted: unknown[] = [];
    win.postMessage = ((msg: unknown, targetOrigin: string) => {
      posted.push(msg);
      win.dispatchEvent(
        new win.MessageEvent('message', {
          data: msg,
          origin: targetOrigin,
          source: win,
        }),
      );
    }) as typeof win.postMessage;

    const responseText = `)]}'\n["c_remote999999","confirmation_required"]`;
    win.fetch = vi.fn(async () => ({
      clone: () => ({
        text: async () => responseText,
      }),
    })) as unknown as typeof win.fetch;

    expect(installNetworkProbe(win)).toBe(true);
    expect(installNetworkProbe(win)).toBe(false);

    const sentToSw: RuntimeMessage[] = [];
    const runtime = createContentRuntime({
      doc,
      win,
      now: () => 20_000,
      tickIntervalMs: 60_000,
      getSettings: async () => DEFAULT_SETTINGS,
      sendMessage: async (msg) => {
        sentToSw.push(msg);
        if (msg.type === 'IS_AUTO_TAB') {
          return { isAutoTab: false, convId: null };
        }
        return undefined;
      },
    });

    await runtime.start();
    await win.fetch('/u/1/_/BardChatUi/data/batchexecute?rpcids=MaZiqc');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(posted).toEqual([
      {
        source: 'agt-net-probe',
        convIds: ['remote999999'],
        rpcids: 'MaZiqc',
      },
    ]);

    const netMsg = sentToSw.find((m) => m.type === 'NET_FLAGGED_CONVS');
    expect(netMsg).toEqual({
      type: 'NET_FLAGGED_CONVS',
      rpcids: 'MaZiqc',
      convs: [
        {
          convId: 'remote999999',
          url: 'https://gemini.google.com/u/1/app/remote999999',
          title: 'remote999999',
        },
      ],
    });
    runtime.stop();
  });

  it('opens background tab on NET_FLAGGED_CONVS without clearing sidebar latchedFlags', async () => {
    let sessionState: PatrolSessionState = {
      ...EMPTY_SESSION_STATE,
      latchedFlags: { sidebarConv: 1_000 },
    };
    const createBackgroundTab = vi.fn(async (url: string) => ({ id: 55, url, active: false }));
    const storage: StoragePort = {
      getSettings: async () => DEFAULT_SETTINGS,
      saveSettings: async () => DEFAULT_SETTINGS,
      getApprovalLogs: async () => [],
      appendApprovalLog: async (e) => [e],
      getDebugLogs: async () => [],
      appendDebugLog: async (e) => [e],
      clearDebugLogs: async () => undefined,
      getMutedFlags: async () => ({}),
      setMutedFlags: async () => undefined,
      clearMutedFlags: async () => undefined,
      getSessionState: async () => sessionState,
      setSessionState: async (next) => {
        sessionState = next;
      },
    };
    const tabs: TabPort = {
      queryGeminiTabs: async () => [],
      createBackgroundTab,
      closeTab: async () => undefined,
      getTab: async () => null,
    };

    const controller = createServiceWorkerController({ storage, tabs, now: () => 50_000 });
    const res = await controller.handleMessage({
      type: 'NET_FLAGGED_CONVS',
      rpcids: 'MaZiqc',
      convs: [
        {
          convId: 'remote999999',
          url: 'https://gemini.google.com/u/1/app/remote999999',
          title: 'remote999999',
        },
      ],
    });

    expect(res).toEqual({
      opened: true,
      tabId: 55,
      convId: 'remote999999',
      throttled: false,
      hasMore: false,
    });
    expect(createBackgroundTab).toHaveBeenCalledWith(
      'https://gemini.google.com/u/1/app/remote999999',
    );
    expect(sessionState.latchedFlags).toEqual({ sidebarConv: 1_000 });
  });
});
