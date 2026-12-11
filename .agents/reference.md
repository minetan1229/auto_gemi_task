# Technical Reference: Gemini DOM & MV3 Constraints

## Upstream References
- **Behavioral / DOM Reference (MIT — Credit in `README.md` Acknowledgments)**:
  - `https://github.com/myh333777/gemini-auto-allow-userscript`
  - Greasyfork `Gemini Spark MCP Auto Allow (#593120)` (MIT)

## 1. Confirmation Card & Dialog Selectors
- **Primary Containers**: `remy-confirmation-card`, `remy-confirmation-card-v2`, `spark-waiting-for-user-banner`.
- **Fallback Modals**: `[role="dialog"]`, `[role="alertdialog"]` — must reject destructive dialogs (delete chat, clear history, sign out, report) across all supported languages.
- **Excluded Question Cards**: `remy-question-card`, `spark-question-card`, `[role="radiogroup"]`.
- **Optional Blocklist Targets**: Inspect `data-test-id="header"`, `data-test-id="body"`, or normalized container text before clicking.

## 2. 3-Stage Button Matching (Why Order Matters)
1. **Deny-Button Presence Guard**: Container must contain at least one `DENY_PATTERNS` button. Prevents clicking unrelated notices.
2. **Strict DENY-Before-ALLOW Filtering**: Filter out all buttons matching `DENY_PATTERNS` *before* checking allow patterns. Required because Japanese `"許可しない"` prefix-matches `"許可"`.
3. **Enabled/Visible + Priority Prefix Match**:
   - Reject `button.disabled`, `aria-disabled="true"`, and ancestor `gem-button[inert]` or `gem-button.gem-button-disabled`.
   - When `document.hidden === true`, skip `getBoundingClientRect()` zero-size checks and rely on `getComputedStyle`.
   - Match prefixes (buttons may append tool names like `Always allow @mac3`) in priority order: `ALWAYS_ALLOW_PATTERNS` -> `FALLBACK_ALLOW_PATTERNS`.

## 3. Click Dispatch & Retry
- Dispatch `PointerEvent('pointerdown')`, `PointerEvent('pointerup')`, `MouseEvent('mousedown')`, `MouseEvent('mouseup')`, then `.click()` (`{ bubbles: true, cancelable: true }`).
- Track `{ pending, attempts, lastAttemptAt }` per button in a `WeakMap`: max `5` retries, `1500ms` cooldown, `180ms` foreground debounce, `0ms` background debounce.

## 4. MV3 ISOLATED World SPA Route Detection
- MV3 content scripts run in the ISOLATED world and cannot intercept MAIN-world `history.pushState`.
- Detect conversation changes via `chrome.tabs.onUpdated` (`changeInfo.url`) from `serviceWorker.ts` AND `location.pathname` diffing on each scan tick, resetting per-chat transient state (`lastAutoApproveClickAt`, response count).

## 5. Stuck Approval Input Flush
- Within `12000ms` after an auto-approve click in the same chat, if not generating (`1200ms` hysteresis), no confirmation card remains, user is not focused in or typing within `3000ms` in `rich-textarea .ql-editor`, and editor text matches an allow pattern (and NOT `DENY_PATTERNS`): click the send button inside `input-area-v2, .input-area-container, fieldset.input-area`.
- Strictly exclude sidebar ancestors (`bard-sidenav, side-navigation-content, conversations-list, gem-nav-list-item, [data-test-id="conversation"]`) to prevent clicking conversation menu buttons.

## 6. Sidebar Patrol, Concurrency & MV3 Service Worker Sleep
- **Scan Interval**: `1500ms` on normal tabs only (auto-opened tabs never patrol).
- **Collapsed Sidebar Guard**: Scan `[data-test-id="conversation"]`. If `renderedCount === 0` (`a[href]` absent), abort the cycle without releasing `latchedFlags` or `mutedFlags`.
- **Flag Detection**: Inside `<remy-goal-status-badge>`, treat icons that are neither spinning (`in-progress`, `spinning`, `loading`, `progress_activity`) nor completed (`completed`, `success`, `done`, `done_all`, `check`, `check_circle`, `task_alt`) as flagged. Skip empty-task placeholder titles.
- **Concurrency Mutex**: Multiple open Gemini tabs send `FLAGGED_CONVS` simultaneously. Serialize handling in `serviceWorker.ts` with a promise mutex around `chrome.storage.session` read-modify-write + `chrome.tabs.create` to prevent duplicate tab creation.
- **State Persistence**:
  - `chrome.storage.session`: `autoTabs`, `latchedFlags`, `recentOpened` (`90s` cooldown) — survives 30s MV3 Service Worker suspension.
  - `chrome.storage.local`: `settings`, `mutedFlags` (`24h` TTL), recent approval log.
- **Tab Creation & Auto-Close**:
  - Deduplicate via `chrome.tabs.query({ url: 'https://gemini.google.com/*' })`. Open at most 1 tab per `2500ms` (`active: false`) and immediately call `chrome.tabs.update(tabId, { autoDiscardable: false })`.
  - Anchor the `8000ms` no-action mute timer to **chat DOM ready** (`chat-window` or `model-response` rendered), never `tabs.create` time.
  - Close via `chrome.tabs.remove(tabId)` when hidden, idle, and not being typed in for `15000ms` (activity seen) or `28000ms` (no activity).

## 7. Heartbeat & MutationObserver
- Observe `document.documentElement` with `{ childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'inert', 'class', 'aria-busy'] }` (`120ms` throttle, ignoring mutations inside `rich-textarea, .ql-editor`).
- Pair with a Blob Web Worker `1800ms` tick (fallback to `setInterval` if CSP blocks blob workers).
