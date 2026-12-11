import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  createGeneratingTracker,
  isChatDomReady,
  isGeneratingNow,
} from '../../src/adapters/heartbeat';

interface JsdomInstance {
  readonly window: Window & typeof globalThis;
}

interface JsdomModule {
  readonly JSDOM: new (html?: string, options?: { url?: string }) => JsdomInstance;
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

function createDom(html: string, hidden = true): JsdomInstance {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: 'https://gemini.google.com/app/test',
  });
  Object.defineProperty(dom.window.document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
  return dom;
}

describe('isChatDomReady', () => {
  it('returns true when chat-window or model-response exists', () => {
    expect(isChatDomReady(createDom('<chat-window></chat-window>').window.document)).toBe(true);
    expect(isChatDomReady(createDom('<model-response></model-response>').window.document)).toBe(
      true,
    );
    expect(isChatDomReady(createDom('<div>empty</div>').window.document)).toBe(false);
  });
});

describe('isGeneratingNow', () => {
  it('detects visible generating signals inside chat-window', () => {
    const signals = [
      '<remy-subagents-status-row><thinking-dots-animation></thinking-dots-animation></remy-subagents-status-row>',
      '<model-response aria-busy="true"></model-response>',
      '<div class="response-streaming"></div>',
      '<span class="stop-icon"></span>',
      '<button data-test-id="stop-button"></button>',
      '<spark-task-progress><div aria-busy="true"></div></spark-task-progress>',
      '<remy-goal-status-badge><gem-icon class="in-progress"></gem-icon></remy-goal-status-badge>',
      '<remy-goal-status-badge><gem-icon class="spinning"></gem-icon></remy-goal-status-badge>',
    ];

    for (const signalHtml of signals) {
      const dom = createDom(`<chat-window>${signalHtml}</chat-window>`, true);
      expect(isGeneratingNow(dom.window.document, dom.window)).toBe(true);
    }
  });

  it('excludes sidebar ancestors, menu buttons, and hidden signals', () => {
    const sidebarDom = createDom(
      `
      <bard-sidenav>
        <div data-test-id="conversation">
          <remy-goal-status-badge><gem-icon class="spinning"></gem-icon></remy-goal-status-badge>
        </div>
      </bard-sidenav>
      <chat-window>
        <button aria-haspopup="menu"><span class="stop-icon"></span></button>
        <div class="response-streaming" style="display: none"></div>
      </chat-window>
      `,
      true,
    );
    expect(isGeneratingNow(sidebarDom.window.document, sidebarDom.window)).toBe(false);
  });
});

describe('createGeneratingTracker', () => {
  it('holds generating true for 1200ms hysteresis window and clears on reset', () => {
    let clock = 1000;
    const tracker = createGeneratingTracker(1200, () => clock);

    const busyDom = createDom('<chat-window><div class="response-streaming"></div></chat-window>');
    const idleDom = createDom('<chat-window></chat-window>');

    expect(tracker.sample(idleDom.window.document, idleDom.window)).toBe(false);
    expect(tracker.sample(busyDom.window.document, busyDom.window)).toBe(true);

    clock += 1199;
    expect(tracker.sample(idleDom.window.document, idleDom.window)).toBe(true);

    clock += 1;
    expect(tracker.sample(idleDom.window.document, idleDom.window)).toBe(false);

    expect(tracker.sample(busyDom.window.document, busyDom.window)).toBe(true);
    tracker.reset();
    expect(tracker.sample(idleDom.window.document, idleDom.window)).toBe(false);
  });
});
