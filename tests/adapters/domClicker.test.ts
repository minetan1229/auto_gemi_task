import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIdempotentClicker } from '../../src/adapters/domClicker';

interface JsdomInstance {
  readonly window: Window & typeof globalThis;
}

interface JsdomModule {
  readonly JSDOM: new (html?: string, options?: { url?: string }) => JsdomInstance;
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

function createButton(): HTMLButtonElement {
  const dom = new JSDOM('<!doctype html><html><body><button>Allow</button></body></html>');
  return dom.window.document.querySelector('button') as HTMLButtonElement;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createIdempotentClicker', () => {
  it('debounces foreground clicks by 180ms and deduplicates pending calls', () => {
    vi.useFakeTimers();
    let clock = 1000;
    const clicker = createIdempotentClicker({ now: () => clock });
    const btn = createButton();
    const clickSpy = vi.fn();
    btn.addEventListener('click', clickSpy);
    const onClicked = vi.fn();

    expect(clicker.scheduleClick(btn, false, onClicked)).toBe(true);
    expect(clicker.scheduleClick(btn, false, onClicked)).toBe(false);
    expect(clickSpy).not.toHaveBeenCalled();

    clock += 179;
    vi.advanceTimersByTime(179);
    expect(clickSpy).not.toHaveBeenCalled();

    clock += 1;
    vi.advanceTimersByTime(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(onClicked).toHaveBeenCalledTimes(1);
  });

  it('clicks synchronously with 0ms delay when document is hidden', () => {
    const clock = 2000;
    const clicker = createIdempotentClicker({ now: () => clock });
    const btn = createButton();
    const clickSpy = vi.fn();
    btn.addEventListener('click', clickSpy);
    const onClicked = vi.fn();

    expect(clicker.scheduleClick(btn, true, onClicked)).toBe(true);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(onClicked).toHaveBeenCalledTimes(1);
  });

  it('enforces 1500ms cooldown and maximum 5 retries per button', () => {
    let clock = 10_000;
    const clicker = createIdempotentClicker({ now: () => clock });
    const btn = createButton();
    const clickSpy = vi.fn();
    btn.addEventListener('click', clickSpy);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(clicker.scheduleClick(btn, true)).toBe(true);
      expect(clicker.scheduleClick(btn, true)).toBe(false);
      clock += 1499;
      expect(clicker.scheduleClick(btn, true)).toBe(false);
      clock += 1;
    }

    expect(clickSpy).toHaveBeenCalledTimes(5);
    expect(clicker.scheduleClick(btn, true)).toBe(false);
    expect(clickSpy).toHaveBeenCalledTimes(5);
  });

  it('cancels pending foreground clicks via cancelAll and allows rescheduling', () => {
    vi.useFakeTimers();
    let clock = 5000;
    const clicker = createIdempotentClicker({ now: () => clock });
    const btn = createButton();
    const clickSpy = vi.fn();
    btn.addEventListener('click', clickSpy);

    expect(clicker.scheduleClick(btn, false)).toBe(true);
    clicker.cancelAll();

    clock += 500;
    vi.advanceTimersByTime(500);
    expect(clickSpy).not.toHaveBeenCalled();

    expect(clicker.scheduleClick(btn, false)).toBe(true);
    clock += 180;
    vi.advanceTimersByTime(180);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
