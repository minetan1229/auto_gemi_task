<div align="center">

<img src="./assets/logo.png" alt="auto_gemi_task logo" width="112" />

# auto_gemi_task

[English](./README.md) | **日本語**

外部通信ゼロ・最小権限の Chrome Manifest V3 拡張機能。`https://gemini.google.com/*` 上の MCP / Task 確認カードをフェイルクローズ設計で多言語自動承認し、サイドバーの複数チャットを自動巡回します。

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

## 主な機能

- **フェイルクローズ自動承認エンジン**: Gemini 専用確認カード（`remy-confirmation-card`、`remy-confirmation-card-v2`、`spark-waiting-for-user-banner`）のみを対象とします。誤クリック防止のため、汎用 `[role="dialog"]` や質問カードは明示的に除外します。
- **3 段階テキスト正規化マッチング**: アイコン文字（`mat-icon` 等）とゼロ幅文字を除去し NFKC 正規化を適用。拒否ボタンの存在確認（Deny Presence Guard）を行ったうえで、拒否表現・破壊的動詞を先行除外してから許可ボタンを単一ネイティブクリックします。
- **キーワードブロックリスト**: 確認カードのヘッダまたは本文に指定キーワード（NFKC・ゼロ幅正規化済み）が含まれる場合、自動承認をスキップします。
- **イベント駆動のマルチチャット自動巡回**: サイドバーの要確認フラグに変化があった時のみ Service Worker へ `FLAGGED_CONVS` を通知し、バックグラウンドタブ（`active: false`, `autoDiscardable: false`）で開いて処理します。誤検知フラグには段階的ミュート（`5分 -> 30分 -> 24時間`）を適用し、`chrome.alarms`（30 秒周期）および `chrome.runtime.onStartup` でアイドル／孤児タブを回収します。
- **スタック入力フラッシュ（オプトイン・初期値 OFF）**: 自動で開いた非表示タブかつユーザー入力履歴がゼロの場合に限り、停滞した承認入力の送信を試行します。
- **最小権限・完全オフライン動作**: 要求する権限は `storage`、`alarms`、`notifications`、`https://gemini.google.com/*` のみ。`"tabs"` 権限は不要で、外部ネットワーク通信やページ上へのフローティングオーバーレイ注入も一切行いません。
- **プライバシー配慮のポップアップ・承認通知・デバッグログ**: ポップアップから 8 言語の UI／通知言語を即時切替でき、承認時のデスクトップ通知、各種トグル、ブロックリスト編集、ミュート解除、折りたたみ可能な最新承認ログ（最大 50 件・`{ ts, convId, actionType, ok }` のみ）、およびオプトインのデバッグログビューア（最大 100 件）を利用できます。

## 対応言語

8 言語の拡張 UI（`public/_locales/`、デフォルト `en`）と 7 言語の Gemini DOM ルールパック（`src/domain/locales/`）を同梱しています。

| UI ロケール | 言語 | DOM ルールパック | 備考 |
| :--- | :--- | :--- | :--- |
| `en` | 英語 | `en` | デフォルトおよびフォールバック |
| `ja` | 日本語 | `ja` | `許可しない` / `常に許可する` 等の活用形に対応 |
| `zh_CN` | 中国語（簡体字） | `zh` | 簡体字・繁体字共通パック |
| `zh_TW` | 中国語（繁体字） | `zh` | 簡体字・繁体字共通パック |
| `ko` | 韓国語 | `ko` | `허용 안 함` 等の分かち書き否定に対応 |
| `es` | スペイン語 | `es` | 許可・拒否および破壊的動詞ガード対応 |
| `fr` | フランス語 | `fr` | アポストロフィ正規化および否定ガード対応 |
| `de` | ドイツ語 | `de` | 文中否定（`nicht zulassen` 等）に対応 |

## アーキテクチャ

```mermaid
flowchart LR
  subgraph GeminiTab["Gemini タブ (https://gemini.google.com/*)"]
    Observer["スコープ限定 MutationObserver (120ms)"]
    Matcher["3 段階フェイルクローズ判定 + ブロックリスト"]
    Patrol["サイドバー巡回スキャナ (FLAGGED_CONVS)"]
    Observer --> Matcher
    Observer --> Patrol
  end

  subgraph ServiceWorker["MV3 Service Worker"]
    Queue["直列化 FLAGGED_CONVS キュー"]
    TabMgr["バックグラウンドタブ管理 (active: false)"]
    Sweeper["chrome.alarms (30s) & onStartup 回収"]
    Backoff["段階的ミュート (5m -> 30m -> 24h)"]
    Queue --> TabMgr
    Sweeper --> TabMgr
    Sweeper --> Backoff
  end

  subgraph Storage["Chrome Storage (外部通信ゼロ)"]
    Local["chrome.storage.local (設定・ミュート・最大50件ログ)"]
    Session["chrome.storage.session (自動タブ一時状態)"]
  end

  Popup["アクションポップアップ (popup/popup.html)"]

  Patrol -->|"フラグ差分のみ送信"| Queue
  TabMgr -->|"バックグラウンド開閉"| GeminiTab
  Matcher -->|"メタデータのみ記録"| Local
  Queue <--> Session
  Backoff <--> Local
  Popup <-->|"設定変更・ログ閲覧"| Local
```

## セキュリティ警告および免責事項

> [!WARNING]
> **非公式プロジェクト — すべて自己責任でご利用ください**
>
> - **Google とは無関係**: `auto_gemi_task` は非公式の独立オープンソースプロジェクトであり、Google とは一切提携・推奨・後援関係にありません。
> - **現状有姿（AS IS）・無保証**: 本ソフトウェアは現状有姿（"AS IS"）で提供され、商品性・特定目的適合性・非侵害性を含む明示または黙示のいかなる保証も行いません。
> - **免責**: 本拡張機能の使用または誤用によって生じた損害、意図しないツール・コマンド実行、データ損失、プロンプトインジェクションによる副作用、セキュリティ事故、アカウント制限等について、**作者は一切の責任・賠償義務を負いません**。
> - **運用上の注意**: 確認カードの自動承認は人間による目視確認をバイパスします。必ず管理・隔離された環境において自己責任で運用し、重要操作はキーワードブロックリストで保護してください。

## インストール方法（Chrome 拡張機能）

### 方法 1: GitHub Releases の ZIP から導入する（推奨）

1. [GitHub Releases](https://github.com/minetan1229/auto_gemi_task/releases) から最新の `auto_gemi_task-v*.zip` をダウンロードします。
2. ZIP ファイルを任意のフォルダに展開します。
3. Chrome（または Edge / Brave 等の Chromium 系ブラウザ）で `chrome://extensions` を開きます。
4. 右上の **デベロッパー モード** をオンにします。
5. **パッケージ化されていない拡張機能を読み込む** をクリックし、`manifest.json` が入っている展開先フォルダを選択します。

### 方法 2: ソースコードからビルドする

```bash
git clone https://github.com/minetan1229/auto_gemi_task.git
cd auto_gemi_task
npm ci
npm run build
```

その後 `chrome://extensions` でデベロッパーモードを有効にし、生成された `dist/` フォルダを読み込んでください。

### ヒント: Chrome のメモリセーバーから `gemini.google.com` を除外する

自動巡回で開いたバックグラウンドタブが Chrome のメモリセーバーによって破棄されるのを防ぐため、以下の設定を推奨します（拡張機能側でも `autoDiscardable: false` を設定しています）。

1. `chrome://settings/performance` を開きます。
2. **次のサイトを常にアクティブにする** で **追加** をクリックします。
3. `gemini.google.com` を追加して保存します。

## 開発・検証コマンド

| コマンド | 内容 |
| :--- | :--- |
| `npm run typecheck` | TypeScript 厳格型検査（`tsc --noEmit`） |
| `npm run lint` | Biome チェックおよびゼロコメント検証 |
| `npm run test` | Vitest による単体・DOM テスト実行 |
| `npm run test:coverage` | V8 カバレッジ計測付きテスト実行 |
| `npm run check:locales` | 8 言語ロケールおよび manifest キー検証 |
| `npm run build` | `dist/` への MV3 ビルド |
| `npm run pack` | `dist/` から配布用 `auto_gemi_task-v*.zip` を生成 |
| `npm run icons` | `assets/logo.png` からアイコン PNG（`16/32/48/128`）を再生成 |
| `npm run badges` | `assets/badges/` にカバレッジ SVG バッジを再生成 |

## 謝辞およびライセンス

`auto_gemi_task` は以下の MIT ライセンスプロジェクトから着想を得ています。

- [myh333777/gemini-auto-allow-userscript](https://github.com/myh333777/gemini-auto-allow-userscript)（MIT License）
- Greasyfork `Gemini Spark MCP Auto Allow (#593120)`（MIT License）

本プロジェクトは [MIT License](./LICENSE) の下で公開されています。
