import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { createContentRuntime } from '../../src/content/index';
import { DEFAULT_SETTINGS, type RuntimeMessage } from '../../src/domain/types';

interface JsdomInstance {
  window: Window & typeof globalThis;
}

interface JsdomModule {
  JSDOM: new (html: string, options?: { url?: string }) => JsdomInstance;
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

function createDom(html: string, url = 'https://gemini.google.com/app/conv123') {
  const dom = new JSDOM(html, { url });
  return { dom, doc: dom.window.document, win: dom.window };
}

describe('createContentRuntime', () => {
  it('sends FLAGGED_CONVS only when the flagged conversation set changes on normal tabs', async () => {
    const { doc, win } = createDom(`
      <html lang="en">
        <body>
          <bard-sidenav>
            <div data-test-id="conversation">
              <a href="/app/c_abc1">Build report</a>
              <remy-goal-status-badge><gem-icon class="needs-attention"></gem-icon></remy-goal-status-badge>
            </div>
          </bard-sidenav>
        </body>
      </html>
    `);
    let currentTime = 2_000;
    const sent: RuntimeMessage[] = [];
    const runtime = createContentRuntime({
      doc,
      win,
      now: () => currentTime,
      sidebarThrottleMs: 1_500,
      tickIntervalMs: 60_000,
      getSettings: async () => DEFAULT_SETTINGS,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.type === 'IS_AUTO_TAB') {
          return { isAutoTab: false, convId: null };
        }
        return undefined;
      },
    });

    await runtime.start();
    const flaggedMessagesAfterStart = sent.filter((m) => m.type === 'FLAGGED_CONVS');
    expect(flaggedMessagesAfterStart).toHaveLength(1);

    currentTime += 2_000;
    await runtime.runCycle();
    expect(sent.filter((m) => m.type === 'FLAGGED_CONVS')).toHaveLength(1);

    const badge = doc.querySelector('remy-goal-status-badge gem-icon');
    badge?.classList.add('completed');
    currentTime += 2_000;
    await runtime.runCycle();
    expect(sent.filter((m) => m.type === 'FLAGGED_CONVS')).toHaveLength(2);

    runtime.stop();
  });

  it('auto-clicks matching confirmation card in hidden auto-tab and sends heartbeat without patrol', async () => {
    const { doc, win } = createDom(`
      <html lang="en">
        <body>
          <chat-window>
            <remy-confirmation-card>
              <div data-test-id="header">Run tool</div>
              <button id="deny">Cancel</button>
              <button id="allow">Always allow</button>
            </remy-confirmation-card>
          </chat-window>
        </body>
      </html>
    `);
    Object.defineProperty(doc, 'hidden', { value: true, configurable: true });
    const allowBtn = doc.getElementById('allow') as HTMLButtonElement;
    const clickSpy = vi.fn();
    allowBtn.addEventListener('click', clickSpy);

    const sent: RuntimeMessage[] = [];
    const runtime = createContentRuntime({
      doc,
      win,
      now: () => 10_000,
      tickIntervalMs: 60_000,
      getSettings: async () => DEFAULT_SETTINGS,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.type === 'IS_AUTO_TAB') {
          return { isAutoTab: true, convId: 'conv123' };
        }
        return undefined;
      },
    });

    await runtime.start();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(sent.some((m) => m.type === 'LOG_APPROVAL')).toBe(true);
    expect(sent.some((m) => m.type === 'HEARTBEAT_STATUS')).toBe(true);
    expect(sent.some((m) => m.type === 'FLAGGED_CONVS')).toBe(false);

    runtime.stop();
  });

  it('resets transient state on SPA route change via location.href check', async () => {
    const { doc, win } = createDom(
      '<html lang="en"><body><chat-window></chat-window></body></html>',
    );
    const sent: RuntimeMessage[] = [];
    const runtime = createContentRuntime({
      doc,
      win,
      now: () => 5_000,
      tickIntervalMs: 60_000,
      getSettings: async () => DEFAULT_SETTINGS,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.type === 'IS_AUTO_TAB') {
          return { isAutoTab: true, convId: 'conv123' };
        }
        return undefined;
      },
    });

    await runtime.start();
    win.history.pushState({}, '', '/app/conv999');
    await runtime.runCycle();

    const heartbeats = sent.filter(
      (m): m is Extract<RuntimeMessage, { type: 'HEARTBEAT_STATUS' }> =>
        m.type === 'HEARTBEAT_STATUS',
    );
    expect(heartbeats.at(-1)?.convId).toBe('conv999');
    runtime.stop();
  });
});
