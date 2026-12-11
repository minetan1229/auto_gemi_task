# Engineering Rules & Subagent Playbook

## Tech Stack
- TypeScript (`strict: true`), `esbuild`, `Vitest` (`jsdom` + `@vitest/coverage-v8`), `Biome`.
- All custom scripts live in `tools/` and return exit code `0` on success, non-zero on failure.

## Layer Boundaries (KISS × SOLID)
- `src/domain/`: Pure TypeScript only. Importing `chrome`, `window`, or `document` is strictly forbidden.
- `src/adapters/`: Thin, single-responsibility wrappers around DOM and Chrome APIs.
- `src/background/`, `src/content/`, `src/popup/`: Composition roots wiring `domain` and `adapters`.
- Zero comments (`//`, `/* */`) in `src/`, `tests/`, and `tools/`. Express intent via types, function decomposition, and naming.
- No stubs, dummy values, or `TODO`s. Unsupported inputs must throw explicit typed errors.

## Verification Gates (Run Before Every Commit)
- Typecheck: `npm run typecheck` (`tsc --noEmit`)
- Lint/Format: `npm run lint` (`biome check .`)
- Unit & DOM Tests: `npm test` (`vitest run`)
- Coverage & Badges: `npm run test:coverage && node tools/generate-coverage-badges.mjs`
- Locale Parity: `node tools/check-locales.mjs`
- Build & Package: `node tools/build.mjs && node tools/pack-extension.mjs`

## Subagent Parallelization & Worktree Protocol
To maximize throughput without merge conflicts, the main agent must assign **strictly disjoint file ownership** to each subagent in its own `git worktree`:

1. **Branch & Worktree Naming**:
   - Create isolated worktrees via `git worktree add ../wt-<task> -b feat/<task>`.
   - Delete worktrees immediately after main-agent audit & merge (`git worktree remove ../wt-<task>`).
2. **Parallelizable Work Units (Disjoint Paths)**:
   - **Unit A (Domain Locales)**: `src/domain/locales/*.ts` + `tests/domain/locales.test.ts`
   - **Unit B (Approval Matcher)**: `src/domain/approvalMatcher.ts` + `tests/domain/approvalMatcher.test.ts`
   - **Unit C (Patrol Policy)**: `src/domain/patrolPolicy.ts` + `tests/domain/patrolPolicy.test.ts`
   - **Unit D (DOM Adapters)**: `src/adapters/{domScanner,domClicker,stuckInputFlusher,heartbeat}.ts` + `tests/adapters/`
   - **Unit E (Chrome Adapters & SW)**: `src/adapters/{storageAdapter,tabAdapter}.ts` + `src/background/serviceWorker.ts`
   - **Unit F (UI `_locales` & Popup)**: `public/_locales/*/messages.json` + `src/popup/*`
   - **Unit G (Docs & CI)**: `.github/workflows/ci.yml` + `README.md`
3. **Subagent Handoff Contract**:
   - Every subagent must follow TDD (write failing tests first, lock expectations, implement, pass checks).
   - Return only: changed file list, exact command outputs + exit codes, and `git diff --stat`.
   - The main agent audits every diff (checking zero-comment rule, no relaxed assertions, no boundary violations), runs full integration checks, commits with `Why`, and cleans up worktrees.
