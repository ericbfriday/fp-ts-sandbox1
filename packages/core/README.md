# @friday-friday/core

The Result core of the `@friday-friday/*` suite: a plain-data `Result`, tagged errors with a
structural guard, dual combinators, boundary triage for unknown throws, and the `/async`,
`/gen` and `/wire` subpaths — the primitives every framework adapter in the suite builds its
error channel on (RFC-0001).

<!-- llms - `@friday-friday/core` — Result (`{ ok: true, value } | { ok: false, error }`), tagged errors, the fixed-vocabulary factories (`NotFound`, `Conflict`, `Forbidden`, `Unauthenticated`, `Timeout`, `NetworkError`, `DbUnavailable`; every prop optional, ADR-0005; schema owns `ValidationFailure`; `taggedError` rejects a fixed-tag factory with a required or retyped prop at compile time), pipe/flow, dual combinators (`map`, `andThen`, `orElse`, `tap`, `matchTag`, `all`), boundary triage (`trySync(fn, opts)` on the root entry, `tryAsync(fn, opts)` on `/async`; opts = `{ catch, rethrow?, signal? }`), `toPanic` (the one idempotent defect conversion every lane uses), `isPanic` (structural Panic guard that works across copies of core). Subpaths: `/async` (`retry`, `timeout` -> Err(Timeout) with core root's `Timeout` (import it from `@friday-friday/core`; `/async` does not export it), `mapAsync`/`andThenAsync`/`orElseAsync`, `allAsync`, `mapConcurrent`), `/gen` (do-notation via `$()` + `gen`/`genAsync`), `/wire` (`sanitize`, `toProblem` RFC 9457 body (default statuses from the factories' tags, plus `NetworkError` 502, `DbUnavailable` 503, `Timeout` 504), `fromWire` parse-back, `toDefect` fixed `InternalDefect` envelope, `PROBLEM_CONTENT_TYPE`; rules in docs/decisions/2026-11-17-core-wire-subpath.md). -->

## Try it

```ts
import { err, map, match, NotFound, ok, pipe, type Result } from "@friday-friday/core"

const names = new Map([["u1", "Ada"]])

const findName = (id: string): Result<string, NotFound> => {
  const name = names.get(id)
  return name === undefined ? err(NotFound({ resource: "user", id })) : ok(name)
}

const greet = (id: string) =>
  pipe(
    findName(id),
    map((name) => `Hello, ${name}`) // runs on the Ok path only; an Err passes through untouched
  )

greet("u1") // { ok: true, value: "Hello, Ada" } — the Ok path
greet("u2") // { ok: false, error: NotFound({ resource: "user", id: "u2" }) } — the Err path

const line = match(greet("u2"), {
  ok: (greeting) => greeting, // greeting: string — inferred from the Result
  err: (e) => `no ${e.resource ?? "user"}: ${e.id}` // e: NotFound
})
line // "no user: u2" — both paths are data; nothing threw
```

Both paths are plain data from the first line: a `greet` result can be `JSON.stringify`d,
`structuredClone`d, or sent through a React Server Component payload, and `match` consumes both
without a `catch` in sight. (Snippets below are one tutorial: each block shows only the imports
new to it, and the whole README typechecks as one module — `pnpm run docs:check <file>` locally,
`pnpm test` in CI via `tooling/gates/test/doc-snippets.test.ts`.)

## Install

`pnpm add @friday-friday/core`

No runtime dependencies and no peer dependencies (`packages/core/package.json`). Every adapter
package lists core as a peer, so an app installs it once and all adapters share that copy
(ADR-0006); the adapter READMEs name what else to add.

## Compatibility

Facts copied from `packages/core/package.json`, the CI typecheck matrix (CONTRIBUTING.md), and
`.size-limit.json`:

| fact                 | value                                                                                                                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| runtime dependencies | none                                                                                                                                                       |
| peer dependencies    | none                                                                                                                                                       |
| engines              | node `>=24`                                                                                                                                                |
| module format        | ESM only (`"type": "module"`, no CommonJS build)                                                                                                           |
| side effects         | none (`"sideEffects": false`; dual combinators — data-first and data-last are call forms of one export — carry `/*#__PURE__*/`, so unused ones tree-shake) |
| TypeScript           | ^7.0.2 locally; CI typechecks against 6.0 / 7.0 / 7.1-beta                                                                                                 |
| entries              | `.`, `/async`, `/gen`, `/wire`                                                                                                                             |

Measured sizes (2026-12-12, `pnpm run build && pnpm run size`, min+gzip against the budgets in
`.size-limit.json`):

| entry                             | measured | budget |
| --------------------------------- | -------- | ------ |
| `{ ok, err, map, andThen, pipe }` | 455 B    | 600 B  |
| full root entry                   | 1.2 kB   | 3 kB   |
| `/async`                          | 1.42 kB  | 3 kB   |
| `/gen`                            | 602 B    | 3 kB   |
| `/wire`                           | 1.54 kB  | 1.6 kB |

## Result

A `Result<T, E>` is exactly `{ ok: true, value: T } | { ok: false, error: E }` — interfaces with
`out` variance, no classes, no prototypes (RFC-0001 §1). `E` defaults to `never`; error unions
grow by `|` only, through `andThen` / `orElse`. Narrow on the boolean discriminant:

```ts
import { isResult } from "@friday-friday/core"

const read = (saved: Result<number, string>): string => {
  if (saved.ok) {
    return `have ${saved.value}` // saved.value: number — narrow on `ok`
  }
  return saved.error // "quota exceeded"
}

const saved = err("quota exceeded")

structuredClone(saved) // { ok: false, error: "quota exceeded" } — plain data, clone-identical
JSON.parse(JSON.stringify(saved)) // { ok: false, error: "quota exceeded" } — JSON-identical

isResult(JSON.parse(JSON.stringify(saved))) // true — structural guard for either shape
isResult([true, 1]) // false — arrays, null, { ok: "x" } are not Results
```

Because nothing in the shape is a class, a Result comes back identical after
`JSON.parse(JSON.stringify(r))` and `structuredClone(r)` — property-tested for every public
constructor and combinator output in `packages/core/test/wire.test.ts` (fast-check); surviving
RSC payloads, `"use cache"` and tRPC transformers is the RFC-0001 §1 / IDEA §4.1 design contract
the plain-data shape follows, not a test in this repo. There is no `Option` (IDEA §4.7):
lift `T | null | undefined` with `fromNullable(x, () => NotFound(...))`.

## Tagged errors

Expected failures are plain objects with a literal `_tag`, built by a factory that also carries
a structural guard — never `instanceof`, which breaks across duplicate copies of a module (the
trap Better Auth and TanStack Form both document; IDEA §4.2):

```ts
import { type ErrorFactory, taggedError } from "@friday-friday/core"

export const PaymentDeclined: ErrorFactory<"PaymentDeclined", { reason: string }> = taggedError("PaymentDeclined")<
  { reason: string }
>()
export type PaymentDeclined = ReturnType<typeof PaymentDeclined>

const declined = PaymentDeclined({ reason: "insufficient_funds", message: "card declined" })
declined // { _tag: "PaymentDeclined", reason: "insufficient_funds", message: "card declined" }

PaymentDeclined.is(declined) // true — the structural guard: checks _tag, nothing more
PaymentDeclined.is(JSON.parse(JSON.stringify(declined))) // true — survives the wire; instanceof cannot
PaymentDeclined.is({ _tag: "PaymentDeclined" }) // true
PaymentDeclined.is({ _tag: "Timeout" }) // false
```

- Declare app tags with the factory + `ReturnType` twin above; the factory owns `_tag`, so a
  `_tag` smuggled in through props is a type error and is overwritten at runtime (#60).
- `cause` is kept on the object server-side but is not part of the public type; `/wire` strips
  it before any boundary (RFC-0001 §5).
- `taggedError`'s types reject a fixed tag with a required or retyped prop, naming the prop
  (#92). The one fixed tag with a required prop, `ValidationFailure`, cannot be built without
  it: a factory built with no props type (`taggedError("ValidationFailure")()`) requires
  `issues` — an omitted or empty props type is swapped for the tag's required props (#123). A
  package extending a fixed tag adds optional props of core's types only.
- Dispatch with `matchTag` — one handler per `_tag`, exhaustive by construction; a wire-decoded
  tag with no own handler is a `Panic` (#60). Prefer the data-last form in `pipe`: on a data-first
  call whose input is an `err`-initialized const, control-flow narrowing keeps the argument
  `Err<E>` at the call site, so `T` has no inference source and the `ok` handler's parameter falls
  back to `unknown` — control-flow narrowing, not a compiler bug (DEVELOPER.md; `declare const`
  inputs and ok-initialized consts are clean):

```ts
import { type Forbidden, matchTag } from "@friday-friday/core"

type NameError = NotFound | Forbidden

const page: Result<number, NameError> = err(NotFound({ resource: "page", id: "7" }))

const view = pipe(
  page,
  matchTag({
    ok: (n: number) => `page ${n}`,
    NotFound: (e: NotFound) => `no such ${e.resource}`,
    Forbidden: (e: Forbidden) => `needs ${e.required ?? "permission"}`
  })
)
view // "no such page"
```

## Errors

The fixed vocabulary (ADR-0005): core owns one factory per tag, exported from the root — except
`ValidationFailure`, owned by `@friday-friday/schema` (import it from there). A fixed tag
guarantees only `_tag` and an optional `message`; every other prop is optional — schema's
`issues` is the one required prop — so narrowing through any package's `.is()` stays sound for
errors built in process. The `/wire` default statuses are the adapters' fallbacks (RFC-0001 §6):

| tag                 | props                                      | `/wire` default status | owner                                                           |
| ------------------- | ------------------------------------------ | ---------------------- | --------------------------------------------------------------- |
| `NotFound`          | `resource?`, `id?`                         | 404                    | core                                                            |
| `Conflict`          | `field?`, `constraint?`                    | 409                    | core                                                            |
| `Forbidden`         | `required?`                                | 403                    | core                                                            |
| `Unauthenticated`   | —                                          | 401                    | core                                                            |
| `Timeout`           | `ms?` (produced by `/async`'s `timeout()`) | 504                    | core                                                            |
| `NetworkError`      | `reason?`                                  | 502                    | core                                                            |
| `DbUnavailable`     | —                                          | 503                    | core (`@friday-friday/db` produces it from connection failures) |
| `ValidationFailure` | `issues` (required)                        | 422                    | `@friday-friday/schema`                                         |
| `InternalDefect`    | fixed-text `message`, optional `digest`    | 500                    | core `/wire` — the wire-only defect envelope, never in `E`      |

Infrastructure tags (`Timeout`, `NetworkError`, `DbUnavailable`) cross the wire as tag + status
only — their text and props come from drivers and sockets — unless `safeProps` names a key
(ADR-0005, see `/wire` below). Errors rebuilt from the wire carry untrusted JSON: read their
props as hints (ADR-0005).

## Defects and triage

A defect is a throw nobody mapped — a bug. It is never a value: no third union member. Every
lane (sync combinators, `/async`, `/gen`) converts one way, through the idempotent `toPanic`:
a foreign throw or rejection becomes `Panic` with the original as `cause`; an existing `Panic`
passes through as the same instance, even one from another copy of core (ADR-0006's
registered-symbol brand — recognize it with `isPanic`, never `instanceof Panic`). A `Panic`'s
message is short (capped at 200 chars) and never prints the thrown value's data; the full value
stays on `.cause`.

Triage at a boundary is explicit (RFC-0001 §3): `rethrow` runs first, for framework sentinels
(Next.js `redirect()` / `notFound()` are control flow, not errors — adapters pre-bind it, e.g.
`@friday-friday/next`'s `tryAsync` calls `unstable_rethrow` first). Then `catch` maps the cause
to a domain error. `catch` returning `undefined` means "defect": rethrow.

```ts
import { isPanic, trySync } from "@friday-friday/core"

const JsonBad: ErrorFactory<"JsonBad", {}> = taggedError("JsonBad")()
type JsonBad = ReturnType<typeof JsonBad>

const parse = (s: string): Result<unknown, JsonBad> =>
  trySync(() => JSON.parse(s), { catch: (cause) => JsonBad({ message: String(cause) }) })

parse("{\"a\":1}") // { ok: true, value: { a: 1 } }
parse("{oops") // { ok: false, error: { _tag: "JsonBad", message: <what JSON.parse threw> } }

const caught: unknown = (() => {
  try {
    return trySync(() => {
      throw new TypeError("a bug, not an expected error")
    }, { catch: () => undefined }) // catch returning undefined = defect: trySync rethrows it
  } catch (cause) {
    return cause
  }
})()
isPanic(caught) // true — a Panic; the TypeError is on .cause
```

## API

One line per export — enough to choose, not to use; detail lives in TSDoc and the tests. Every
combinator is dual: callable data-first (`map(r, f)`) or data-last (`map(f)`, for `pipe`),
dispatched on `arguments.length`, never type sniffing (IDEA §4.5):

```ts
import { flow, mapErr } from "@friday-friday/core"

const step: Result<number, "overflow"> = ok(2)

map(step, (n) => n * 100) // Ok(200) — data-first: the Result is the first argument
pipe(step, map((n) => n * 100)) // Ok(200) — data-last: identical result, made for pipe

const failed: Result<number, "overflow"> = err("overflow")

const described = pipe(
  failed,
  map((n: number) => n + 1), // skipped — map runs on the Ok path only
  mapErr((e) => `got: ${e}`)
)
described // { ok: false, error: "got: overflow" }

flow((s: string) => s.trim(), (s) => s.toLowerCase())("  Ada ") // "ada"
```

The `(n: number)` annotation above is load-bearing: `failed` is an `err`-initialized const, so
control-flow narrowing leaves it `Err<"overflow">` at the call and the unannotated callback's
parameter comes out `unknown` (the same narrowing as the `matchTag` trap above).

`pipe` threads a value through up to 16 functions, `flow` composes up to 12 — explicit
overloads, never recursive types (the no-HKTs line: everything is monomorphic over `Result`,
IDEA §4.6, Design Report §3.4).

### Sync surface — `@friday-friday/core`

| export                             | what it does                                                            | reach for it when                                                                             |
| ---------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `ok(v)` / `err(e)`                 | build the two plain-data members                                        | always; `isResult(u)` guards either shape on untrusted input                                  |
| `map(r, f)`                        | transform the `Ok` value                                                | the next step cannot fail; if it can, `andThen`                                               |
| `mapErr(r, f)`                     | transform the `Err` error                                               | re-shaping `E` without recovering; recovery is `orElse`                                       |
| `andThen(r, f)`                    | chain a fallible step (`f` returns a `Result`)                          | sequencing; error unions grow by `\|`                                                         |
| `orElse(r, f)`                     | recover: `Err` becomes another `Result`                                 | fallback paths — a default record, a retry decision                                           |
| `tap(r, f)` / `tapErr(r, f)`       | observe for side effects                                                | logging/metrics; the same object comes back                                                   |
| `unwrapOr(r, d)`                   | the value or a fallback                                                 | you need a plain `T` at the edge and have a default                                           |
| `match(r, { ok, err })`            | consume both paths                                                      | `E` is not tagged                                                                             |
| `matchTag(r, { ok, Tag… })`        | one handler per `_tag`                                                  | `E` is a tagged union; a runtime tag with no own handler is a `Panic`                         |
| `fromNullable(x, onNone)`          | lift `T \| null \| undefined`, error built lazily                       | standing in for the `Option` type core does not have                                          |
| `all(rs)`                          | collect a tuple of Results                                              | all-or-first-`Err` in input order (same object); `all([])` is `Ok([])`                        |
| `partition(rs)`                    | split into `[values, errors]`                                           | you want both sides, not the first failure                                                    |
| `trySync(fn, { catch, rethrow? })` | sync boundary triage                                                    | wrapping a throwing sync API (see Defects and triage)                                         |
| `taggedError(tag)`                 | factory for app/adapter tags                                            | a tag outside the fixed vocabulary                                                            |
| `NotFound` … `DbUnavailable`       | the seven fixed-vocabulary factories                                    | the failure matches the Errors table                                                          |
| `toThrowable(e)`                   | a real `Error`: `name` = `_tag`, the tagged error as `data`, no `cause` | Error Boundaries and logging stacks (#53: React dev would serialize a `cause` to the browser) |
| `Panic` / `isPanic` / `toPanic`    | the defect class, its structural guard, the idempotent conversion       | triaging throws in your own adapter or bridge seam                                            |

### `/async` — `Promise<Result>` (a.k.a. `AsyncResult`)

Inputs accept `Result | Promise<Result>`; everything returns a promise of a Result. An expected
failure resolves as `Err`; a rejection is a defect (`Panic`) — or a framework sentinel rethrown
by `tryAsync`'s `rethrow`. Cancellation-capable helpers take `{ signal }` and forward it into
your callbacks so underlying work can observe it (docs/decisions/2026-11-16-async-signal-handling.md).

| export                                                                   | what it does                       | reach for it when                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mapAsync` / `andThenAsync` / `orElseAsync` / `tapAsync` / `tapErrAsync` | async twins of the sync duals      | callbacks may be async; they cancel nothing themselves — bind your `signal` in the closure                                                                                                                                                                                                                             |
| `allAsync(thunks, { signal }?)`                                          | run thunks concurrently            | a known list of async calls; first `Err` in input order; the signal reaches each thunk                                                                                                                                                                                                                                 |
| `mapConcurrent(inputs, mapper, { limit, signal? })`                      | map with at most `limit` in flight | N inputs through a bounded worker pool; after an `Err` it runs to completion (documented choice), after a defect it launches nothing new; the signal is the mapper's 3rd arg                                                                                                                                           |
| `retry(fn, { times, delay?, while?, signal? })`                          | retry `Err` values, never defects  | transient failures: `times` = retries after the first attempt (total = `times` + 1); `delay: "exponential"` = 250 ms · 2^attempt; `while` filters retryable `Err`s; aborting mid-retry returns the last `Err` (the domain error that got you there), but aborting before any attempt has settled is a defect (`Panic`) |
| `timeout(fn, ms, { signal }?)`                                           | bound a thunk by time              | slow calls: timeout → `Err(Timeout({ ms }))`; a user-signal abort is a defect; the combined signal is forwarded into the thunk                                                                                                                                                                                         |
| `tryAsync(fn, { catch, rethrow?, signal? })`                             | async boundary triage              | wrapping a throwing or rejecting API; the signal is forwarded into `fn`                                                                                                                                                                                                                                                |

### `/gen` — do-notation

`gen` / `genAsync` drive a generator whose `yield* $(result)` unwraps `Ok` values and
short-circuits on the first `Err` (the same envelope object comes back). Results stay pure data
because the `$()` wrapper carries the iteration — a `[Symbol.iterator]` on Result itself would
break JSON-cleanliness (Design Report §3.5). Inference: a body's error type comes from its
`yield* $(…)` arguments and nothing else, at any number of steps (one; two from the same source;
three with different errors infer the union), and a body with no `yield*` infers
`Result<T, never>`. The trap: `$`'s `E` is inferred from the argument's declared type, and `ok()`
is declared to return `Ok<T>` — so one `yield* $(ok(1))` anywhere (first, last, or between
real-error steps) turns the whole body's result into `Result<T, unknown>`; same for `genAsync`
(`packages/core/src/index.ts`). A value that cannot fail does not need `yield*` at all. When a
step stays, both annotation forms fix it: the generator's return type
(`Generator<Err<E>, T, unknown>` / `AsyncGenerator<Err<E>, T, unknown>`) or explicit type
arguments (`gen<Err<E>, T>(…)` — then a body returning the wrong `T` is a TS2345 at the call).
Probed identical on TS 6.0.3 and 7.0.2; U on 7.1. Limits: `$()` iterators are one-shot; on the
`Err` path the body's `finally` does NOT run (gen short-circuits without `iterator.return()`) —
keep finally-worthy work in `tryAsync` / `retry`; and prefer plain `async`/`await` with early
returns below ~4 steps (stack traces and inference cost less).

```ts
import { type Err } from "@friday-friday/core"
import { $, gen } from "@friday-friday/core/gen"

const findUser = (id: string): Result<string, NotFound> =>
  id === "1" ? ok("Ada") : err(NotFound({ resource: "user", id }))

const displayName = (id: string): Result<string, NotFound> =>
  gen(function*(): Generator<Err<NotFound>, string, unknown> {
    const name = yield* $(findUser(id))
    return `user ${name}`
  })

displayName("1") // { ok: true, value: "user Ada" }
displayName("2") // { ok: false, error: NotFound({ resource: "user", id: "2" }) } — first Err short-circuits
```

### `/wire` — the envelope at HTTP boundaries

The seam every adapter crosses (RFC-0001 §5–§6, docs/decisions/2026-11-17-core-wire-subpath.md):
four functions and a constant; nothing here throws, and every output deep-equals its own
`JSON.parse(JSON.stringify(x))` and `structuredClone(x)`.

```ts
import { NetworkError, Timeout } from "@friday-friday/core"
import { fromWire, sanitize, toDefect, toProblem } from "@friday-friday/core/wire"

const clean = sanitize(NotFound({ resource: "user", id: "1", message: "gone", cause: new Error("db down") }))
clean // { _tag: "NotFound", resource: "user", id: "1", message: "gone" } — cause never crosses

const infra = sanitize(NetworkError({ reason: "ECONNREFUSED 10.0.0.5:5432" }))
infra // { _tag: "NetworkError" } — infrastructure tags cross as the tag alone (ADR-0005)

const problem = toProblem(NotFound({ resource: "user", id: "1", message: "gone" }))
problem // { type: "https://friday-friday.dev/errors/not-found", title: "Not Found",
//         status: 404, detail: "gone", tag: "NotFound", resource: "user", id: "1" }

const timedOut = toProblem(Timeout({ ms: 500 }), undefined, { safeProps: ["ms"] })
timedOut // { ..., status: 504, tag: "Timeout", ms: 500 } — safeProps lets only named keys through

const back = fromWire(problem)
back // { _tag: "NotFound", message: "gone", resource: "user", id: "1" } — the client's copy

const reported: Array<unknown> = []
const defect = toDefect(new Error("boom"), (cause) => {
  reported.push(cause)
}, "req-7f3a")
defect // { _tag: "InternalDefect", message: "Internal server error", digest: "req-7f3a" }
reported.length // 1 — the original cause went to the reporter, never to the client
```

- `sanitize(e, { safeProps }?)` — the JSON-safe projection: `_tag`, a string `message` and plain
  props survive; a `Date` becomes an ISO string (the one class instance that survives); `cause`
  (at every depth), functions, symbols, bigint, `undefined`, non-finite numbers, other class
  instances, cycles and anything deeper than 32 levels are dropped. The infrastructure tags
  (`NetworkError`, `DbUnavailable`, `Timeout` — the default statuses above 500) keep `_tag` plus
  only the props `safeProps` names (`message` only when named); every other tag keeps its
  JSON-safe props, narrowed to `_tag`, `message` and named props when `safeProps` is given. An
  `InternalDefect` carries only its fixed text and `digest` by construction.
- `toProblem(e, status?, { strict?, safeProps?, report? }?)` — the RFC 9457 body: an explicit
  status number wins, else the caller's map, else the default table in Errors (`strict: true`
  drops that fallback — a tag missing from the map, or a non-error status, is masked as
  `InternalDefect`); a tag that resolves to no status is a defect — the fixed `InternalDefect`
  body, the original handed to `report`. Send with `PROBLEM_CONTENT_TYPE`.
- `fromWire(body)` — parse-back: a problem body or a sanitized error becomes the tagged error
  again (`detail` → `message`); a tag-less body falls back to the inverse status table (404 →
  `NotFound`, 403 → `Forbidden`, 401 → `Unauthenticated`, 409 → `Conflict`, 422 →
  `ValidationFailure`, 500 → `InternalDefect`; 502/503/504 are not attributed); `undefined` when
  nothing attributes it. `toProblem(fromWire(p), p.status)` deep-equals `p` for every body the
  module built (pass the same `safeProps` for an infrastructure tag).
- `toDefect(cause, report?, digest?)` — the one defect envelope, fixed text, nothing from the
  cause; `digest` is your correlation id.

## When not to use this

- You want to throw instead of returning failures. `try`/`catch` is fine for code whose callers
  have no recovery to express; core pays off when failures must cross a boundary as data —
  form state, loaders, retry policies, HTTP statuses.
- You want a full effect system: fibers, Layers, dependency injection, resource management.
  That is Effect; this suite ships `@friday-friday/effect` as a bridge, not a runtime.
- You want a class-based Result with instance methods. That is neverthrow;
  `tooling/codemods/neverthrow-imports.mjs` rewrites its imports to core and flags
  method calls for review.
- You need HKT-style abstraction over many container types (the typeclass machinery that comes
  with it). Core is deliberately monomorphic over `Result` — that is what keeps hover text
  readable and TS2589 away (IDEA §4.6). For many containers, use fp-ts or Effect.
- You want an `Option` type. IDEA §4.7: use `T | undefined` plus `fromNullable`.
- You want general collections or pattern matching beyond `matchTag`. IDEA §9 defers those to
  Remeda, es-toolkit and ts-pattern.
- You want framework glue. Core ships none: the Next.js, Hono, tRPC, TanStack, Better Auth,
  HTTP, DB, env, otel and Effect adapters are separate `@friday-friday/*` packages, and
  validation belongs to `@friday-friday/schema`.

## Traps absorbed

- `ok: boolean` as the discriminant: cheapest narrowing (`if (r.ok)`), smallest JSON, and no
  clash with `status` fields in adapter code (Design Report §3.1).
- No classes or prototypes on Results or errors: class-based Results lose their prototype across
  the wire, and `instanceof` fails across duplicate module copies — the hazard Better Auth and
  TanStack Form both document (Design Report §3.2, IDEA §4.2, ADR-0006's `isPanic` brand).
- Defects are thrown, not a third union member: a third state would force every consumer,
  adapter and wire format to handle it (Design Report §3.3).
- `pipe`/`flow` as explicit overloads (16/12), no HKT encodings: fewer TS2589 failures and
  readable hover text (Design Report §3.4).
- `/gen`'s `$()` wrapper keeps Results JSON-clean (Design Report §3.5).
- `toThrowable` builds its `Error` without a `cause`, because React's dev Flight serializer
  sends any `cause` on a thrown Error to the browser (#53, RFC-0001 §2).

## Further

GLOSSARY.md (vocabulary law) · docs/spec/rfc-0001-core.md (the normative core spec) ·
docs/adr/0005-core-owns-the-fixed-vocabulary.md · docs/adr/0006-suite-packages-are-peer-dependencies.md ·
docs/decisions/2026-11-16-async-signal-handling.md (signal semantics on `/async`) ·
docs/decisions/2026-11-17-core-wire-subpath.md (the `/wire` rules) · DEVELOPER.md (TS 7.0.2
quirks) · docs/recipes/ (framework pairings) · examples/next-app (a full feature on Result) ·
README.md (suite map and commands).
