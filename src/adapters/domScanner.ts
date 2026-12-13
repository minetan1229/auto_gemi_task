import { normalizeText } from '../domain/approvalMatcher';
import { isEmptyTaskTitle } from '../domain/locales/index';
import { extractConversationIdFromUrl } from '../domain/patrolPolicy';
import type { ButtonCandidate, FlaggedConversation } from '../domain/types';

export const PRIMARY_CARD_SELECTOR =
  'remy-confirmation-card, remy-confirmation-card-v2, spark-waiting-for-user-banner';

export const EXCLUDED_QUESTION_SELECTOR =
  'remy-question-card, spark-question-card, [data-test-id*="question-card"], .question-card, [role="radiogroup"]';

const FALLBACK_CARD_SCOPE_SELECTOR =
  'mat-dialog-container, [role="dialog"], [role="alertdialog"], [data-test-id*="confirm"], [data-test-id*="approval"], [data-test-id*="permission"], model-response, message-content';
const FALLBACK_EXCLUDED_ANCESTOR_SELECTOR =
  'bard-sidenav, side-navigation-content, conversations-list, rich-textarea, .ql-editor, header, nav, [role="menu"], [role="listbox"]';

const IGNORED_BUTTON_CHILD_SELECTOR = 'mat-icon, gem-icon, [aria-hidden="true"]';
const IGNORED_TITLE_CHILD_SELECTOR =
  'mat-icon, gem-icon, [aria-hidden="true"], remy-goal-status-badge, spark-goal-status-badge, [data-test-id="goal-status-badge"], button[aria-haspopup="menu"]';
const CHAT_CONTAINER_SELECTOR = 'chat-window, .conversation-container';
const SIDEBAR_CONTAINER_SELECTOR =
  'bard-sidenav, side-navigation-content, conversations-list, [data-test-id="all-conversations"]';
const BADGE_SELECTOR =
  'remy-goal-status-badge, spark-goal-status-badge, [data-test-id="goal-status-badge"]';
const IGNORED_MUTATION_ANCESTOR_SELECTOR = 'rich-textarea, .ql-editor';
const CONVERSATION_PATH_RE = /^(?:\/u\/\d+)?\/(?:app|spark)\/([^/]+)(?:\/|$)/;
const ACCOUNT_PREFIX_RE = /^(\/u\/\d+)(?:\/|$)/;
const JSLOG_CONV_ID_RE = /["']c_([a-zA-Z0-9_-]{6,})["']|\bc_([0-9a-f]{8,})\b/i;
const DEFAULT_ORIGIN = 'https://gemini.google.com';

const SPINNING_TOKENS = new Set(['in-progress', 'spinning', 'loading', 'progress_activity']);
const COMPLETED_TOKENS = new Set([
  'completed',
  'success',
  'done',
  'done_all',
  'check',
  'check_circle',
  'check_circle_outline',
  'task_alt',
]);
const WAITING_TOKENS = new Set([
  'waiting',
  'needs-attention',
  'action-required',
  'pending',
  'paused',
  'flag',
  'outlined_flag',
  'priority_high',
  'notification_important',
  'error',
  'warning',
]);
const MENU_ICON_TOKENS = new Set(['more_vert', 'more_horiz']);

export interface ScannedCard {
  readonly card: Element;
  readonly containerText: string;
  readonly candidates: ButtonCandidate[];
  readonly elementMap: Map<string, HTMLElement>;
}

export interface SidebarScanResult {
  readonly sidebarReady: boolean;
  readonly convs: FlaggedConversation[];
  readonly itemCount?: number;
  readonly renderedCount?: number;
  readonly badgeCount?: number;
}

export interface ScopedObserverHandle {
  disconnect(): void;
  refresh(): void;
}

function collectTextExcluding(node: Node, excludedSelector: string): string {
  if (node.nodeType === 3) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== 1) {
    return '';
  }
  const el = node as Element;
  if (el.matches(excludedSelector)) {
    return '';
  }
  let output = '';
  for (const child of Array.from(el.childNodes)) {
    output += collectTextExcluding(child, excludedSelector);
  }
  return output;
}

export function normalizeButtonText(el: Element): string {
  let raw = '';
  for (const child of Array.from(el.childNodes)) {
    raw += collectTextExcluding(child, IGNORED_BUTTON_CHILD_SELECTOR);
  }
  return normalizeText(raw);
}

export function extractCardText(card: Element): string {
  const header = card.querySelector('[data-test-id="header"]');
  const body = card.querySelector('[data-test-id="body"]');
  if (header !== null || body !== null) {
    const parts: string[] = [];
    if (header !== null) {
      const text = normalizeText(header.textContent ?? '');
      if (text.length > 0) {
        parts.push(text);
      }
    }
    if (body !== null) {
      const text = normalizeText(body.textContent ?? '');
      if (text.length > 0) {
        parts.push(text);
      }
    }
    if (parts.length > 0) {
      return parts.join(' ');
    }
  }
  return normalizeText(card.textContent ?? '');
}

export function isButtonDisabled(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled || el.hasAttribute('disabled')) {
    return true;
  }
  if (el.getAttribute('aria-disabled') === 'true') {
    return true;
  }
  if (el.closest('[inert]') !== null) {
    return true;
  }
  if (el.closest('gem-button.gem-button-disabled') !== null) {
    return true;
  }
  return false;
}

export function isElementVisible(el: Element, win: Window, hiddenDocument: boolean): boolean {
  const ownStyle = win.getComputedStyle(el);
  if (
    ownStyle.display === 'none' ||
    ownStyle.visibility === 'hidden' ||
    ownStyle.opacity === '0' ||
    ownStyle.pointerEvents === 'none'
  ) {
    return false;
  }

  let ancestor: Element | null = el.parentElement;
  while (ancestor !== null) {
    const ancestorStyle = win.getComputedStyle(ancestor);
    if (ancestorStyle.display === 'none' || ancestorStyle.opacity === '0') {
      return false;
    }
    ancestor = ancestor.parentElement;
  }

  if (!hiddenDocument) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }
  }

  return true;
}

function isHistoricalDisabledCard(card: Element, candidates: readonly ButtonCandidate[]): boolean {
  if (
    card.hasAttribute('disabled') ||
    card.getAttribute('aria-disabled') === 'true' ||
    card.closest('[inert]') !== null
  ) {
    return true;
  }
  if (candidates.length > 0 && candidates.every((c) => c.disabled)) {
    return true;
  }
  return false;
}

function buildScannedCard(
  card: Element,
  resolvedWin: Window | null,
  hiddenDocument: boolean,
): ScannedCard | null {
  if (
    card.matches(EXCLUDED_QUESTION_SELECTOR) ||
    card.closest(EXCLUDED_QUESTION_SELECTOR) !== null ||
    card.querySelector(EXCLUDED_QUESTION_SELECTOR) !== null
  ) {
    return null;
  }

  const buttonNodes = card.querySelectorAll('button, [role="button"]');
  const candidates: ButtonCandidate[] = [];
  const elementMap = new Map<string, HTMLElement>();

  let index = 0;
  for (const btn of Array.from(buttonNodes)) {
    const id = `btn-${index}`;
    index += 1;
    const htmlBtn = btn as HTMLElement;
    const rawText = normalizeButtonText(btn);
    const disabled = isButtonDisabled(btn);
    const visible =
      resolvedWin !== null ? isElementVisible(btn, resolvedWin, hiddenDocument) : true;
    candidates.push({ id, rawText, disabled, visible });
    elementMap.set(id, htmlBtn);
  }

  if (isHistoricalDisabledCard(card, candidates)) {
    return null;
  }

  return {
    card,
    containerText: extractCardText(card),
    candidates,
    elementMap,
  };
}

function scanFallbackConfirmationCards(
  doc: Document,
  resolvedWin: Window | null,
  hiddenDocument: boolean,
): ScannedCard[] {
  const scopes = Array.from(doc.querySelectorAll(FALLBACK_CARD_SCOPE_SELECTOR));
  const seenParents = new Set<Element>();
  const results: ScannedCard[] = [];

  for (const scope of scopes) {
    if (
      scope.closest(FALLBACK_EXCLUDED_ANCESTOR_SELECTOR) !== null ||
      scope.closest(EXCLUDED_QUESTION_SELECTOR) !== null
    ) {
      continue;
    }

    const buttons = Array.from(scope.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      const parent = btn.parentElement;
      if (
        parent === null ||
        seenParents.has(parent) ||
        parent.closest(FALLBACK_EXCLUDED_ANCESTOR_SELECTOR) !== null ||
        parent.closest(EXCLUDED_QUESTION_SELECTOR) !== null
      ) {
        continue;
      }
      seenParents.add(parent);

      const groupButtons = Array.from(parent.querySelectorAll('button, [role="button"]'));
      if (groupButtons.length < 2 || groupButtons.length > 4) {
        continue;
      }

      const scanned = buildScannedCard(parent, resolvedWin, hiddenDocument);
      if (scanned === null) {
        continue;
      }
      const activeTextButtons = scanned.candidates.filter(
        (c) => !c.disabled && c.visible && c.rawText.length > 0,
      );
      if (activeTextButtons.length < 2) {
        continue;
      }
      const containerText = extractCardText(scope);
      results.push({
        ...scanned,
        containerText,
      });
    }
  }

  return results;
}

export function scanConfirmationCards(doc: Document, win?: Window): ScannedCard[] {
  const resolvedWin = win ?? doc.defaultView;
  const hiddenDocument = doc.hidden;
  const cards = doc.querySelectorAll(PRIMARY_CARD_SELECTOR);
  const results: ScannedCard[] = [];

  for (const card of Array.from(cards)) {
    const scanned = buildScannedCard(card, resolvedWin, hiddenDocument);
    if (scanned !== null) {
      results.push(scanned);
    }
  }

  if (results.length > 0) {
    return results;
  }

  return scanFallbackConfirmationCards(doc, resolvedWin, hiddenDocument);
}

function extractTitleFromConversationItem(item: Element, anchor: Element | null): string {
  const titleEl = item.querySelector('.conversation-title, [data-test-id="conversation-title"]');
  if (titleEl !== null) {
    return normalizeText(titleEl.textContent ?? '');
  }
  const source = anchor ?? item;
  let raw = '';
  for (const child of Array.from(source.childNodes)) {
    raw += collectTextExcluding(child, IGNORED_TITLE_CHILD_SELECTOR);
  }
  return normalizeText(raw);
}

function extractConvIdFromParsedUrl(parsed: URL, origin: string): string | null {
  if (origin === DEFAULT_ORIGIN) {
    return extractConversationIdFromUrl(parsed.href);
  }
  const match = CONVERSATION_PATH_RE.exec(parsed.pathname);
  const rawId = match?.[1];
  if (!rawId) {
    return null;
  }
  const normalized = rawId.replace(/^c_/, '');
  return normalized.length > 0 ? normalized : null;
}

function extractConvIdFromJslog(el: Element): string | null {
  const direct = el.getAttribute('jslog');
  if (direct) {
    const match = JSLOG_CONV_ID_RE.exec(direct);
    const id = match?.[1] ?? match?.[2];
    if (id) {
      return id;
    }
  }
  const childWithJslog = el.querySelector('[jslog]');
  if (childWithJslog) {
    const raw = childWithJslog.getAttribute('jslog');
    if (raw) {
      const match = JSLOG_CONV_ID_RE.exec(raw);
      const id = match?.[1] ?? match?.[2];
      if (id) {
        return id;
      }
    }
  }
  return null;
}

function resolveAccountPrefix(pathname: string | undefined): string {
  if (!pathname) {
    return '';
  }
  const match = ACCOUNT_PREFIX_RE.exec(pathname);
  return match?.[1] ?? '';
}

export function extractConversationInfo(
  item: Element,
  origin: string,
  accountPrefix = '',
): FlaggedConversation | null {
  const anchor = item.tagName.toUpperCase() === 'A' ? item : item.querySelector('a[href]');
  const href = anchor?.getAttribute('href')?.trim() ?? '';
  const rawDataId =
    item.getAttribute('data-conversation-id') ??
    anchor?.getAttribute('data-conversation-id') ??
    null;
  const dataConvId = rawDataId !== null ? rawDataId.replace(/^c_/, '').trim() : '';
  const jslogConvId = extractConvIdFromJslog(item) ?? '';
  const fallbackConvId = dataConvId || jslogConvId;

  if (href.length > 0) {
    let parsed: URL;
    try {
      parsed = new URL(href, origin);
    } catch {
      return null;
    }
    if (parsed.origin !== origin) {
      return null;
    }
    const urlConvId = extractConvIdFromParsedUrl(parsed, origin);
    const convId = urlConvId ?? (fallbackConvId.length > 0 ? fallbackConvId : null);
    if (convId === null) {
      return null;
    }
    const title = extractTitleFromConversationItem(item, anchor);
    return {
      convId,
      url: parsed.href,
      title,
    };
  }

  if (fallbackConvId.length === 0) {
    return null;
  }

  let fallbackUrl: URL;
  try {
    fallbackUrl = new URL(`${accountPrefix}/app/${fallbackConvId}`, origin);
  } catch {
    return null;
  }
  if (fallbackUrl.origin !== origin) {
    return null;
  }

  return {
    convId: fallbackConvId,
    url: fallbackUrl.href,
    title: extractTitleFromConversationItem(item, anchor),
  };
}

function collectElementTokens(el: Element): string[] {
  const tokens: string[] = [];
  for (const cls of Array.from(el.classList)) {
    tokens.push(cls.toLowerCase());
  }
  const fontIcon = el.getAttribute('fonticon');
  if (fontIcon) {
    tokens.push(fontIcon.trim().toLowerCase());
  }
  const matIconName = el.getAttribute('data-mat-icon-name');
  if (matIconName) {
    tokens.push(matIconName.trim().toLowerCase());
  }
  const dataStatus = el.getAttribute('data-status');
  if (dataStatus) {
    tokens.push(dataStatus.trim().toLowerCase());
  }
  const text = normalizeText(el.textContent ?? '').toLowerCase();
  if (text.length > 0) {
    for (const part of text.split(/\s+/)) {
      if (part.length > 0) {
        tokens.push(part);
      }
    }
  }
  return tokens;
}

function hasAnyToken(tokens: readonly string[], set: ReadonlySet<string>): boolean {
  for (const token of tokens) {
    if (set.has(token)) {
      return true;
    }
  }
  return false;
}

function isBadgeWaitingForUser(badge: Element): boolean {
  const badgeTokens = Array.from(badge.classList).map((cls) => cls.toLowerCase());
  const dataStatus = badge.getAttribute('data-status')?.trim().toLowerCase();
  if (dataStatus) {
    badgeTokens.push(dataStatus);
  }
  if (hasAnyToken(badgeTokens, SPINNING_TOKENS) || hasAnyToken(badgeTokens, COMPLETED_TOKENS)) {
    return false;
  }

  const icons = Array.from(badge.querySelectorAll('gem-icon, mat-icon, svg')).filter(
    (icon) => icon.closest('button[aria-haspopup="menu"]') === null,
  );
  if (icons.length === 0) {
    return hasAnyToken(badgeTokens, WAITING_TOKENS);
  }

  let hasWaitingIcon = false;
  for (const icon of icons) {
    const tokens = collectElementTokens(icon);
    if (
      hasAnyToken(tokens, SPINNING_TOKENS) ||
      hasAnyToken(tokens, COMPLETED_TOKENS) ||
      hasAnyToken(tokens, MENU_ICON_TOKENS)
    ) {
      continue;
    }
    hasWaitingIcon = true;
  }

  return hasWaitingIcon;
}

function collectBadgesForConversationItem(item: Element): Element[] {
  const inside = Array.from(item.querySelectorAll(BADGE_SELECTOR));
  if (inside.length > 0) {
    return inside;
  }
  const parent = item.parentElement;
  if (parent !== null && parent.querySelectorAll('[data-test-id="conversation"]').length === 1) {
    return Array.from(parent.querySelectorAll(BADGE_SELECTOR));
  }
  return [];
}

function hasDirectWaitingFlagIcon(item: Element): boolean {
  const icons = Array.from(item.querySelectorAll('gem-icon, mat-icon, [data-status]')).filter(
    (icon) => icon.closest('button[aria-haspopup="menu"]') === null,
  );
  for (const icon of icons) {
    const tokens = collectElementTokens(icon);
    if (
      hasAnyToken(tokens, SPINNING_TOKENS) ||
      hasAnyToken(tokens, COMPLETED_TOKENS) ||
      hasAnyToken(tokens, MENU_ICON_TOKENS)
    ) {
      continue;
    }
    if (hasAnyToken(tokens, WAITING_TOKENS)) {
      return true;
    }
  }
  return false;
}

function isConversationItemRendered(item: Element): boolean {
  const hasAnchor =
    item.tagName.toUpperCase() === 'A'
      ? item.hasAttribute('href')
      : item.querySelector('a[href]') !== null;
  if (hasAnchor) {
    return true;
  }
  if (item.hasAttribute('data-conversation-id')) {
    return true;
  }
  return extractConvIdFromJslog(item) !== null;
}

export function scanSidebarFlaggedConvs(doc: Document, origin?: string): SidebarScanResult {
  const docOrigin = doc.defaultView?.location?.origin;
  const resolvedOrigin = origin ?? (docOrigin && docOrigin !== 'null' ? docOrigin : DEFAULT_ORIGIN);
  const accountPrefix = resolveAccountPrefix(doc.defaultView?.location?.pathname);

  const items = Array.from(doc.querySelectorAll('[data-test-id="conversation"]'));
  if (items.length === 0) {
    return { sidebarReady: false, convs: [], itemCount: 0, renderedCount: 0, badgeCount: 0 };
  }

  let renderedCount = 0;
  for (const item of items) {
    if (isConversationItemRendered(item)) {
      renderedCount += 1;
    }
  }

  if (renderedCount === 0) {
    return {
      sidebarReady: false,
      convs: [],
      itemCount: items.length,
      renderedCount: 0,
      badgeCount: 0,
    };
  }

  const convs: FlaggedConversation[] = [];
  const seenIds = new Set<string>();
  let badgeCount = 0;

  for (const item of items) {
    const badges = collectBadgesForConversationItem(item);
    badgeCount += badges.length;
    const isFlagged =
      badges.some((badge) => isBadgeWaitingForUser(badge)) ||
      (badges.length === 0 && hasDirectWaitingFlagIcon(item));
    if (!isFlagged) {
      continue;
    }

    const info = extractConversationInfo(item, resolvedOrigin, accountPrefix);
    if (info === null || isEmptyTaskTitle(info.title) || seenIds.has(info.convId)) {
      continue;
    }
    seenIds.add(info.convId);
    convs.push(info);
  }

  return {
    sidebarReady: true,
    convs,
    itemCount: items.length,
    renderedCount,
    badgeCount,
  };
}

function isIgnoredMutationTarget(target: Node): boolean {
  const el = target.nodeType === 1 ? (target as Element) : target.parentElement;
  return el !== null && el.closest(IGNORED_MUTATION_ANCESTOR_SELECTOR) !== null;
}

export function createScopedObserver(
  doc: Document,
  onMutation: () => void,
  throttleMs = 120,
): ScopedObserverHandle {
  const ObserverCtor = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  let disconnected = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attachedChatEl: Element | null = null;
  let attachedSidebarEl: Element | null = null;

  const scheduleCallback = (): void => {
    if (disconnected) {
      return;
    }
    if (throttleMs <= 0 || doc.hidden) {
      onMutation();
      return;
    }
    if (timer !== null) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      if (!disconnected) {
        onMutation();
      }
    }, throttleMs);
  };

  const scopedObserver = new ObserverCtor((records) => {
    if (disconnected) {
      return;
    }
    syncObservers();
    if (records.some((record) => !isIgnoredMutationTarget(record.target))) {
      scheduleCallback();
    }
  });

  const chatOptions: MutationObserverInit = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled', 'aria-disabled', 'inert', 'aria-busy'],
  };

  const sidebarOptions: MutationObserverInit = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'disabled',
      'aria-disabled',
      'inert',
      'aria-busy',
      'class',
      'fonticon',
      'data-mat-icon-name',
      'data-status',
    ],
  };

  let rootObserver: MutationObserver | null = null;

  const ensureRootObserver = (): void => {
    if (rootObserver !== null || doc.documentElement === null || disconnected) {
      return;
    }
    rootObserver = new ObserverCtor((records) => {
      if (disconnected) {
        return;
      }
      syncObservers();
      if (records.some((record) => !isIgnoredMutationTarget(record.target))) {
        scheduleCallback();
      }
    });
    rootObserver.observe(doc.documentElement, { childList: true, subtree: true });
  };

  const syncObservers = (): void => {
    if (disconnected) {
      return;
    }
    const chatEl = doc.querySelector(CHAT_CONTAINER_SELECTOR);
    const sidebarEl = doc.querySelector(SIDEBAR_CONTAINER_SELECTOR);

    const chatDetached = attachedChatEl !== null && !attachedChatEl.isConnected;
    const sidebarDetached = attachedSidebarEl !== null && !attachedSidebarEl.isConnected;
    const chatChanged = chatDetached || (chatEl !== null && chatEl !== attachedChatEl);
    const sidebarChanged =
      sidebarDetached || (sidebarEl !== null && sidebarEl !== attachedSidebarEl);

    if (chatChanged || sidebarChanged) {
      scopedObserver.disconnect();
      attachedChatEl = chatEl;
      attachedSidebarEl = sidebarEl;
      if (attachedChatEl !== null) {
        scopedObserver.observe(attachedChatEl, chatOptions);
      }
      if (attachedSidebarEl !== null && attachedSidebarEl !== attachedChatEl) {
        scopedObserver.observe(attachedSidebarEl, sidebarOptions);
      }
    }

    if (attachedChatEl !== null && attachedSidebarEl !== null) {
      if (rootObserver !== null) {
        rootObserver.disconnect();
        rootObserver = null;
      }
    } else {
      ensureRootObserver();
    }
  };

  syncObservers();

  return {
    refresh(): void {
      syncObservers();
    },
    disconnect(): void {
      disconnected = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (rootObserver !== null) {
        rootObserver.disconnect();
        rootObserver = null;
      }
      attachedChatEl = null;
      attachedSidebarEl = null;
      scopedObserver.disconnect();
    },
  };
}
