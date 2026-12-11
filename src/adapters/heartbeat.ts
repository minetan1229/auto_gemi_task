import { isElementVisible } from './domScanner';

const CHAT_READY_SELECTOR = 'chat-window, model-response';
const CHAT_SCOPE_SELECTOR = 'chat-window, .conversation-container';
const EXCLUDED_ANCESTOR_SELECTOR =
  'bard-sidenav, side-navigation-content, conversations-list, gem-nav-list-item, [data-test-id="conversation"], [aria-haspopup="menu"]';
const SUBAGENT_ROW_SELECTOR = 'remy-subagents-status-row, .subagents-status-row';
const DIRECT_GENERATING_SELECTOR = [
  'model-response[aria-busy="true"]',
  '.response-streaming',
  '.stop-icon',
  'button[data-test-id="stop-button"]',
  'spark-task-progress [aria-busy="true"]',
  'remy-goal-status-badge gem-icon.in-progress',
  'remy-goal-status-badge gem-icon.spinning',
].join(', ');

const DEFAULT_HYSTERESIS_MS = 1200;

export interface GeneratingTracker {
  sample(doc: Document, win?: Window): boolean;
  reset(): void;
}

export function isChatDomReady(doc: Document): boolean {
  return doc.querySelector(CHAT_READY_SELECTOR) !== null;
}

function isSignalAllowedAndVisible(el: Element, doc: Document, win: Window | null): boolean {
  if (el.closest(EXCLUDED_ANCESTOR_SELECTOR) !== null) {
    return false;
  }
  if (win === null) {
    return true;
  }
  return isElementVisible(el, win, doc.hidden);
}

export function isGeneratingNow(doc: Document, win?: Window): boolean {
  const resolvedWin = win ?? doc.defaultView;
  const scopedRoots = Array.from(doc.querySelectorAll(CHAT_SCOPE_SELECTOR));
  const roots: ParentNode[] = scopedRoots.length > 0 ? scopedRoots : [doc];

  for (const root of roots) {
    const subagentRows = root.querySelectorAll(SUBAGENT_ROW_SELECTOR);
    for (const row of Array.from(subagentRows)) {
      if (!isSignalAllowedAndVisible(row, doc, resolvedWin)) {
        continue;
      }
      const dots = row.querySelectorAll('thinking-dots-animation');
      for (const dot of Array.from(dots)) {
        if (isSignalAllowedAndVisible(dot, doc, resolvedWin)) {
          return true;
        }
      }
    }

    const directSignals = root.querySelectorAll(DIRECT_GENERATING_SELECTOR);
    for (const signal of Array.from(directSignals)) {
      if (isSignalAllowedAndVisible(signal, doc, resolvedWin)) {
        return true;
      }
    }
  }

  return false;
}

export function createGeneratingTracker(
  hysteresisMs = DEFAULT_HYSTERESIS_MS,
  now: () => number = () => Date.now(),
): GeneratingTracker {
  let lastGeneratingAt: number | null = null;

  return {
    sample(doc: Document, win?: Window): boolean {
      const current = isGeneratingNow(doc, win);
      const ts = now();
      if (current) {
        lastGeneratingAt = ts;
        return true;
      }
      if (lastGeneratingAt !== null && ts - lastGeneratingAt < hysteresisMs) {
        return true;
      }
      return false;
    },

    reset(): void {
      lastGeneratingAt = null;
    },
  };
}
