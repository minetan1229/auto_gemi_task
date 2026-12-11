# Project Specification: auto_gemi_task

## Overview
- **Repository**: `https://github.com/minetan1229/auto_gemi_task`
- **Product**: Manifest V3 Chromium browser extension for `https://gemini.google.com/*`
- **Core Purpose**: Zero-network, multi-language auto-approval for Gemini MCP / Task confirmation cards and automated multi-chat sidebar patrol (open flagged background tabs, auto-approve, auto-close on idle).
- **License**: MIT License

## Permissions (Minimal)
- `permissions`: `["tabs", "storage"]`
- `host_permissions`: `["https://gemini.google.com/*"]`

## In Scope
1. **Auto-Approval Engine**: Safe 3-stage matching on confirmation cards and non-destructive dialogs with retry control and stuck-input flushing.
2. **Multi-Chat Sidebar Patrol**: Watch sidebar badges on normal tabs, open flagged chats in background tabs (`active: false`, `autoDiscardable: false`), auto-approve, mute false flags for 24h, and auto-close idle tabs.
3. **Multi-Language Support (8 Locales)**:
   - Extension UI (`public/_locales/`): `en`, `ja`, `zh_CN`, `zh_TW`, `ko`, `es`, `fr`, `de` (`default_locale: "en"`).
   - Gemini DOM rule packs (`src/domain/locales/`): `en`, `ja`, `zh`, `ko`, `es`, `fr`, `de` evaluated simultaneously so mismatched browser/Gemini UI languages work seamlessly.
4. **Action Popup & Badge**: Enable/disable toggles, fallback allow toggle, keyword blocklist, muted-flag reset, recent approval log.
5. **Visual Assets**:
   - Generated `assets/logo.png` (minimal geometric shield + check/spark emblem, distinct from official Google Gemini logo) and `assets/banner.png`.
   - Derived icons `assets/icons/icon-{16,32,48,128}.png` generated via `tools/generate-icons.mjs`.
6. **English `README.md`**:
   - Centered logo/banner header, `shields.io` + GitHub Actions (`minetan1229/auto_gemi_task`) + local SVG coverage badges (`./coverage/badge-{statements,lines,functions,branches}.svg`) + `Open in Visual Studio Code` (`https://open.vscode.dev/minetan1229/auto_gemi_task`).
   - Sections: Features, Supported Languages, Architecture (Mermaid), Security Warning & Disclaimer, Installation, Development, Acknowledgments & License.

## Explicit Non-Goals
- NO external network requests, NO third-party LLM API calls (no auto-continue / S1 / S2).
- NO multi-account `/usage` quota scraping or account switching.
- NO floating overlay DOM injected into Gemini pages.

## Disclaimer & No-Liability Policy (Mandatory in README.md & Popup)
- **Unofficial Project**: State clearly that `auto_gemi_task` is an unofficial, independent project and is not affiliated with, endorsed by, or sponsored by Google.
- **No Warranty & No Liability**: State prominently in `README.md` (and concisely in the popup/settings notice) that this software is provided "AS IS" without warranty of any kind, and **the author accepts zero responsibility or liability** for any damages, unintended tool/command execution, data loss, prompt-injection side effects, or account restrictions resulting from its use. Users operate auto-approval entirely at their own risk and should restrict usage to controlled/isolated environments.
