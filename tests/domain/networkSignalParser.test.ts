import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { scanConfirmationCards } from '../../src/adapters/domScanner';
import { createServiceWorkerController } from '../../src/background/serviceWorker';
import { createContentRuntime } from '../../src/content/index';
import { installNetworkProbe } from '../../src/content/networkProbe';
import {
  type MaZiqcSnapshotEntry,
  analyzeNetworkPayload,
  detectMaZiqcDeltas,
  extractMaZiqcConversations,
  extractRpcIdsFromUrl,
  extractWaitingConvIdsFromPayload,
  isGeminiDataEndpoint,
  parseBatchexecuteFrames,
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

function buildWrbLine(rpcId: string, innerValue: unknown): string {
  const innerJson = JSON.stringify(innerValue);
  return JSON.stringify([['wrb.fr', rpcId, innerJson, null, null, null, 'generic']]);
}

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

  it('decodes length-prefixed batchexecute wrb.fr frames and MaZiqc conversation tuples', () => {
    const maziqcInner = [
      null,
      null,
      [
        [
          'c_07547f38df34e0a9',
          'Self Introduction',
          null,
          null,
          null,
          [1753895203, 530196000],
          null,
          null,
          null,
          1,
        ],
        [
          'c_0b2e2a7957f1b935',
          'Greeting and Introduction',
          null,
          null,
          null,
          [1759125163, 706113500],
          null,
          null,
          null,
          1,
        ],
      ],
    ];
    const wrbLine = buildWrbLine('MaZiqc', maziqcInner);
    const raw = `)]}'\n\n${wrbLine.length}\n${wrbLine}\n25\n[["e",4,null,null,123]]`;

    const frames = parseBatchexecuteFrames(raw);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.rpcId).toBe('MaZiqc');

    const convs = extractMaZiqcConversations(frames[0]?.payload);
    expect(convs).toEqual([
      {
        convId: '07547f38df34e0a9',
        title: 'Self Introduction',
        updatedSec: 1753895203,
        tailSig: '[null,null,null,1]',
      },
      {
        convId: '0b2e2a7957f1b935',
        title: 'Greeting and Introduction',
        updatedSec: 1759125163,
        tailSig: '[null,null,null,1]',
      },
    ]);

    const analysis = analyzeNetworkPayload(raw);
    expect(analysis.frameCount).toBe(1);
    expect(analysis.rpcIds).toEqual(['MaZiqc']);
    expect(analysis.conversations).toHaveLength(2);
    expect(analysis.waitingConvIds).toEqual([]);
  });

  it('detects MaZiqc deltas when updatedSec advances, tailSig flips, or a recent new conv appears', () => {
    const emptyBaseline = new Map<string, MaZiqcSnapshotEntry>();
    const initial = [
      { convId: 'conv11111111', title: 'Chat A', updatedSec: 1_760_000_000, tailSig: '[1]' },
      { convId: 'conv22222222', title: 'Chat B', updatedSec: 1_760_000_000, tailSig: '[1]' },
    ];
    expect(detectMaZiqcDeltas(emptyBaseline, initial, 1_760_000_100)).toEqual([]);

    const baseline = new Map<string, MaZiqcSnapshotEntry>([
      ['conv11111111', { updatedSec: 1_760_000_000, tailSig: '[1]' }],
      ['conv22222222', { updatedSec: 1_760_000_000, tailSig: '[1]' }],
    ]);

    const next = [
      { convId: 'conv11111111', title: 'Chat A', updatedSec: 1_760_000_000, tailSig: '[2]' },
      { convId: 'conv22222222', title: 'Chat B', updatedSec: 1_760_000_050, tailSig: '[1]' },
      { convId: 'conv33333333', title: 'Brand New', updatedSec: 1_760_000_090, tailSig: '[1]' },
      { convId: 'conv44444444', title: 'Old Page', updatedSec: 1_750_000_000, tailSig: '[1]' },
    ];
    const deltas = detectMaZiqcDeltas(baseline, next, 1_760_000_100);
    expect(deltas.map((d) => d.convId)).toEqual(['conv11111111', 'conv22222222', 'conv33333333']);
  });

  it('extracts waiting conversation IDs from structured wrb.fr frames and raw fallback', () => {
    const structuredLine = buildWrbLine('MaZiqc', [
      null,
      null,
      [
        ['c_idle11111111', 'Done Task', null, 'COMPLETED'],
        ['c_wait22222222', 'Needs Approval', null, 'WAITING_FOR_USER'],
      ],
    ]);
    const structured = `)]}'\n${structuredLine.length}\n${structuredLine}`;
    const analysis = analyzeNetworkPayload(structured);
    expect(analysis.waitingConvIds).toEqual(['wait22222222']);
    expect(analysis.conversations.find((c) => c.convId === 'wait22222222')?.title).toBe(
      'Needs Approval',
    );

    const padding = 'x'.repeat(1000);
    const multi = `["c_idle11111111","COMPLETED"]${padding}["c_wait22222222","needs_approval"]`;
    expect(extractWaitingConvIdsFromPayload(multi)).toEqual(['wait22222222']);

    const benign = `["c_normal123456","COMPLETED","hello world"]`;
    expect(extractWaitingConvIdsFromPayload(benign)).toEqual([]);
  });

  it('reads chunked ReadableStream rt=c fetch responses incrementally and emits telemetry', async () => {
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

    const frameLine = buildWrbLine('MaZiqc', [
      null,
      null,
      [['c_remote999999', 'Build Pipeline', null, 'confirmation_required']],
    ]);
    const encoder = new TextEncoder();
    const releaseRef: { fn: (() => void) | null } = { fn: null };
    let readStep = 0;

    const mockReader = {
      read: async () => {
        if (readStep === 0) {
          readStep = 1;
          return {
            done: false,
            value: encoder.encode(`)]}'\n${frameLine.length}\n${frameLine}\n`),
          };
        }
        if (readStep === 1) {
          readStep = 2;
          await new Promise<void>((resolve) => {
            releaseRef.fn = resolve;
          });
          return {
            done: false,
            value: encoder.encode('25\n[["e",4,null,null,99]]\n'),
          };
        }
        return { done: true, value: undefined };
      },
    };

    win.fetch = vi.fn(async () => ({
      clone: () => ({
        body: {
          getReader: () => mockReader,
        },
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
      getSettings: async () => ({ ...DEFAULT_SETTINGS, debugMode: true }),
      sendMessage: async (msg) => {
        sentToSw.push(msg);
        if (msg.type === 'IS_AUTO_TAB') {
          return { isAutoTab: false, convId: null };
        }
        return undefined;
      },
    });

    await runtime.start();
    await win.fetch('/u/1/_/BardChatUi/data/batchexecute?rpcids=MaZiqc&rt=c');
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(posted).toContainEqual({
      source: 'agt-net-probe',
      convIds: ['remote999999'],
      titles: { remote999999: 'Build Pipeline' },
      rpcids: 'MaZiqc',
    });

    const netMsg = sentToSw.find((m) => m.type === 'NET_FLAGGED_CONVS');
    expect(netMsg).toEqual({
      type: 'NET_FLAGGED_CONVS',
      rpcids: 'MaZiqc',
      convs: [
        {
          convId: 'remote999999',
          url: 'https://gemini.google.com/u/1/app/remote999999',
          title: 'Build Pipeline',
        },
      ],
    });

    expect(releaseRef.fn).not.toBeNull();
    releaseRef.fn?.();
    await new Promise((resolve) => setTimeout(resolve, 25));

    const rpcDebug = sentToSw.find((m) => m.type === 'LOG_DEBUG' && m.entry.event === 'NET_RPC');
    expect(rpcDebug).toBeDefined();
    runtime.stop();
  });

  it('polls same-origin MaZiqc with WIZ_global_data and flags background conv on jspb status delta', async () => {
    const dom = new JSDOM('<html lang="da"><body><chat-window></chat-window></body></html>', {
      url: 'https://gemini.google.com/u/2/app/active000000',
    });
    const win = dom.window as Window &
      typeof globalThis & {
        WIZ_global_data?: Record<string, string>;
      };
    const doc = win.document;
    win.WIZ_global_data = {
      SNlM0e: 'xsrf-token-123',
      cfb2h: 'boq_assistant-bard-web-server_20261201.01_p0',
      FdrFJe: '9876543210',
    };

    win.postMessage = ((msg: unknown, targetOrigin: string) => {
      win.dispatchEvent(
        new win.MessageEvent('message', {
          data: msg,
          origin: targetOrigin,
          source: win,
        }),
      );
    }) as typeof win.postMessage;

    let pollCount = 0;
    const fetchMock = vi.fn(async () => {
      pollCount += 1;
      const statusInt = pollCount === 1 ? 1 : 2;
      const line = buildWrbLine('MaZiqc', [
        null,
        null,
        [
          [
            'c_bgchat999999',
            'Background Task',
            null,
            null,
            null,
            [1760000000, 0],
            null,
            null,
            null,
            statusInt,
          ],
        ],
      ]);
      const payload = `)]}'\n${line.length}\n${line}`;
      return {
        ok: true,
        clone: () => ({
          text: async () => payload,
        }),
      };
    });
    win.fetch = fetchMock as unknown as typeof win.fetch;

    let clockMs = 20_000;
    installNetworkProbe(win, () => clockMs);

    const sentToSw: RuntimeMessage[] = [];
    const runtime = createContentRuntime({
      doc,
      win,
      now: () => clockMs,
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
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentToSw.some((m) => m.type === 'NET_FLAGGED_CONVS')).toBe(false);

    clockMs += 16_000;
    await runtime.runCycle();
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const netMsg = sentToSw.find((m) => m.type === 'NET_FLAGGED_CONVS');
    expect(netMsg).toEqual({
      type: 'NET_FLAGGED_CONVS',
      rpcids: 'MaZiqc:delta',
      convs: [
        {
          convId: 'bgchat999999',
          url: 'https://gemini.google.com/u/2/app/bgchat999999',
          title: 'Background Task',
        },
      ],
    });
    runtime.stop();
  });

  it('ignores historical disabled remy-confirmation-card-v2 cards nested inside message-content', () => {
    const dom = new JSDOM(
      `<!doctype html><html lang="en"><body>
        <model-response>
          <message-content>
            <remy-confirmation-card-v2>
              <div data-test-id="header">Old Approved Tool</div>
              <button disabled>Allow</button>
              <button disabled>Deny</button>
            </remy-confirmation-card-v2>
            <remy-confirmation-card-v2>
              <div data-test-id="header">Active Tool</div>
              <button>Allow</button>
              <button>Deny</button>
            </remy-confirmation-card-v2>
          </message-content>
        </model-response>
      </body></html>`,
      { url: 'https://gemini.google.com/app/test1234' },
    );
    const win = dom.window;
    const doc = win.document;
    for (const btn of Array.from(doc.querySelectorAll('button'))) {
      btn.getBoundingClientRect = () =>
        ({ width: 80, height: 32, top: 0, left: 0, right: 80, bottom: 32 }) as DOMRect;
    }

    const cards = scanConfirmationCards(doc, win);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.containerText).toBe('Active Tool');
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
          title: 'Build Pipeline',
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
