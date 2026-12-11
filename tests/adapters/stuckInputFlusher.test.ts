import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { findSendButton, tryFlushStuckInput } from '../../src/adapters/stuckInputFlusher';
import { ALL_LOCALE_RULE_SETS } from '../../src/domain/locales/index';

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

describe('findSendButton', () => {
  it('finds send button by class, test-id, or mat-icon inside input area while excluding sidebar', () => {
    const dom1 = createDom(`
      <bard-sidenav><div class="input-area-container"><button class="send-button">Bad</button></div></bard-sidenav>
      <input-area-v2><button class="send-button" id="good">Send</button></input-area-v2>
    `);
    expect(findSendButton(dom1.window.document)?.id).toBe('good');

    const dom2 = createDom(
      '<fieldset class="input-area"><button data-test-id="send-button" id="tid">Send</button></fieldset>',
    );
    expect(findSendButton(dom2.window.document)?.id).toBe('tid');

    const dom3 = createDom(
      '<div class="input-area-container"><button id="ico"><mat-icon>arrow_upward</mat-icon></button></div>',
    );
    expect(findSendButton(dom3.window.document)?.id).toBe('ico');

    const dom4 = createDom(
      '<div class="input-area-container"><button id="ico2"><mat-icon>send</mat-icon></button></div>',
    );
    expect(findSendButton(dom4.window.document)?.id).toBe('ico2');
  });
});

describe('tryFlushStuckInput', () => {
  function createFlushableDom(
    editorText: string,
    hidden = true,
  ): {
    dom: JsdomInstance;
    clickSpy: ReturnType<typeof vi.fn>;
  } {
    const dom = createDom(
      `
      <model-response>Hello</model-response>
      <remy-confirmation-card><button>Allow</button></remy-confirmation-card>
      <input-area-v2>
        <rich-textarea><div class="ql-editor">${editorText}</div></rich-textarea>
        <button class="send-button">Send</button>
      </input-area-v2>
      `,
      hidden,
    );
    const sendBtn = dom.window.document.querySelector('.send-button') as HTMLButtonElement;
    const clickSpy = vi.fn();
    sendBtn.addEventListener('click', clickSpy);
    return { dom, clickSpy };
  }

  it('clicks send button when all guards pass and strips zero-width space from editor', () => {
    const { dom, clickSpy } = createFlushableDom('\u200BAlways allow\u200B');
    const result = tryFlushStuckInput({
      doc: dom.window.document,
      ruleSets: ALL_LOCALE_RULE_SETS,
      enabled: true,
      isAutoTab: true,
      hasUserInteracted: false,
      lastAutoApproveClickAt: 10_000,
      lastAutoApproveRespCount: 1,
      generating: false,
      now: 15_000,
    });
    expect(result).toBe(true);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('returns false when disabled, not autoTab, visible tab, user interacted, or expired window', () => {
    const { dom, clickSpy } = createFlushableDom('Always allow', true);
    const base = {
      doc: dom.window.document,
      ruleSets: ALL_LOCALE_RULE_SETS,
      enabled: true,
      isAutoTab: true,
      hasUserInteracted: false,
      lastAutoApproveClickAt: 10_000,
      lastAutoApproveRespCount: 1,
      generating: false,
      now: 15_000,
    };

    expect(tryFlushStuckInput({ ...base, enabled: false })).toBe(false);
    expect(tryFlushStuckInput({ ...base, isAutoTab: false })).toBe(false);
    expect(tryFlushStuckInput({ ...base, hasUserInteracted: true })).toBe(false);
    expect(tryFlushStuckInput({ ...base, lastAutoApproveClickAt: null })).toBe(false);
    expect(tryFlushStuckInput({ ...base, now: 22_001 })).toBe(false);
    expect(tryFlushStuckInput({ ...base, lastAutoApproveRespCount: 2 })).toBe(false);
    expect(tryFlushStuckInput({ ...base, generating: true })).toBe(false);
    expect(clickSpy).not.toHaveBeenCalled();

    const visible = createFlushableDom('Always allow', false);
    expect(tryFlushStuckInput({ ...base, doc: visible.dom.window.document })).toBe(false);
    expect(visible.clickSpy).not.toHaveBeenCalled();
  });

  it('returns false when editor text is empty, matches deny, or card is absent', () => {
    const empty = createFlushableDom('\u200B   ');
    const deny = createFlushableDom('Deny');
    const noCardDom = createDom(
      `
      <model-response>Hello</model-response>
      <input-area-v2>
        <rich-textarea><div class="ql-editor">Always allow</div></rich-textarea>
        <button class="send-button">Send</button>
      </input-area-v2>
      `,
      true,
    );

    for (const doc of [
      empty.dom.window.document,
      deny.dom.window.document,
      noCardDom.window.document,
    ]) {
      expect(
        tryFlushStuckInput({
          doc,
          ruleSets: ALL_LOCALE_RULE_SETS,
          enabled: true,
          isAutoTab: true,
          hasUserInteracted: false,
          lastAutoApproveClickAt: 10_000,
          lastAutoApproveRespCount: 1,
          generating: false,
          now: 12_000,
        }),
      ).toBe(false);
    }
  });
});
