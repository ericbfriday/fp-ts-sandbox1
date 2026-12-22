# @friday-friday/fp-ts-sandbox1

Functional-light TypeScript suite: a plain-object `Result` core with thin, framework-boundary-correct adapters. **The adapters are the product** — one Result shape and one error vocabulary, correct at every framework boundary (Design Report, `docs/`).

## Requirements

- Node 24 (LTS), see `.nvmrc`
- pnpm 12 (pinned via `packageManager`; enable with `corepack enable`)

## Packages

| Package                                                                         | Status         | What it does                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@friday-friday/core`](packages/core)                                          | ✅ implemented | Plain-object Result, tagged errors, the fixed-vocabulary factories (ADR-0005, enforced by `taggedError`'s types), dual combinators, pipe/flow, boundary triage; subpaths `/async`, `/gen` (do-notation), `/wire` (RFC 9457 envelope)                |
| [`@friday-friday/schema`](packages/schema)                                      | ✅ implemented | Standard Schema → Result: parse/parseAsync, field/form flatteners, phantom brands, JSON Schema                                                                                                                                                      |
| [`@friday-friday/next`](packages/next)                                          | ✅ implemented | Next.js adapter: sentinel-safe triage (unstable_rethrow), useActionState actions, loaders, problem+json toResponse, client-thrown boundary                                                                                                          |
| [`@friday-friday/query`](packages/query)                                        | ✅ implemented | TanStack Query adapter: `toQueryFn` (Err throws the tagged error so `query.error === E`), `retryUnless`, `resultQueryOptions`                                                                                                                       |
| [`@friday-friday/better-auth`](packages/better-auth)                            | ✅ implemented | Better Auth adapter: `authCall`/`fromAuthTuple`/`requireSession`/`requireRole`/`beforeDbHook`; one `AuthError` vocabulary on core's fixed tags, structural `isAPIError` triage                                                                      |
| [`@friday-friday/http`](packages/http)                                          | ✅ implemented | HTTP client: `fetchResult` with Standard Schema decode, RFC 9457 problem+json parsing, tagged-error reconstruction; transport errors are core's `NetworkError` / `Timeout`                                                                          |
| [`@friday-friday/otel`](packages/otel)                                          | ✅ implemented | OpenTelemetry spans: `traced`/`tracedSync` mark Err as ERROR with `friday_friday.error.tag` (no exception records); defects recorded as exceptions                                                                                                  |
| [`@friday-friday/hono`](packages/hono)                                          | ✅ implemented | Hono adapter: `respond` with status-literal unions (`hc` inference proven), RFC 9457 `problem()`, `sv` Standard-Schema validation, `onErrorHandler`                                                                                                 |
| [`@friday-friday/trpc`](packages/trpc)                                          | ✅ implemented | tRPC v11 dual channel: `resultMiddleware` error-channel throws with mapped codes (`resultResolver` for procedures with `.output()`), `errorFormatter({ report })` → `data.friday_friday` (core `/wire`), data channel: plain procedures, `fromTRPC` |
| [`@friday-friday/tanstack-start`](packages/tanstack-start)                      | ✅ implemented | TanStack Start/Router: `resultHandler` (in-handler validation, #6428 workaround), `loaderResult` (notFound/redirect sentinel mapping), `toFormErrors`                                                                                               |
| [`@friday-friday/db`](packages/db)                                              | ✅ implemented | DB error mappers: SQLSTATE / P-codes → core's fixed tags (`Conflict`, `NotFound`, `DbUnavailable`) + FK/not-null tags, zero vendor imports                                                                                                          |
| [`@friday-friday/env`](packages/env)                                            | ✅ implemented | `parseEnv`: Standard Schema over `process.env`/`import.meta.env`; ValidationFailure field errors, no throw at import time (a defect throws `Panic`)                                                                                                 |
| [`@friday-friday/effect`](packages/effect)                                      | ✅ implemented | Effect bridge: `fromExit` (Fail -> Err, Die/Interrupt -> Panic), `runResult` (failures as data), `toEffect`; stable modules only                                                                                                                    |
| [`tooling/codemods`](tooling/codemods) + [`docs/recipes`](docs/recipes/orpc.md) | ✅ implemented | neverthrow import rewriter (internal; flags method calls for REVIEW) + oRPC v2 pairing recipe                                                                                                                                                       |
| [`tooling/eslint-plugin`](tooling/eslint-plugin)                                | ✅ implemented | must-use-result, no-try-around-redirect, no-instanceof-tagged-error, no-inferred-required-error-props (enforced repo-wide; publish-ready, peers `eslint` + `typescript-eslint`)                                                                     |

## Documentation map

- `IDEA.md` — project brief and locked design decisions (§4)
- `docs/plan/IMPLEMENTATION_PLAN.md` — **living plan**: verified evidence baseline, phase status, deferred/accepted-limitations register
- `docs/spec/rfc-0001-core.md` — core spec (Result shape, error taxonomy, wire envelope, problem+json)
- `docs/adr/` — architecture decisions (workspaces, tsdown, linter strategy, test/CI stack, fixed vocabulary, core/schema as peers)
- `docs/decisions/` — dated amendment notes (e.g. /async signal handling)
- `docs/agents/` — issue-tracker, triage-label and domain-doc conventions
- `docs/documentation-guidelines.md` — how we document the suite (READMEs, TSDoc, examples, agent surface)
- `packages/*/README.md` — one README per package (business card plus one tutorial); `tooling/gates/README.md`, `tooling/codemods/README.md`, `tooling/type-budget/README.md`, `tooling/eslint-plugin/README.md`
- `llms.txt` — the suite summary for LLM agents at the repo root; its `## Packages` list is generated from the READMEs (`pnpm run docs:llms`)
- `docs/` research reports — authoritative source material (Design Report wins conflicts)

## Scripts

- `pnpm check`: type-check the whole workspace with `tsc` (TS 7; CI also runs TS 6.0 and 7.1-beta)
- `pnpm lint`: type-aware `oxlint`, then the local ESLint rules (`tooling/eslint-plugin`, enforced repo-wide), then `dprint check` (ADR-0003)
- `pnpm lint-fix`: `oxlint --fix` + `dprint fmt`
- `pnpm test`: Vitest runtime tests plus `*.test-d.ts` type tests (`--typecheck`); `pnpm test:types` runs only the type tests
- `pnpm build`: tsdown build of every `packages/*` (ESM + `.d.ts`, ADR-0002)
- `pnpm size`: build, then size-limit budgets (ADR-0004)
- `pnpm run smoke`: run built `dist` output under plain Node (every package; next's smoke stubs `next/*`, which ships no `exports` map, and checks `/client` refuses to load under `react-server`)
- `pnpm run smoke:source`: import every package entry from `src` under plain Node 24 with `--conditions=@friday-friday/source` and compare its exports with `dist` (needs `pnpm run build`; next is excluded, see ADR-0002)
- `pnpm run pack:check`: pack every package into a temp dir and run publint `--strict` and attw `--profile esm-only` on each tarball; the packed manifest must carry no `@friday-friday/source` condition and a `repository.directory` (needs `pnpm run build`; never publishes)
- `pnpm run docs:check`: typecheck every ```ts block of the READMEs (one module per README) and every TSDoc `@example`; `pnpm run docs:coverage`: list every export without a doc comment. Both also run inside `pnpm test`
- `pnpm run smoke:bun` / `pnpm run smoke:deno`: the dist smoke under Bun and under Deno (CI runs both in a non-blocking job)
- `pnpm run smoke:example`: start the built example app on a free loopback port and exercise it over HTTP — the documented routes plus the profile form's server action called the way the browser calls it (needs `pnpm run build` and `pnpm run build:examples`; CI runs it in a non-blocking job, #119)
- `pnpm run ci`: run the local gates before pushing: lint, typecheck (TS 7 only), test, size, smoke, source smoke, publish gate, example build. CI adds the TypeScript 6.0 and 7.1-beta legs, the peer-floor job, and the non-blocking hono 5 job and Bun/Deno smokes. Spell it `pnpm run ci`: in pnpm 12 a bare `pnpm ci` is the built-in clean install and never runs this script

## Status

Phases 1–5 complete: core, schema, next, examples/next-app (#9), query, better-auth, http, otel, hono, trpc, tanstack-start, db, env, effect, codemods, oRPC recipe. Every package has a README and a doc comment on every export, checked by the doc gates in `tooling/gates`. Living status: `docs/plan/IMPLEMENTATION_PLAN.md`. 0.x — nothing is published to npm.
