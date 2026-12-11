# Project Specification: auto_gemi_task

## Overview
- **Repository**: `https://github.com/minetan1229/auto_gemi_task`
- **Product**: Manifest V3 Chromium browser extension for `https://gemini.google.com/*`
- **Core Purpose**: Zero-network, multi-language auto-approval for Gemini MCP / Task confirmation cards and automated multi-chat sidebar patrol (open flagged background tabs, auto-approve, auto-close on idle).
- **License**: MIT License

## Permissions (Strict Least Privilege)
- `permissions`: `["storage", "alarms", "notifications"]` (Do NOT request `"tabs"`; `host_permissions` already grants tab URL/lifecycle access strictly scoped to Gemini tabs without triggering browsing-history warnings).
- `host_permissions`: `["https://gemini.google.com/*"]`

## In Scope & Safety Defaults (Fail-Closed)
1. **Auto-Approval Engine (Fail-Closed)**:
   - Targets dedicated Gemini confirmation cards only (`remy-confirmation-card`, `remy-confirmation-card-v2`, `spark-waiting-for-user-banner`). Generic `[role="dialog"]` fallback is disabled to prevent destructive modal misclicks.
   - Optional user-configurable keyword blocklist (NFKC + zero-width normalized).
   - Stuck approval input flusher is **opt-in (default OFF)** and restricted to auto-opened hidden tabs with zero user focus/input history.
2. **Multi-Chat Sidebar Patrol**:
   - Event-driven `FLAGGED_CONVS` reporting (emit only on flag-set change, no blind 1.5s SW polling).
   - Opens flagged chats in background tabs (`active: false`, `autoDiscardable: false`), applies graduated mute backoff (`5m -> 30m -> 24h`) for false flags, and sweeps/closes idle or orphaned tabs via `chrome.alarms` (30s) + `chrome.runtime.onStartup`.
3. **Multi-Language Support (8 Locales)**:
   - Extension UI (`public/_locales/`): `en`, `ja`, `zh_CN`, `zh_TW`, `ko`, `es`, `fr`, `de` (`default_locale: "en"`).
   - Frozen `__MSG_*__` manifest keys: `extName`, `extDescription`, `popupTitle`.
   - Gemini DOM rule packs (`src/domain/locales/`): `en`, `ja`, `zh`, `ko`, `es`, `fr`, `de`.
4. **Action Popup & Minimal Log**:
   - Popup output path: `popup/popup.html` (script `popup/popup.js`).
   - Controls: master toggle, sidebar patrol toggle, fallback allow toggle, opt-in stuck-input flush toggle, keyword blocklist, muted-flag reset, recent log.
   - Approval log in `chrome.storage.local`: ring buffer of max 50 entries storing only `{ ts, convId, actionType, ok }` (never persist plaintext card bodies).
5. **Visual Assets & Coverage Badges**:
   - Generated `assets/logo.png` (minimal geometric shield + check emblem, distinct from official Google Gemini logo) and `assets/banner.png`.
   - Icons `assets/icons/icon-{16,32,48,128}.png` generated via `tools/generate-icons.mjs`.
   - Coverage SVG badges emitted to tracked `assets/badges/badge-{statements,lines,functions,branches}.svg` (`coverage/` itself is gitignored).
6. **English `README.md`**:
   - Centered logo/banner header, `shields.io` + GitHub Actions (`minetan1229/auto_gemi_task`) + `./assets/badges/badge-*.svg` + `Open in Visual Studio Code` (`https://open.vscode.dev/minetan1229/auto_gemi_task`).
   - Sections: Features, Supported Languages, Architecture (Mermaid), Security Warning & Disclaimer, Installation (including Chrome memory-saver exemption tip), Development, Acknowledgments & License.

## Explicit Non-Goals
- NO external network requests, NO third-party LLM API calls (no auto-continue / S1 / S2).
- NO multi-account `/usage` quota scraping or account switching.
- NO floating overlay DOM injected into Gemini pages.

## Disclaimer & No-Liability Policy (Mandatory in README.md & Popup)
- **Unofficial Project**: Clearly state that `auto_gemi_task` is an unofficial, independent project and is not affiliated with, endorsed by, or sponsored by Google.
- **No Warranty & No Liability**: State prominently in `README.md` (and concisely in the popup) that this software is provided "AS IS" without warranty of any kind, and **the author accepts zero responsibility or liability** for any damages, unintended tool/command execution, data loss, prompt-injection side effects, or account restrictions resulting from its use. Users operate auto-approval entirely at their own risk in controlled/isolated environments.
