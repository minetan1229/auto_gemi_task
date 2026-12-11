# Engineering Rules & Gemini Task Subagent Playbook

## Tech Stack (Environment-Agnostic)
- TypeScript (`strict: true`), `@types/chrome`, `esbuild`, `Vitest` (`jsdom` + `@vitest/coverage-v8`), `Biome`.
- Pure-JS Node devDependencies for `tools/` (no native binaries or OS-specific CLI): e.g., `jimp` (or `pngjs`) for `tools/generate-icons.mjs` and `fflate` (or `archiver`) for `tools/pack-extension.mjs`.
- `esbuild` bundle formats: `src/content/index.ts` MUST be bundled as `format: 'iife'` (MV3 content scripts cannot use bare ESM imports); `src/background/serviceWorker.ts` matches `manifest.json` `"background": { "type": "module" }`.
- `vitest.config.ts` MUST configure `coverage: { reporter: ['text', 'json-summary'] }`.
- `.gitignore` MUST exclude `node_modules/`, `dist/`, `coverage/`, `*.zip`, `.worktrees/`. Track generated badges only under `assets/badges/`.

## Layer Boundaries & Mechanical Enforcement (KISS × SOLID)
- `src/domain/`: Pure TypeScript only. Importing `chrome`, `window`, or `document` is strictly forbidden.
- **DI Contract for Parallelism**: `src/domain/types.ts` defines `LocaleRuleSet`, storage/tab port interfaces, and message unions. `approvalMatcher` accepts `LocaleRuleSet[]` as a parameter (zero static import of `src/domain/locales/*`) so Unit A/B/C compile and test independently.
- **Zero-Comment Mechanical Gate**: `tools/check-no-comments.mjs` uses the TypeScript Compiler API (`ts.createScanner`) to fail on any `SingleLineCommentTrivia` or `MultiLineCommentTrivia` in `src/`, `tests/`, and `tools/` (excluding `#!` shebangs in `tools/*.mjs`). Wire it into `npm run lint`.
- No stubs, dummy values, or `TODO`s. Unsupported inputs must throw explicit typed errors.
- Contract files `<= 150` lines (`src/domain/types.ts`, `package.json`, `public/manifest.json`) may be read in full to avoid missing keys/types; use `rg` for all larger files.

## Verification Gates
- `npm run typecheck` (`tsc --noEmit`)
- `npm run lint` (`biome check . && node tools/check-no-comments.mjs`)
- `npm test` (`vitest run`)
- `npm run test:coverage && node tools/generate-coverage-badges.mjs`
- `node tools/check-locales.mjs`
- `node tools/build.mjs && node tools/pack-extension.mjs`

## Gemini Task Subagent Protocol (Parallel + Worktree Isolation)
Subagents run asynchronously in parallel, do NOT share parent chat history, and cannot spawn nested subagents.

1. **Initial Commit & Worktree Lifecycle**:
   - Phase 0 MUST create an initial commit on `main` before any `git worktree add`.
   - Use `node tools/worktree-setup.mjs <unit>` to create `.worktrees/<unit>` on branch `feat/<unit>` and symlink `node_modules` from the main workspace so `npm test` / `lint` run instantaneously.
   - Teardown after audit & merge (or failure): `git worktree remove --force .worktrees/<unit> && git branch -D feat/<unit> && git worktree prune`.
2. **Self-Contained Subagent Prompt (Mandatory Fields)**:
   - Every subagent prompt must specify: (a) `.worktrees/<unit>` path & branch, (b) strictly owned file paths (modifying outside owned paths is forbidden), (c) `.agents/` sections to check, (d) Red -> Green TDD requirement (report both failing-test and passing-test exit codes), and (e) exact verification commands.
3. **Disjoint Parallel Work Units (All Units Include Tests)**:
   - **Unit A (Domain Locales)**: `src/domain/locales/*.ts` + `tests/domain/locales.test.ts`
   - **Unit B (Approval Matcher)**: `src/domain/approvalMatcher.ts` + `tests/domain/approvalMatcher.test.ts`
   - **Unit C (Patrol Policy)**: `src/domain/patrolPolicy.ts` + `tests/domain/patrolPolicy.test.ts`
   - **Unit D (DOM Adapters)**: `src/adapters/{domScanner,domClicker,stuckInputFlusher,heartbeat}.ts` + `tests/adapters/dom*.test.ts`
   - **Unit E (Chrome Adapters & SW)**: `src/adapters/{storageAdapter,tabAdapter}.ts` + `src/background/serviceWorker.ts` + `tests/adapters/chrome*.test.ts` + `tests/background/serviceWorker.test.ts`
   - **Unit F (UI `_locales` & Popup)**: `public/_locales/*/messages.json` + `src/popup/*` + `tests/popup/popup.test.ts`
   - **Unit G (CI & English README)**: `.github/workflows/ci.yml` + `README.md`
4. **Main Agent Audit Checklist**:
   - Never poll subagents manually; wait for completion wakeups.
   - Verify `git diff --stat` touches only owned files, `npm run lint` (including zero-comment scanner) passes, test assertions were not relaxed, and full integration tests pass before committing with `Why`.
