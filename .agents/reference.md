# Technical Reference: Gemini DOM & MV3 Constraints

## Upstream References (MIT — Credit in `README.md` Acknowledgments)
- `https://github.com/myh333777/gemini-auto-allow-userscript`
- Greasyfork `Gemini Spark MCP Auto Allow (#593120)` (MIT)

## 1. Confirmation Containers (Fail-Closed)
- **Primary Targets Only**: `remy-confirmation-card`, `remy-confirmation-card-v2`, `spark-waiting-for-user-banner`.
- **Excluded Question Cards**: `remy-question-card`, `spark-question-card`, `[data-test-id*="question-card"]`, `.question-card`, `[role="radiogroup"]` — exclude via `matches`, `closest`, and `querySelector`.
- **Blocklist Targets**: Inspect `data-test-id="header"`, `data-test-id="body"`, or normalized container text (NFKC + zero-width stripped + lowercase).

## 2. Text Normalization & 3-Stage Button Matching
- **`normalizeButtonText(el)`**: Clone or walk child nodes excluding `mat-icon, gem-icon, [aria-hidden="true"]` so icon ligatures (e.g., `"check 許可"`) never corrupt prefix matching. Apply `.normalize('NFKC')`, strip `[\u200B-\u200D\uFEFF]`, replace `[\u00A0\u202F]` with ASCII space, and normalize `’` (U+2019) to `'`.
- **Locale Priority**: If `document.documentElement.lang` maps to a supported pack, evaluate `[activeLocale, en]` first; evaluate all packs only when `lang` is absent or unsupported.
- **Stage 1 (Deny Presence Guard)**: Container must contain >= 1 button matching `DENY_PATTERNS`.
- **Stage 2 (Strict DENY-Before-ALLOW + Destructive Verb Hard Guard)**: Exclude all buttons matching `DENY_PATTERNS` or destructive verbs (`delete/削除/删除/刪除/삭제/löschen/supprimer/eliminar/sign out/ログアウト`) *before* evaluating allow patterns. Must handle JA `許可しない` vs `許可`, JA verb inflection `常に許可する`, KO `허용 안 함` / `허용하지 않음`, ZH CN/TW vocabulary (`始终允许` vs `一律允許`), and DE mid-sentence negation (`\bnicht\s+(?:zulassen|erlauben)\b`).
- **Stage 3 (Enabled/Visible + Priority Prefix Match)**:
  - Reject `button.disabled`, `aria-disabled="true"`, ancestor `[inert]`, ancestor `gem-button.gem-button-disabled`, `pointer-events === 'none'`, `display === 'none'`, `visibility === 'hidden'`, `opacity === '0'`.
  - When `document.hidden === true`, skip `getBoundingClientRect()` zero-size checks.
  - Prefix-match remaining buttons: `ALWAYS_ALLOW_PATTERNS` -> `FALLBACK_ALLOW_PATTERNS` (if enabled).

## 3. Idempotent Click Dispatch
- Trigger a single native `button.click()` (avoid synthetic Pointer+Mouse+click triple-firing).
- Track `{ pending, attempts, lastAttemptAt }` in a `WeakMap` (max `5` retries, `1500ms` cooldown; `180ms` debounce in foreground, `0ms` immediate click when `document.hidden === true`).

## 4. Language-Agnostic Generating & Subagent Detection
- Strictly exclude sidebar ancestors (`bard-sidenav, side-navigation-content, conversations-list, gem-nav-list-item, [data-test-id="conversation"]`) and menu buttons (`aria-haspopup="menu"`).
- Treat as generating (with `1200ms` hysteresis) if ANY visible signal exists inside `chat-window` / `.conversation-container`:
  - Subagents running: `remy-subagents-status-row, .subagents-status-row` containing visible `thinking-dots-animation`.
  - Streaming / stop controls: `model-response[aria-busy="true"]`, `.response-streaming`, `.stop-icon`, `button[data-test-id="stop-button"]`, `spark-task-progress [aria-busy="true"]`, `remy-goal-status-badge gem-icon.in-progress, remy-goal-status-badge gem-icon.spinning`.

## 5. Self-Contained SPA Route Detection & Opt-In Stuck Input Flush
- **SPA Detection**: In MV3 ISOLATED world, detect route changes directly in `content/index.ts` via `lastHref !== location.href` on DOM/tick checks, resetting per-chat transient state (`lastAutoApproveClickAt`, `lastAutoApproveRespCount`).
- **Stuck Input Flush (Opt-In, Default OFF)**: Run ONLY in auto-opened hidden tabs when user focus/typing history is zero, within `12000ms` of an auto-approve click, `responses.length === lastAutoApproveRespCount`, target `PRIMARY_CARD_SELECTOR` is still visible, not generating, editor text (`rich-textarea .ql-editor` with `\u200B` stripped) matches allow (not deny) and remains unchanged immediately before sending. Find send button via `.send-button`, `[data-test-id="send-button"]`, or `mat-icon` (`arrow_upward` / `send`) inside `input-area-v2, .input-area-container, fieldset.input-area` (excluding sidebar ancestors).

## 6. Sidebar Patrol, Service Worker Alarms & Graduated Mute
- **Event-Driven Reporting**: Normal tabs scan `[data-test-id="conversation"]` when sidebar DOM changes (throttled `1500ms`) and send `FLAGGED_CONVS` to `serviceWorker.ts` **only when the flagged ID set changes**. Auto-opened tabs never patrol.
- **Collapsed/Unmounted Guard**: If `items.length === 0 || renderedCount === 0` (`a[href]` absent), abort without releasing `latchedFlags` or `mutedFlags`.
- **Flag Detection**: Inside `<remy-goal-status-badge>`, skip empty badges (no `gem-icon` and no `mat-icon`); ignore spinning (`in-progress`, `spinning`, `loading`, `progress_activity`) and completed (`completed`, `success`, `done`, `done_all`, `check`, `check_circle`, `check_circle_outline`, `task_alt`). Exclude sidebar menu buttons via `button[aria-haspopup="menu"]` and `more_vert`/`more_horiz`. Skip empty-task placeholder titles across all 8 locales.
- **`extractConversationInfo`**: Support `item.tagName === 'A' ? item : item.querySelector('a[href]')`, strip leading `c_` from `data-conversation-id`, support both `/app/<id>` and `/spark/<id>`, preserve `/u/\d+` prefix, and verify `parsed.origin === location.origin`.
- **Concurrency & Persistence**:
  - Deduplicate open chats using normalized `conversationId` from `tab.url || tab.pendingUrl` via `chrome.tabs.query({ url: 'https://gemini.google.com/*' })`.
  - Serialize `FLAGGED_CONVS` mutations in `serviceWorker.ts` with a promise queue + re-read check before `chrome.storage.session.set` (cap map sizes well below 10MB quota).
  - Store `{ convId, createdAt, domReadyAt, lastActivityAt, closeAt }` in `chrome.storage.session` (`autoTabs`, `latchedFlags`, `recentOpened` 90s cooldown). Never rely on SW `setTimeout` for tab closing.
  - Open at most 1 tab per `2500ms` (`active: false`) + `chrome.tabs.update(tabId, { autoDiscardable: false })`.
  - Evaluate `Date.now() >= closeAt` and sweep orphaned tabs on `chrome.alarms` (30s period), message events, and `chrome.runtime.onStartup`.
  - Anchor the `8000ms` no-action check to **chat DOM ready** (`chat-window` / `model-response` mounted). Apply **graduated mute backoff** (`5m -> 30m -> 24h`) in `chrome.storage.local` (`mutedFlags`). Close hidden idle tabs after `15000ms` (activity seen) or `28000ms` (no activity).

## 7. Scoped MutationObserver
- Observe `document.documentElement` with `{ childList: true, subtree: true }` only until chat and sidebar root containers mount, then re-attach scoped observers to those containers with `{ childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'inert', 'aria-busy'] }` (`120ms` throttle, ignoring `rich-textarea, .ql-editor`). Do NOT watch `characterData: true` or broad `class` mutations globally.
