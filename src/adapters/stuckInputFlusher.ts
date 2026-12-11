import { matchesAnyAllowText, normalizeText } from '../domain/approvalMatcher';
import type { LocaleRuleSet } from '../domain/types';
import { PRIMARY_CARD_SELECTOR, isButtonDisabled, isElementVisible } from './domScanner';

const INPUT_AREA_SELECTOR = 'input-area-v2, .input-area-container, fieldset.input-area';
const SIDEBAR_ANCESTOR_SELECTOR = 'bard-sidenav, side-navigation-content, conversations-list';
const SEND_BUTTON_DIRECT_SELECTOR = '.send-button, [data-test-id="send-button"]';
const SEND_ICON_NAMES = new Set(['arrow_upward', 'send']);
const EDITOR_SELECTOR = 'rich-textarea .ql-editor';
const FLUSH_WINDOW_MS = 12_000;
const ZERO_WIDTH_SPACE_RE = /\u200B/g;

export interface FlushStuckInputParams {
  readonly doc: Document;
  readonly ruleSets: readonly LocaleRuleSet[];
  readonly enabled: boolean;
  readonly isAutoTab: boolean;
  readonly hasUserInteracted: boolean;
  readonly lastAutoApproveClickAt: number | null;
  readonly lastAutoApproveRespCount: number;
  readonly generating: boolean;
  readonly now: number;
}

export function findSendButton(doc: Document): HTMLElement | null {
  const inputAreas = Array.from(doc.querySelectorAll(INPUT_AREA_SELECTOR)).filter(
    (area) => area.closest(SIDEBAR_ANCESTOR_SELECTOR) === null,
  );

  for (const area of inputAreas) {
    const direct = area.querySelector(SEND_BUTTON_DIRECT_SELECTOR);
    if (direct !== null && direct.closest(SIDEBAR_ANCESTOR_SELECTOR) === null) {
      return direct as HTMLElement;
    }

    const buttons = area.querySelectorAll('button');
    for (const btn of Array.from(buttons)) {
      if (btn.closest(SIDEBAR_ANCESTOR_SELECTOR) !== null) {
        continue;
      }
      const icons = btn.querySelectorAll('mat-icon');
      for (const icon of Array.from(icons)) {
        const iconText = normalizeText(icon.textContent ?? '').toLowerCase();
        if (SEND_ICON_NAMES.has(iconText)) {
          return btn as HTMLElement;
        }
      }
    }
  }

  return null;
}

function readNormalizedEditorText(editor: Element): string {
  return (editor.textContent ?? '').replace(ZERO_WIDTH_SPACE_RE, '').trim();
}

export function tryFlushStuckInput(params: FlushStuckInputParams): boolean {
  const {
    doc,
    ruleSets,
    enabled,
    isAutoTab,
    hasUserInteracted,
    lastAutoApproveClickAt,
    lastAutoApproveRespCount,
    generating,
    now,
  } = params;

  if (!enabled || !isAutoTab || !doc.hidden || hasUserInteracted) {
    return false;
  }

  if (lastAutoApproveClickAt === null) {
    return false;
  }

  const elapsed = now - lastAutoApproveClickAt;
  if (elapsed < 0 || elapsed > FLUSH_WINDOW_MS) {
    return false;
  }

  if (generating) {
    return false;
  }

  if (doc.querySelectorAll('model-response').length !== lastAutoApproveRespCount) {
    return false;
  }

  const primaryCard = doc.querySelector(PRIMARY_CARD_SELECTOR);
  if (primaryCard === null) {
    return false;
  }

  const win = doc.defaultView;
  if (win !== null && !isElementVisible(primaryCard, win, doc.hidden)) {
    return false;
  }

  const editor = doc.querySelector(EDITOR_SELECTOR);
  if (editor === null) {
    return false;
  }

  const initialText = readNormalizedEditorText(editor);
  if (initialText.length === 0 || !matchesAnyAllowText(initialText, ruleSets)) {
    return false;
  }

  const sendButton = findSendButton(doc);
  if (sendButton === null || isButtonDisabled(sendButton)) {
    return false;
  }

  if (readNormalizedEditorText(editor) !== initialText) {
    return false;
  }

  sendButton.click();
  return true;
}
