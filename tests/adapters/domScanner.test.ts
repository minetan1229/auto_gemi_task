import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXCLUDED_QUESTION_SELECTOR,
  PRIMARY_CARD_SELECTOR,
  createScopedObserver,
  extractCardText,
  extractConversationInfo,
  isButtonDisabled,
  isElementVisible,
  normalizeButtonText,
  scanConfirmationCards,
  scanSidebarFlaggedConvs,
} from '../../src/adapters/domScanner';

interface JsdomInstance {
  readonly window: Window & typeof globalThis;
}

interface JsdomModule {
  readonly JSDOM: new (html?: string, options?: { url?: string }) => JsdomInstance;
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

const GEMINI_ORIGIN = 'https://gemini.google.com';

function createDom(html: string, hidden = false): JsdomInstance {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: `${GEMINI_ORIGIN}/app/test`,
  });
  Object.defineProperty(dom.window.document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
  return dom;
}

function mockVisibleRect(el: Element, width = 100, height = 36): void {
  el.getBoundingClientRect = () =>
    ({
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('domScanner constants', () => {
  it('exports expected primary card and excluded question selectors', () => {
    expect(PRIMARY_CARD_SELECTOR).toBe(
      'remy-confirmation-card, remy-confirmation-card-v2, spark-waiting-for-user-banner',
    );
    expect(EXCLUDED_QUESTION_SELECTOR).toBe(
      'remy-question-card, spark-question-card, [data-test-id*="question-card"], .question-card, [role="radiogroup"]',
    );
  });
});

describe('normalizeButtonText', () => {
  it('excludes mat-icon, gem-icon, and aria-hidden elements before normalizing', () => {
    const dom = createDom(
      '<button><mat-icon>check</mat-icon><gem-icon>star</gem-icon><span aria-hidden="true">X</span>\u200BAlways\u00A0allow\u2019s</button>',
    );
    const btn = dom.window.document.querySelector('button');
    expect(btn).not.toBeNull();
    expect(normalizeButtonText(btn as Element)).toBe("Always allow's");
  });
});

describe('extractCardText', () => {
  it('collects header and body text when present', () => {
    const dom = createDom(
      '<remy-confirmation-card><div data-test-id="header">Tool Call</div><div data-test-id="body">Run command</div><button>Allow</button></remy-confirmation-card>',
    );
    const card = dom.window.document.querySelector('remy-confirmation-card') as Element;
    expect(extractCardText(card)).toBe('Tool Call Run command');
  });

  it('falls back to normalized container text when header and body are absent', () => {
    const dom = createDom(
      '<spark-waiting-for-user-banner>  Confirm   action\u200B </spark-waiting-for-user-banner>',
    );
    const card = dom.window.document.querySelector('spark-waiting-for-user-banner') as Element;
    expect(extractCardText(card)).toBe('Confirm action');
  });
});

describe('isButtonDisabled', () => {
  it('detects disabled, aria-disabled, inert ancestor, and gem-button-disabled ancestor', () => {
    const dom = createDom(`
      <button id="b1" disabled>Disabled</button>
      <button id="b2" aria-disabled="true">AriaDisabled</button>
      <div inert><button id="b3">Inert</button></div>
      <gem-button class="gem-button-disabled"><button id="b4">GemDisabled</button></gem-button>
      <button id="b5">Enabled</button>
    `);
    const doc = dom.window.document;
    expect(isButtonDisabled(doc.getElementById('b1') as Element)).toBe(true);
    expect(isButtonDisabled(doc.getElementById('b2') as Element)).toBe(true);
    expect(isButtonDisabled(doc.getElementById('b3') as Element)).toBe(true);
    expect(isButtonDisabled(doc.getElementById('b4') as Element)).toBe(true);
    expect(isButtonDisabled(doc.getElementById('b5') as Element)).toBe(false);
  });
});

describe('isElementVisible', () => {
  it('rejects hidden CSS styles and zero-size rects in foreground', () => {
    const dom = createDom(`
      <button id="none" style="display: none">A</button>
      <button id="vis" style="visibility: hidden">B</button>
      <button id="op" style="opacity: 0">C</button>
      <button id="pe" style="pointer-events: none">D</button>
      <button id="zero">E</button>
      <button id="ok">F</button>
    `);
    const doc = dom.window.document;
    const win = dom.window;
    for (const id of ['none', 'vis', 'op', 'pe', 'ok']) {
      mockVisibleRect(doc.getElementById(id) as Element);
    }
    mockVisibleRect(doc.getElementById('zero') as Element, 0, 0);

    expect(isElementVisible(doc.getElementById('none') as Element, win, false)).toBe(false);
    expect(isElementVisible(doc.getElementById('vis') as Element, win, false)).toBe(false);
    expect(isElementVisible(doc.getElementById('op') as Element, win, false)).toBe(false);
    expect(isElementVisible(doc.getElementById('pe') as Element, win, false)).toBe(false);
    expect(isElementVisible(doc.getElementById('zero') as Element, win, false)).toBe(false);
    expect(isElementVisible(doc.getElementById('ok') as Element, win, false)).toBe(true);
  });

  it('skips getBoundingClientRect zero-size check when document is hidden', () => {
    const dom = createDom('<button id="zero">Allow</button>', true);
    const btn = dom.window.document.getElementById('zero') as Element;
    mockVisibleRect(btn, 0, 0);
    expect(isElementVisible(btn, dom.window, true)).toBe(true);
  });
});

describe('scanConfirmationCards', () => {
  it('scans primary cards and excludes question cards via matches, closest, and querySelector', () => {
    const dom = createDom(
      `
      <remy-confirmation-card id="valid">
        <div data-test-id="header">Allow tool?</div>
        <button>Deny</button>
        <button><mat-icon>check</mat-icon>Always allow</button>
      </remy-confirmation-card>
      <remy-confirmation-card-v2 class="question-card" id="match-q">
        <button>Allow</button>
      </remy-confirmation-card-v2>
      <remy-question-card>
        <remy-confirmation-card id="closest-q">
          <button>Allow</button>
        </remy-confirmation-card>
      </remy-question-card>
      <spark-waiting-for-user-banner id="inner-q">
        <div role="radiogroup"><button>Option 1</button></div>
      </spark-waiting-for-user-banner>
      <spark-question-card>
        <spark-waiting-for-user-banner id="spark-q">
          <button>Allow</button>
        </spark-waiting-for-user-banner>
      </spark-question-card>
      `,
      true,
    );
    const results = scanConfirmationCards(dom.window.document, dom.window);
    expect(results).toHaveLength(1);
    const first = results[0];
    expect(first?.card.id).toBe('valid');
    expect(first?.containerText).toBe('Allow tool?');
    expect(first?.candidates.map((c) => c.rawText)).toEqual(['Deny', 'Always allow']);
    expect(first?.elementMap.size).toBe(2);
  });
});

describe('extractConversationInfo', () => {
  it('supports anchor items, nested anchors, /app and /spark, /u/N prefix, and c_ stripping', () => {
    const dom = createDom(`
      <a id="a1" href="/u/2/app/c_abc123" data-conversation-id="c_abc123">Build feature</a>
      <div id="d1" data-conversation-id="c_xyz789">
        <a href="/spark/xyz789"><span class="conversation-title">Spark job</span></a>
      </div>
      <div id="bad"><a href="https://evil.example.com/app/abc123">Phish</a></div>
    `);
    const doc = dom.window.document;

    expect(extractConversationInfo(doc.getElementById('a1') as Element, GEMINI_ORIGIN)).toEqual({
      convId: 'abc123',
      url: 'https://gemini.google.com/u/2/app/c_abc123',
      title: 'Build feature',
    });
    expect(extractConversationInfo(doc.getElementById('d1') as Element, GEMINI_ORIGIN)).toEqual({
      convId: 'xyz789',
      url: 'https://gemini.google.com/spark/xyz789',
      title: 'Spark job',
    });
    expect(extractConversationInfo(doc.getElementById('bad') as Element, GEMINI_ORIGIN)).toBeNull();
  });
});

describe('scanSidebarFlaggedConvs', () => {
  it('returns sidebarReady false when sidebar has no items or no rendered anchors', () => {
    const emptyDom = createDom('<bard-sidenav></bard-sidenav>');
    expect(scanSidebarFlaggedConvs(emptyDom.window.document, GEMINI_ORIGIN)).toEqual({
      sidebarReady: false,
      convs: [],
      itemCount: 0,
      renderedCount: 0,
      badgeCount: 0,
    });

    const unrenderedDom = createDom('<div data-test-id="conversation"><span>Loading</span></div>');
    expect(scanSidebarFlaggedConvs(unrenderedDom.window.document, GEMINI_ORIGIN)).toEqual({
      sidebarReady: false,
      convs: [],
      itemCount: 1,
      renderedCount: 0,
      badgeCount: 0,
    });
  });

  it('detects waiting flags while skipping empty, spinning, completed, menu, and empty-title items', () => {
    const dom = createDom(`
      <div data-test-id="conversation">
        <a href="/app/flag1"><span class="conversation-title">Deploy service</span></a>
        <remy-goal-status-badge><gem-icon class="waiting">notification_important</gem-icon></remy-goal-status-badge>
      </div>
      <div data-test-id="conversation">
        <a href="/app/emptybadge"><span class="conversation-title">No icon</span></a>
        <remy-goal-status-badge></remy-goal-status-badge>
      </div>
      <div data-test-id="conversation">
        <a href="/app/spin1"><span class="conversation-title">Running</span></a>
        <remy-goal-status-badge><gem-icon class="in-progress">progress_activity</gem-icon></remy-goal-status-badge>
      </div>
      <div data-test-id="conversation">
        <a href="/app/done1"><span class="conversation-title">Finished</span></a>
        <remy-goal-status-badge><mat-icon>check_circle</mat-icon></remy-goal-status-badge>
      </div>
      <div data-test-id="conversation">
        <a href="/app/menu1"><span class="conversation-title">Has menu</span></a>
        <remy-goal-status-badge><button aria-haspopup="menu"><mat-icon>more_vert</mat-icon></button></remy-goal-status-badge>
      </div>
      <div data-test-id="conversation">
        <a href="/app/emptytitle"><span class="conversation-title">New chat</span></a>
        <remy-goal-status-badge><gem-icon class="waiting">pending</gem-icon></remy-goal-status-badge>
      </div>
    `);
    const result = scanSidebarFlaggedConvs(dom.window.document, GEMINI_ORIGIN);
    expect(result.sidebarReady).toBe(true);
    expect(result.convs).toEqual([
      {
        convId: 'flag1',
        url: 'https://gemini.google.com/app/flag1',
        title: 'Deploy service',
      },
    ]);
  });
});

describe('createScopedObserver', () => {
  it('upgrades to scoped observers once containers mount, throttles, and ignores editor mutations', async () => {
    vi.useFakeTimers();
    const dom = createDom('<div id="root"></div>');
    const doc = dom.window.document;
    const onMutation = vi.fn();

    const observer = createScopedObserver(doc, onMutation, 120);

    const chat = doc.createElement('chat-window');
    const editor = doc.createElement('rich-textarea');
    const ql = doc.createElement('div');
    ql.className = 'ql-editor';
    editor.appendChild(ql);
    chat.appendChild(editor);

    const sidebar = doc.createElement('bard-sidenav');
    doc.body.appendChild(chat);
    doc.body.appendChild(sidebar);

    await Promise.resolve();
    vi.advanceTimersByTime(120);
    expect(onMutation).toHaveBeenCalledTimes(1);

    onMutation.mockClear();

    ql.appendChild(doc.createElement('p'));
    await Promise.resolve();
    vi.advanceTimersByTime(200);
    expect(onMutation).not.toHaveBeenCalled();

    const btn = doc.createElement('button');
    chat.appendChild(btn);
    btn.setAttribute('disabled', '');
    await Promise.resolve();
    vi.advanceTimersByTime(60);
    expect(onMutation).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(onMutation).toHaveBeenCalledTimes(1);

    observer.disconnect();
    chat.appendChild(doc.createElement('span'));
    await Promise.resolve();
    vi.advanceTimersByTime(200);
    expect(onMutation).toHaveBeenCalledTimes(1);
  });
});

describe('v2.1.0 resilient DOM detection', () => {
  it('falls back to structural dialog/message button pairs when primary confirmation tag is absent', () => {
    const dom = createDom(`
      <mat-dialog-container>
        <div>Vil du tillade dette værktøj?</div>
        <div class="actions">
          <button>Afvis</button>
          <button>Tillad</button>
        </div>
      </mat-dialog-container>
    `);
    for (const btn of Array.from(dom.window.document.querySelectorAll('button'))) {
      btn.getBoundingClientRect = () =>
        ({ width: 80, height: 32, top: 0, left: 0, right: 80, bottom: 32 }) as DOMRect;
    }
    const cards = scanConfirmationCards(dom.window.document, dom.window);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.candidates.map((c) => c.rawText)).toEqual(['Afvis', 'Tillad']);
  });

  it('ignores historical disabled remy-confirmation-card-v2 cards nested inside message-content', () => {
    const dom = createDom(`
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
    `);
    for (const btn of Array.from(dom.window.document.querySelectorAll('button'))) {
      btn.getBoundingClientRect = () =>
        ({ width: 80, height: 32, top: 0, left: 0, right: 80, bottom: 32 }) as DOMRect;
    }
    const cards = scanConfirmationCards(dom.window.document, dom.window);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.containerText).toBe('Active Tool');
  });

  it('detects direct red-flag icons on sidebar conversations without goal-status-badge wrapper', () => {
    const dom = createDom(`
      <div data-test-id="conversation">
        <a href="/app/flagdirect1"><span class="conversation-title">Flagged Chat</span></a>
        <mat-icon fonticon="flag"></mat-icon>
      </div>
      <div data-test-id="conversation">
        <a href="/app/normalchat1"><span class="conversation-title">Normal Chat</span></a>
        <mat-icon fonticon="chat_bubble"></mat-icon>
      </div>
    `);
    const result = scanSidebarFlaggedConvs(dom.window.document, GEMINI_ORIGIN);
    expect(result.sidebarReady).toBe(true);
    expect(result.convs.map((c) => c.convId)).toEqual(['flagdirect1']);
  });
});
