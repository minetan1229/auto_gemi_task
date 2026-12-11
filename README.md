<div align="center">

<img src="./assets/logo.png" alt="auto_gemi_task logo" width="112" />

# auto_gemi_task

**English** | [日本語](./README.ja.md)

Zero-network Chrome Manifest V3 extension for fail-closed, multi-language Gemini confirmation auto-approval and multi-chat sidebar patrol.

<img src="./assets/banner.png" alt="auto_gemi_task banner" />

[![CI](https://github.com/minetan1229/auto_gemi_task/actions/workflows/ci.yml/badge.svg)](https://github.com/minetan1229/auto_gemi_task/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/minetan1229/auto_gemi_task?color=B8382C)](https://github.com/minetan1229/auto_gemi_task/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-1C1B18.svg)](./LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-5C584F.svg)
![TypeScript Strict](https://img.shields.io/badge/TypeScript-Strict-1C1B18.svg)
![Zero Network](https://img.shields.io/badge/Network-Zero%20External%20Calls-2B6E4F.svg)
[![Open in Visual Studio Code](https://img.shields.io/badge/Open%20in-Visual%20Studio%20Code-007ACC?logo=visualstudiocode&logoColor=white)](https://open.vscode.dev/minetan1229/auto_gemi_task)

![Statements](./assets/badges/badge-statements.svg)
![Lines](./assets/badges/badge-lines.svg)
![Functions](./assets/badges/badge-functions.svg)
![Branches](./assets/badges/badge-branches.svg)

</div>

## Features

- **Fail-Closed Auto-Approval Engine**: Targets dedicated Gemini confirmation cards only (`remy-confirmation-card`, `remy-confirmation-card-v2`, `spark-waiting-for-user-banner`). Generic `[role="dialog"]` modals and question cards are explicitly excluded to prevent unintended clicks.
- **3-Stage Text-Normalized Matching**: Strips icon ligatures and zero-width characters, applies NFKC normalization, verifies a deny button is present, filters out deny and destructive-action verbs before evaluating allow patterns, and dispatches a single idempotent native click.
- **Configurable Keyword Blocklist**: Skip auto-approval whenever confirmation card headers or bodies match user-defined keywords (NFKC and zero-width normalized).
- **Event-Driven Multi-Chat Sidebar Patrol**: Watches the Gemini sidebar for flagged conversations, reports `FLAGGED_CONVS` to the service worker only when the flag set changes, opens flagged chats in background tabs (`active: false`, `autoDiscardable: false`), applies graduated mute backoff (`5m -> 30m -> 24h`) for false flags, and sweeps idle or orphaned tabs via `chrome.alarms` (30s) and `chrome.runtime.onStartup`.
- **Opt-In Stuck Input Flusher (Default OFF)**: Optionally submits a stalled approval prompt only inside auto-opened hidden tabs with zero user focus or typing history.
- **Strict Least-Privilege & Zero Network**: Requests only `storage`, `alarms`, `notifications`, and `https://gemini.google.com/*` host permissions—no `"tabs"` permission, no external network calls, no third-party APIs, and no floating page overlays.
- **Privacy-Preserving Action Popup, Notifications & Debug Log**: Switch the popup and notification language on the fly across 8 locales, toggle desktop approval notifications, manage master/patrol/fallback-allow/stuck-input controls, edit the keyword blocklist, reset muted flags, collapse/expand the 50-entry approval log (`{ ts, convId, actionType, ok }` only), and optionally enable the 100-entry Debug Log Viewer.

## Supported Languages

`auto_gemi_task` ships with 8 localized extension UI bundles (`public/_locales/`, default `en`) and 7 Gemini DOM rule packs (`src/domain/locales/`):

| UI Locale | Language | DOM Rule Pack | Notes |
| :--- | :--- | :--- | :--- |
| `en` | English | `en` | Default locale and fallback pack |
| `ja` | Japanese | `ja` | Handles inflected allow/deny phrases |
| `zh_CN` | Chinese (Simplified) | `zh` | Shared `zh` pack (Simplified & Traditional) |
| `zh_TW` | Chinese (Traditional) | `zh` | Shared `zh` pack (Simplified & Traditional) |
| `ko` | Korean | `ko` | Handles spaced and negative verb forms |
| `es` | Spanish | `es` | Full allow/deny and destructive-verb guards |
| `fr` | French | `fr` | Normalized apostrophes and negation guards |
| `de` | German | `de` | Handles mid-sentence negation patterns |

## Architecture

```mermaid
flowchart LR
  subgraph GeminiTab["Gemini Tab (https://gemini.google.com/*)"]
    Observer["Scoped MutationObserver (120ms throttle)"]
    Matcher["3-Stage Fail-Closed Matcher + Blocklist"]
    Patrol["Sidebar Patrol Scanner (FLAGGED_CONVS)"]
    Observer --> Matcher
    Observer --> Patrol
  end

  subgraph ServiceWorker["MV3 Service Worker"]
    Queue["Serialized FLAGGED_CONVS Queue"]
    TabMgr["Background Tab Manager (active: false)"]
    Sweeper["chrome.alarms (30s) & onStartup Sweeper"]
    Backoff["Graduated Mute Backoff (5m -> 30m -> 24h)"]
    Queue --> TabMgr
    Sweeper --> TabMgr
    Sweeper --> Backoff
  end

  subgraph Storage["Chrome Storage (Zero Network)"]
    Local["chrome.storage.local (Settings, Muted Flags, 50-Entry Log)"]
    Session["chrome.storage.session (Ephemeral Auto-Tab State)"]
  end

  Popup["Action Popup (popup/popup.html)"]

  Patrol -->|"Flag-set delta"| Queue
  TabMgr -->|"Open / close background tabs"| GeminiTab
  Matcher -->|"Record { ts, convId, actionType, ok }"| Local
  Queue <--> Session
  Backoff <--> Local
  Popup <-->|"Read / update settings & logs"| Local
```

All state transitions run strictly inside the browser between content scripts, the MV3 service worker, and local/session storage with zero outbound network requests.

## Security Warning & Disclaimer

> [!WARNING]
> **Unofficial Project — Use Entirely at Your Own Risk**
>
> - **Not Affiliated with Google**: `auto_gemi_task` is an unofficial, independent open-source project and is **not** affiliated with, endorsed by, or sponsored by Google.
> - **Provided "AS IS" Without Warranty**: This software is provided **"AS IS"**, without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose, and noninfringement.
> - **Zero Liability**: **The author accepts zero responsibility or liability** for any damages, unintended tool or command execution, data loss, prompt-injection side effects, security breaches, or account restrictions resulting from the use or misuse of this extension.
> - **Operational Caution**: Automatically approving confirmation cards bypasses manual human review. Operate this extension entirely at your own risk, strictly in controlled or isolated environments, and configure the keyword blocklist to guard sensitive actions.

## Installation

### Option 1: Download Prebuilt ZIP from GitHub Releases

1. Download the latest `auto_gemi_task-v*.zip` from [GitHub Releases](https://github.com/minetan1229/auto_gemi_task/releases).
2. Extract the ZIP archive to a local folder.
3. Open `chrome://extensions` in Google Chrome (or another Chromium-based browser).
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder containing `manifest.json`.

### Option 2: Build from Source

```bash
git clone https://github.com/minetan1229/auto_gemi_task.git
cd auto_gemi_task
npm ci
npm run build
```

Then open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the generated `dist/` directory.

### Tip: Exempt `gemini.google.com` from Chrome Memory Saver

Chrome's Memory Saver can discard background tabs during multi-chat sidebar patrol. Although `auto_gemi_task` sets `autoDiscardable: false` on auto-opened tabs, adding an explicit exemption improves reliability:

1. Open `chrome://settings/performance`.
2. Under **Always keep these sites active**, click **Add**.
3. Add `gemini.google.com` and save.

## Development

| Command | Description |
| :--- | :--- |
| `npm run typecheck` | Run strict TypeScript typechecking (`tsc --noEmit`) |
| `npm run lint` | Run Biome checks and zero-comment verification |
| `npm run test` | Execute unit and DOM test suites with Vitest |
| `npm run test:coverage` | Run tests and collect V8 coverage metrics |
| `npm run check:locales` | Validate all 8 locale bundles and manifest `__MSG_*__` keys |
| `npm run build` | Bundle the MV3 extension into `dist/` |
| `npm run pack` | Package `dist/` into `auto_gemi_task-v*.zip` |
| `npm run icons` | Regenerate extension icon PNGs (`16`, `32`, `48`, `128`) |
| `npm run badges` | Regenerate SVG coverage badges in `assets/badges/` |

Run the full verification gate locally before opening a pull request:

```bash
npm run typecheck && npm run lint && npm run test:coverage && node tools/check-locales.mjs && node tools/build.mjs && node tools/pack-extension.mjs
```

## Acknowledgments & License

`auto_gemi_task` draws inspiration from the following MIT-licensed upstream projects:

- [myh333777/gemini-auto-allow-userscript](https://github.com/myh333777/gemini-auto-allow-userscript) (MIT License)
- Greasyfork `Gemini Spark MCP Auto Allow (#593120)` (MIT License)

Licensed under the [MIT License](./LICENSE).
