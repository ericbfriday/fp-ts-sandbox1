# CONTRIBUTING.md

Thanks for contributing to `@friday-friday/*`. This repo has one rule above all others: **the adapters must be correct at every framework boundary** — read the philosophy in `DEVELOPER.md` first.

## How decisions get made

- Locked design decisions live in `IDEA.md` §4 (plain-data Results, tagged errors, thrown defects, no HKTs, no Option, Standard Schema only, signals flow down).
- Architecture decisions are recorded as ADRs in `docs/adr/` (one short file each: context → decision → consequences).
- Amendments to an accepted decision get a dated note in `docs/decisions/` — never a silent edit. See `2026-11-16-async-signal-handling.md` for the format.
- Trap-absorbing behavior must cite the research doc section it implements (commit message, PR body or ADR).

## Pull-request flow

1. Branch from `main`: `feat/<area>` or `fix/<area>`.
2. One package or concern per PR. Land it with tests — runtime behavior, `*.test-d.ts` type tests, property laws where math applies, wire contracts (`JSON` + `structuredClone` round-trip) for every public output.
3. Run `pnpm run ci` (lint + typecheck + test + size + smoke + source smoke + publish gate + example build) locally. Locally that typechecks on TS 7 only; CI runs the same gates plus a TS 6.0 / 7.0 / 7.1-beta typecheck matrix, the peer-floor job, and the non-blocking hono 5 and Bun/Deno jobs. (A bare `pnpm ci` is pnpm 12's built-in clean install and never runs the script.)
4. PR description: what, which spec/issue section is normative, size numbers for new dist output, deviations called out explicitly.
5. Reviews are two-axis (standards + spec) and findings are fixed before merge — expect the spec reviewer to quote your issue's acceptance criteria back at you.
6. Squash-merge to `main` (one commit per PR; the PR body's `Closes #N` closes the issue). The PR body carries the evidence.

## Code standards

- ESM-only, TypeScript 7, **erasable syntax only** (`no enum`, `namespace`, parameter properties). `isolatedDeclarations`-clean: explicit types on every export.
- Plain data over classes. Tagged errors via the `taggedError` factory with structural `.is()` — never `instanceof` (the lint rule enforces it).
- Dual combinators dispatch on `arguments.length`; separate named exports with `/*#__PURE__*/` so unused ones tree-shake. It belongs before the `dual(...)` call: before a function expression (`trySync`, `retry`) Rolldown ignores it and reports `[INVALID_ANNOTATION]`, so such exports carry none: the build fails on one Rolldown cannot use, and `pnpm test` fails on one that is not directly before a call or a `new` expression.
- Error unions grow by `|` only; `E` defaults to `never`.
- Every async helper that can cancel takes `{ signal }` and forwards it into user callbacks. Abort semantics are documented per function — see `packages/core/src/async.ts`.
- Boundary sanitation is non-negotiable: `cause` and non-JSON-safe props never cross a wire boundary.
- Framework vendors are peers (conservative ranges, lower bound = oldest tested version); vendors in tests are devDeps only. CI's `peer-floor` matrix runs each adapter against its lower bounds, and `tooling/gates` fails if a peer has no row or its row's version isn't the range's lower bound, or if a range uses `||`. A peer the type-budget fixtures resolve through the workspace root (`hono`, `@trpc/server`) also has its root devDependency pinned to the floor in that job (the row's `root_floor`), because a fixture program that mixes root@latest with adapter@floor types cannot typecheck. To widen a range, add the older version to the row and make it pass (#109).
- Suite packages are peers too: `@friday-friday/core` (and `@friday-friday/schema` where imported) under `peerDependencies` as `workspace:^` plus `devDependencies` as `workspace:*`, never `dependencies` (ADR-0006).
- Size budgets are hard: core fixture ≤ 600 B, full core ≤ 3 kB, adapters ≤ 2 kB of their own code, the eslint plugin 6 kB (`.size-limit.json`). Adapter and schema entries `ignore` `@friday-friday/core` (and adapters `@friday-friday/schema`) along with their framework peers, because an app installs core once and every adapter shares it (#44 decision 2, #62); core's own entries measure `/wire`, `/async` and `/gen`.
- The leaf packages `env` and `query` hold a tighter 1 kB of their own code, `db` 1.1 kB (raised 2026-12-15: two fixes brought it to 1027 B), as do `hono`, `trpc`, `tanstack-start`, `effect` and next's react-server root since their alias re-exports went (#64).
- The type-instantiation budget is hard too: `pnpm run check` fails when any fixture in `tooling/type-budget/fixture/` (`core-stress.ts`, `hono-stress.ts`, `trpc-stress.ts` — each measured as its instantiations minus its `-baseline.ts` twin) costs more than the ceiling recorded for that fixture and TypeScript in `tooling/type-budget/budget.json`. The fixtures import their vendors through the workspace root's node_modules, so the root devDependencies pin `hono`, `@trpc/server` and `zod` to exactly the version strings the adapter packages pin (`tooling/gates` fails if the pins drift) and the imports resolve through each vendor's real `exports` map; a CI job that swaps an adapter's vendor to another version must swap the root pin to the same one — the `peer-floor` rows' `root_floor` and the `hono-5` job both do; the `@friday-friday/*` mappings stay paths-substituted to measure package source. A change that raises one re-measures its `measured` and `ceiling` (≤ measured + 20%) and justifies it in the PR body (#117).
- Type tests assert on the call itself: `expectTypeOf(f(x)).toEqualTypeOf<X>()`. Never `const r: X = f(x); expectTypeOf(r)…`: the annotation makes `r` an `X`, so the test passes when `f` returns `any` or drops part of `E`. Declare inputs (`declare const r: Result<number, "a">`) rather than assigning them, because `const r: Result<number, "a"> = err("a")` narrows `r` to `Err<"a">`.
- When a cast is unavoidable (AST universes, phantom brands, wire decoding), guard it structurally and leave a scoped disable comment **with a reason**. Untouched assertions fail review.

## Issue triage

- `needs-triage` → maintainer evaluates; `needs-info` → waiting on reporter; `ready-for-agent` → fully specified, safe for an unattended agent; `ready-for-human` → needs a human; `wontfix` → closed with rationale.
- Agents: read `docs/agents/issue-tracker.md` for the GitHub workflow and `docs/plan/IMPLEMENTATION_PLAN.md` for what to pick up next.

## What we do NOT accept

- Vendor hard-dependencies in runtime code (Standard Schema types-only, fixtures in devDeps).
- HKT/typeclass machinery, an Option type, collections/pattern-matching re-implementations (defer to Remeda/es-toolkit/ts-pattern), effect runtimes in the core.
- Third-party neverthrow/Result lint plugins (supply-chain incidents — write rules in `tooling/eslint-plugin` instead).
- Publishing to npm from CI or without Eric's explicit go-ahead; secrets of any kind (public repo).
