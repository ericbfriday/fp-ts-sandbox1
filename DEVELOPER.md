# DEVELOPER.md — working in this repo

How the codebase is organized, why it looks the way it does, and how to work on it without fighting the tools.

## The driving philosophy

1. **The adapters are the product.** Result libraries already exist (byethrow, better-result, unthrown, Effect 4). What none of them does is absorb the _framework-boundary traps_ — Next.js sentinel throws, TanStack Query's throw-to-error contract, Better Auth's mixed throw-and-tuple API, tRPC's error channel, Hono's status inference. Every design decision serves that.
2. **Plain data survives every boundary.** Results are `{ ok: true, value } | { ok: false, error }` — no classes, no prototypes, no symbols on instances. They come back identical after `JSON.stringify`, `structuredClone`, RSC payloads, `"use cache"` and tRPC transformers. Tagged errors are plain objects with a `_tag` and a structural `.is()` guard, because `instanceof` breaks across duplicate module copies (Better Auth and TanStack Form both document this).
3. **Defects are thrown, not values.** A third union member forces every consumer, adapter and wire format to handle three states. Unexpected throws become `Panic` (original as `cause`) and adapters sanitize them into `InternalDefect` at the edge.
4. **No HKTs, ever.** Everything is monomorphic over `Result`. That is what keeps hover text readable and TS2589 away. `pipe`/`flow` are explicit overloads (16/12), never recursive types.
5. **Triage at boundaries.** `tryAsync(fn, { catch, rethrow })`: the `catch` maps an unknown throw to a domain error, or returns `undefined` = defect = rethrow. Framework sentinels (Next.js `redirect()`/`notFound()`) are rethrown FIRST via pre-bound `rethrow` functions — they are control flow, not errors.
6. **Signals flow down.** Cancellation-capable helpers take `{ signal }` and FORWARD it into user callbacks so underlying work can observe cancellation. Pure combinators don't (nothing to cancel); callers bind their signal in the closure.
7. **Zero vendor dependencies.** Validation is Standard Schema types-only. Zod/Valibot/ArkType appear in devDependencies of tests as fixtures, never in runtime imports.
8. **Enforce by lint, not by hope.** TypeScript doesn't force Result consumption; the local ESLint plugin does. See `tooling/eslint-plugin`.
9. **Explicit over clever.** Dual dispatch is `arguments.length`, not type sniffing. Casts exist only at guarded AST/wire boundaries, each with a scoped disable comment and a reason.

Locked decisions: `IDEA.md` §4. To change one, write a note in `docs/decisions/` first (see `2026-11-16-async-signal-handling.md` for the format).

## Layout

```
packages/core    @friday-friday/core — sync surface + /async + /gen + /wire subpaths
packages/schema  @friday-friday/schema — Standard Schema → Result
packages/next    @friday-friday/next — Next.js adapter (react-server/default/client conditions)
packages/...     Phase 2+: query, better-auth, http, otel, hono, trpc, tanstack-start, effect, db, env
tooling/eslint-plugin  @friday-friday/eslint-plugin — the four custom rules (ADR-0003; `no-try-around-redirect` is scope-based, the rest type-aware)
examples/next-app      live proof of the Next.js adapter (issue #9)
docs/            plan (living), spec (RFC-0001), adr/, decisions/, agents/, research
```

Boundary rules: `core` imports nothing; `schema` imports only `core`; adapters import `core` (+ `schema`) and their framework peers, never each other. Core and schema are peer dependencies, so an app has one copy of each; recognise a defect with `isPanic`, never `instanceof Panic`, because a second copy of core fails `instanceof` (ADR-0006).

## Commands

All via pnpm at the root (see also `README.md`):

- `pnpm run ci` — the full local gate: lint, typecheck (TS 7 only), test, size, smoke, source smoke (`smoke:source`), publish gate (`pack:check`), example build. CI alone adds the TypeScript 6.0/7.1-beta legs, the peer-floor job, and the non-blocking hono 5 and Bun/Deno jobs. **Run this before pushing.** Not `pnpm ci`: in pnpm 12 that is the built-in clean install and never runs the script.
- `pnpm run pack:check` — publish gate (#65): packs every `packages/*` package into a temp dir and runs publint `--strict` + attw `--profile esm-only` on the tarball, and checks the packed manifest (no `@friday-friday/source`, no `workspace:`, `repository.directory`, every imported package declared). Needs `pnpm run build`. Never publishes.
- `pnpm run smoke:bun` — every package's dist smoke under Bun (`tooling/gates` `runtime-smoke.ts`; skips `@friday-friday/next`, which is Node-only, #119). Needs `pnpm run build`; not in `pnpm run ci`. The workflow's `runtime-matrix` job runs it, non-blocking (#119).
- `pnpm run smoke:deno` — the same under Deno (`deno run -A`).
- `pnpm run smoke:example` — start the built example app on a free loopback port and exercise it over HTTP (`tooling/gates` `example-smoke.ts`): the documented routes plus the profile form's server action called the way the browser calls it; the server's process group is stopped afterwards and the port must be free again (#119). SIGTERM and SIGINT are handled: a signal mid-run stops the server and the gate exits 1; a signal that lands after the run has finished lets that run's exit code stand. Killing the gate itself with SIGKILL cannot run that cleanup and leaves the app's server running (it sits in its own process group by design): find it on the port the gate printed (`lsof -nP -iTCP:<port> -sTCP:LISTEN`) and stop that process group. Needs `pnpm run build` and `pnpm run build:examples`; not in `pnpm run ci`. The workflow's `example-app` job runs it, non-blocking (#119).
- `pnpm run docs:check [<file>…]` — typecheck every README ```ts block (one module per README) and every TSDoc `@example` (`tooling/gates/src/doc-snippets.ts`); the same check over the whole tree runs inside `pnpm test`
- `pnpm run docs:coverage [<file>…]` — every export of every `packages/*` and `tooling/*` workspace has a doc comment (`tooling/gates/src/doc-coverage.ts`); the same check runs inside `pnpm test`, so an undocumented export fails CI
- `pnpm test` — Vitest runtime + `--typecheck` type tests; `pnpm test <file>` filters
- `pnpm --filter "@friday-friday/<pkg>" exec tsc --noEmit -p tsconfig.json` — per-package check

## Testing conventions

- Runtime tests: `<pkg>/test/<area>.test.ts`. Type tests: `<pkg>/test/<area>.test-d.ts`. Assert on the call itself (`expectTypeOf(f(x)).toEqualTypeOf<X>()`), or use the **annotated-const pattern** — a bare `const r: Expected = actual`, with no `expectTypeOf` on `r` — where a union (a Promise-wrapped one, say) makes `toEqualTypeOf` awkward; there the assignment is the real inference check. Never annotate and then `expectTypeOf(r)…` (the annotation makes `r` an `Expected`), and declare inputs (`declare const r: Result<number, "a">`) rather than assigning them: `const r: Result<number, "a"> = err("a")` narrows `r` to `Err<"a">` (CONTRIBUTING.md, #61).
- Property laws (fast-check) for combinator math; wire contracts (`JSON.parse(JSON.stringify(x))` + `structuredClone`) for every public output; `fc.asyncProperty` for async predicates.
- Framework APIs are mocked with sentinel-accurate fakes (see `packages/next/test/next.test.ts`'s `vi.mock("next/navigation")`).

## Known TS 7.x quirks (re-checked 2026-12-12, #115; workarounds stay until 7.1 stable)

Re-check method (2026-12-12): minimal reproducers without the workarounds, compiled with the installed 7.0.2 and with throwaway `pnpm add -D -w typescript@npm:typescript@7.1.0-beta` / `7.1.1-rc` swaps exactly like CI. 7.1 stable had not shipped: `latest` = 7.0.2, `rc` = 7.1.1-rc (published 2026-12-04; the RC post announces stable "in the next two weeks"). On 7.1.1-rc, `pnpm run check`, `test:types` and `test` all pass, and the type budget measures 3879 instantiations (+0.1% vs 3877, the value `tooling/type-budget/budget.json` recorded for `7.1.0-beta` at that re-check, ceiling 4652 — the beta tag's counts move by under 1% between runs and its entry has since been re-measured; only ceilings are enforced). The CI typecheck matrix stays on the `7.1.0-beta` tag until stable ships; move it to the stable tag in the same PR that re-checks these workarounds.

Status was probed on 7.0.2, 7.1.0-beta and 7.1.1-rc. What to do today, per quirk:

- **`gen` / `genAsync` inference is not a quirk** (corrected 2026-12-12 — this bullet used to say multi-step bodies need the generator return-type annotation). A body's error type comes from its `yield* $(…)` arguments and nothing else, at any number of steps; a body with no `yield*` infers `Result<T, never>`. The one trap: `ok()` is declared to return `Ok<T>`, so `yield* $(ok(1))` leaves `$`'s `E` with nothing to infer and turns the whole result into `Result<T, unknown>`, wherever that step sits. A value that cannot fail needs no `yield*`; if the step must stay, annotate the generator's return type (`Generator<Err<E>, T, unknown>`) or the type arguments (`gen<Err<E>, T>`). Identical on 7.0.2, 6.0.3 and 7.1.0-beta (probed 2026-12-12; `packages/core/test/gen.test-d.ts` pins it) — nothing to re-check at stable. 7.1.1-rc was not probed with the corrected cases — U.
- **A data-first `matchTag` on an `err`-initialized const loses `T` — control-flow narrowing, not a compiler bug.** `const nf: Result<number, E> = err(...)` stays narrowed to `Err<E>`, so `T` has no source and falls back to `unknown` (TS2345 on the handlers); `declare const` inputs and ok-initialized consts are clean. Identical on all three versions, so it will not change at 7.1 stable. Route tagged-dispatch runtime tests through `pipe` / data-last forms; data-first typing is covered in `*.test-d.ts`. (The old wording — "root tsc mis-resolves `T`", "vitest's typecheck disagrees" — was wrong: vitest `--typecheck` never read the runtime test files.)
- **`all()` overloads stay.** The original "const type parameters mangle element unions" report (fda81cd, #61) was assignment narrowing of the inputs, not the type parameter: literal arrays infer correctly on all three versions, and `[never, never]` appears only from narrowed inputs. The variadic-tuple constraint plus the generic-array overload keep a second purpose — rejecting `Array<T>` ("no match at position 0"). The overloads are the only item whose original trigger is gone; whether the two signatures can be consolidated without losing that rejection is the one thing worth probing at the stable re-check.
- **Textually identical conditional types from different declarations can be unrelated on 7.1 pre-releases.** Absent on 7.0.2. On 7.1.0-beta a generic or annotated-return conditional fails with TS2719 ("Two different types with this name exist, but they are unrelated": `T` distributed vs non-distributed). On 7.1.1-rc TS2719 is gone, but a generic implementation still cannot satisfy the conditional return (`(T & {}) | null` vs the distributed conditional). Declare each conditional once as a shared alias and reference it from every site, and keep the implementation's return type concrete (see `packages/query`'s `QueryFnReturn` and `toQueryFn`). Re-check at stable.
- **The expect-type `toEqualTypeOf` brand probe on Promise-wrapped unions could not be reproduced** on any of the three versions (vitest 5.1.0: 8/8 probe assertions behave). The annotated-const pattern stays anyway — it is cheap and the assignment is a real inference check (see Testing conventions) — but it is no longer a workaround for a known compiler bug.
- **TS2589 is not theoretical:** `respond`'s status-literal return types degraded generic inference for LATER declarations in the same file (observed in `packages/hono`'s first test draft; not re-probed on 2026-12-12 — U). The report's guidance is load-bearing — per-concern sub-apps, and declare heavy-inference helpers before instantiation-heavy ones.

## Lint directives (both tools run)

- oxlint rules: `// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- reason` (several ids on one line, comma-separated)
- ESLint rules: `// eslint-disable-next-line @friday-friday/must-use-result -- reason`
- A `disable-next-line` comment covers exactly the next line, so two stacked ones cannot both reach the code: the lower tool's rule is silenced, the upper tool's still fires, and when ESLint's is the upper one it also reports that directive as unused. A line that needs one of each takes the `oxlint-disable-next-line` above it and a `// eslint-disable-line <rule>` at its end — only for a statement dprint keeps on one line, since a wrapped one carries the comment to its last line (oxlint 1.93.0, ESLint 10.15.0 — measured 2026-12-15).
- ESLint does not read `oxlint-` directives, and fails an `eslint-disable-next-line` that names a rule it does not have or does not need; oxlint honors either prefix for its own rules and silently ignores an id it does not know, so a mistyped `oxlint-disable-next-line` does nothing (same versions — measured 2026-12-14).
- `tooling/gates/test/lint-directives.test.ts` runs both linters on a probe and fails `pnpm test` when one of them changes.
- `no-unsafe-type-assertion` reports at the EXPRESSION START of multi-line statements — put the disable directly above the statement's first line, not above the cast token.
- A type-aware verdict on a file no `tsconfig.json` covers depends on what else is linted: oxlint gives such a file the types that other uncovered files' imports bring, so `pnpm run lint` can disagree between a clean checkout and a developer's tree. Measured 2026-12-15 (oxlint 1.93.0): `no-unnecessary-boolean-literal-compare` fires on the codemod's `import.meta.main === true` only when `packages/db/capture/prisma7/` is installed and its probe script is in the same run — bisected to `@types/pg@8.23.1` in that nested store (`pg` → `@types/pg` → `@types/node` makes `import.meta.main` a `boolean`) — while the codemod linted by itself passes. That one file was rewritten to agree in both states; for any other, compare `oxlint <file>` alone with the whole-repo run before trusting either. One type program shared by every uncovered file is the reading that fits, not read from oxlint's source — `U`.

## Supply-chain policy

- Vendor devDependencies: pin to an exact version, and one at least 24 h old. The window is a gate since 2026-12-15: `pnpm-workspace.yaml` sets `minimumReleaseAge: 1440`, so pnpm refuses to resolve a younger version. Measured on pnpm 12.21.0: `CI=true pnpm add -D -w typescript@7.2.0-dev.20261215.1`, published 7.5 h earlier, exits 1 ("within the minimumReleaseAge cutoff") and writes nothing; with no setting configured, the same add passed and appended eight `minimumReleaseAgeExclude` entries. The gate holds where a version enters the lockfile (`pnpm add`, an update). A version already in the lockfile is not re-checked at install — `pnpm install --frozen-lockfile` passes with one younger than the window inside — so a re-pin on a package's publication day waits a day, or names the package in `minimumReleaseAgeExclude` with a dated reason. A range does not fail under the gate: pnpm resolves the newest version at least 24 h old, and so moves to a newer one the day it passes the window. Measured the same day with vite, 8.4.4 published 4.8 h earlier: `vite@~8.4.3` resolved 8.4.3; the same range under a 60-minute window resolved 8.4.4; `vite@~8.4.4`, whose only match was too young, exited 1. The typecheck matrix's specs are exact versions for that reason: each run re-resolves them, and an exact version stays where it was pinned until someone moves it.
- Peers that a package imports at runtime (better-auth, @opentelemetry/api, hono) must appear in that package's `.size-limit.json` entry as `ignore` — the report's adapter budget is "≤ 2 kB excluding peers".

### Tooling updates (#149)

Every Monday, a maintainer checks the root and workspace manifests with `pnpm outdated` and `pnpm -r outdated`, then compares the root `packageManager` pin with the latest stable pnpm release. Keep Dependabot security updates enabled and triage advisories immediately. Leave weekly Dependabot version PRs off. Most of these upgrades need individual compatibility checks, and a frozen install alone cannot verify release age.

Group patch-only updates to `@arethetypeswrong/cli`, `es-module-lexer`, `fast-check` and `arktype` in one weekly PR if they require no code changes. Keep exact pins exact and update both ArkType fixtures together. Split out any patch that changes behavior. Review minors and majors one tool per PR, including 0.x minor releases. Give dprint and pnpm their own PRs even for patches.

- **dprint** — Run `pnpm exec dprint check` first. Review plugin changes and isolate any mechanical reformat in a separate commit.
- **es-module-lexer and @arethetypeswrong/cli** — Run `pnpm run build` then `pnpm run pack:check`. Investigate new findings against the packed files before changing the gate.
- **fast-check** — Run the law tests with `pnpm test`. Preserve the properties and record the seed and path for any counterexample.
- **arktype** — Run `pnpm test packages/schema packages/env` and `pnpm run check` to verify Standard Schema behavior and inference in both fixtures.
- **pnpm** — Update the exact `packageManager` pin, inspect lockfile changes and repeat the release-age probes above in a disposable checkout. Record the tested version and results here.

For every update, check release dates against the 24-hour rule above, review the manifest and lockfile diff, then run `pnpm install --frozen-lockfile` and `pnpm run ci`. Require green blocking CI and human review before merging. If an upgrade stalls, record the blocker and a retry condition in a tracking issue.

## Report-vs-reality errata (verified against vendored sources)

- No hono version ships `sValidator` (checked 4.13.18/4.13.19 + 5.0.0-rc.1 exports maps) — `sv` in `@friday-friday/hono` builds on hono `validator` + Standard Schema directly.
- better-auth `databaseHooks.*.before` is `Promise<boolean | void | { data }>` — the runner checks `=== false` and `"data" in result` only; there is no `abort` field (verified in better-call/better-auth 1.7.25 sources).
- tRPC brands its middleware marker (`"middlewareMarker" & { __brand }`), so a structural middleware result type cannot be expressed outside tRPC's own types — `resultMiddleware` asserts at one boundary and the runtime contract is proven by wire tests through the real fetch adapter.

## Adding a package

1. `packages/<name>/package.json` — `@friday-friday/<name>`, core (+schema) as **peers** `workspace:^` plus devDeps `workspace:*`, never `dependencies` (ADR-0006; `tooling/gates` checks it), framework vendors as **peers** with conservative ranges (lower bound = oldest CI-matrix version), vendors as devDeps for fixtures. Add `repository` (with `directory`) and `publishConfig.exports` = `exports` without the `@friday-friday/source` condition (pnpm uses it on pack; `tooling/gates` checks both).
2. `tsconfig.json` extending `../../tsconfig.base.json`, `tsdown.config.ts` (see `packages/core`), `test/` suite, size-limit entry (≤ 2 kB adapters) in `.size-limit.json`.
3. Wire docs: README table row + plan checkbox. Root `tsconfig.json`/vitest globs pick everything else up automatically.
4. Peer caveat: some frameworks (next@16.4) ship no `exports` map, so their dist cannot import them under plain Node. The smoke stubs just those modules with an in-thread resolve hook (`module.registerHooks`; see `packages/next/test/smoke.mjs`) and keeps everything else real; cover runtime behavior in vitest + an example app.
