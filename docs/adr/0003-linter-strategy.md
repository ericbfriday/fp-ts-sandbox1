# ADR 0003 — Linter strategy: Oxlint base + local ESLint plugin for the three custom type-aware rules

Status: Accepted (POC in scaffold task #2) · Date: 2026-11-16

## Context

IDEA.md §2/§10.2: use "the same linter Effect uses"; evidence points to Oxlint type-aware via oxlint-tsgolint. IDEA.md also notes custom type-aware **JS plugins are not yet supported** in Oxlint, and the three custom rules (`must-use-result`, `no-try-around-redirect`, `no-instanceof-tagged-error`) are type-aware or AST-semantic. IDEA.md §8 forbids third-party neverthrow lint plugins (supply-chain incidents).

## Decision

1. Base lint: **Oxlint, type-aware** (`oxlint-tsgolint`), configured in **`.oxlintrc.json`** with `"options": { "typeAware": true }`. `oxlint.config.ts` also loads, but JSON keeps the `$schema` autocomplete and needs no TS loader; switch only if we adopt Oxlint JS plugins.
2. The three custom rules live in **our own** `tooling/eslint-plugin` (typescript-eslint flat config, type-aware) — written locally, never pulled from third parties. ESLint runs only these rules; Oxlint owns everything else. Wired into `pnpm run lint` now; rules land in #8.
3. Revisit when Oxlint JS plugins gain type information: then migrate the rules and drop ESLint.

### POC evidence (2026-11-16, Windows 11 x64, Node 24.19.0)

- `oxlint 1.93.0` + `oxlint-tsgolint 7.0.2007` (`@oxlint-tsgolint/win32-x64`): `--type-aware`, and `options.typeAware` in `.oxlintrc.json`, both reported `typescript/no-floating-promises` on a probe file. Built-in type-aware rules work on Windows.
- Oxlint's JS-plugin docs state: "Not supported yet: Lint rules that rely on TypeScript type-awareness." `must-use-result` needs the checker, and tsgolint has no rule that can be configured to mean "a `Result` value was discarded". **So the three rules cannot be Oxlint-native → ESLint fallback required.**
- `typescript-eslint` 8.72/8.73 peers `typescript >=4.8.4 <6.1.0`, because TS 7 has no classic JS compiler API. `tooling/eslint-plugin` therefore pins its own `typescript ~6.0.3`, while the repo builds on TS 7. `@typescript-eslint/no-floating-promises` fired on the same probe through `projectService`, which proves the type-aware ESLint path on TS 6.0.
- Re-test when TS 7.1 ships `typescript/sync`/`typescript/async`, or when typescript-eslint supports TS 7.

### Re-test (2026-12-12, #116; TS-quirk side in #115)

This is evidence recorded per the re-test instruction above — the decision is unchanged.

- Registry facts, re-verified with `npm view` / fetched docs on 2026-12-12: `typescript` dist-tags are `latest` 7.0.2, `beta` 7.1.0-beta (published 2026-10-20), `rc` 7.1.1-rc (published 2026-12-04) — **no stable 7.1 has shipped** (the RC post announces stable "in the next two weeks"). The 7.1 packages do ship the stable API entry points the POC was waiting for (`./sync`, `./async`, …) where 7.0.2 only exposes `./unstable/*`. `@typescript-eslint/eslint-plugin@8.75.0` (latest) still peers `typescript >=4.8.4 <6.1.0`. `oxlint@1.97.0` is the registry latest (repo pins `^1.93.0`); the Oxlint JS-plugins docs still list "Lint rules that rely on TypeScript type-awareness" under "Not supported yet", and JS plugins "are currently in alpha".
- The repo's pins are unchanged: root `typescript ^7.0.2`; `tooling/eslint-plugin` devDeps `typescript ~6.0.3` + `typescript-eslint` / `@typescript-eslint/utils` `~8.72.2`.
- typescript-eslint 8.73.0 added `projectService.EXPERIMENTAL_backend` — an experimental TS 7.1 native parser backend over IPC (PR #12803), tracked in typescript-eslint/typescript-eslint#10940 (open; its 2026-09-29 status update: "typescript-eslint's WIP TypeScript 7.1 support is looking more and more stable."). It is explicitly experimental, and the peer range still excludes TS 7.
- Experiment (throwaway swap, restored after): with the plugin's `typescript-eslint` / `@typescript-eslint/utils` / `@typescript-eslint/parser` bumped to 8.75.0 and its `typescript` to 7.1.1-rc, a RuleTester probe of the type-aware `must-use-result` cases could not even load — both the `typescript-eslint` meta-package and `@typescript-eslint/parser` throw at import under TS 7.1.1-rc: `Error: typescript-eslint does not support TS 7.0.` (pointing at the TS 7 side-by-side post and #10940), so `EXPERIMENTAL_backend: 'tsgo'` is unreachable in this version. Baseline before the swap: the plugin's own RuleTester suite is green (64/64) on 8.72.2 + TS 6.0.3.
- Conclusion: **the `typescript ~6.0.3` pin stays; the local ESLint plugin stays; there is nothing to migrate to today.** The first listed re-test trigger — TS 7.1 shipping `typescript/sync`/`typescript/async` — has fired, but typescript-eslint supporting TS 7 has not.
- Re-open when either trigger hits: (a) TS 7.1 stable ships AND typescript-eslint supports TS 7 through a non-experimental backend (peer range lifted); or (b) Oxlint JS plugins gain type-awareness (then migrate the three rules and drop ESLint, per Decision 3).

## Notes

- `must-use-result` flags discarded `Result`/`AsyncResult` expressions (TS does not force consumption).
- `must-use-result` sees through optional calls (`svc?.save()`) and short-circuits (`flag && save()`); `void` is the explicit discard.
- `must-use-result` also flags an un-awaited promise or thenable of a Result spelled without the `AsyncResult` alias (`Promise<Result<…>>`, an `async` function's return, `PromiseLike<Result<…>>`), so consumers are covered without `no-floating-promises` (#105, #44 decision 7). A promise of a non-Result is left to `no-floating-promises`. In this repo both rules fire on such a line.
- `no-try-around-redirect` flags sentinel calls (`redirect`/`permanentRedirect`/`notFound`/`forbidden`/`unauthorized` from `next/navigation`, and the suite's `orNotFound`/`orForbidden`/`orRedirect`; named, aliased or namespace imports) that run synchronously in a `try` block whose `catch` swallows. A catch is safe when a top-level statement, reached before anything that can leave the block, is `unstable_rethrow(e)` / `nextRethrow(e)` (the documented remedy) or `throw e` (the escape hatch). `try/finally`, the finalizer, the catch body and functions defined but not called in the try are not flagged (#54).
- `no-instanceof-tagged-error` flags `instanceof` against tagged-error factories, whatever the right-hand side's shape (`NotFound`, `Errors.NotFound`, an alias); use the structural `.is()`.
