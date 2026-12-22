# @friday-friday/schema

Standard Schema validation as data: `parse`/`parseAsync` run any Standard Schema V1 vendor (Zod, Valibot, ArkType, hand-rolled) and return `Result<T, ValidationFailure>` — a failed check is an `Err` with structured `{ message, path }` issues, never a vendor throw, and every adapter in the suite speaks this one error shape.

<!-- llms - `@friday-friday/schema` — Standard Schema -> Result: `parse`/`parseAsync` -> `ValidationFailure` with structured issues, `toValidationFailure(issues)` (the one producer: each issue projected to `{ message, path }`), `toFieldErrors`/`toFormErrors`, phantom `branded`, `toJsonSchema`. Types-only vendoring of `@standard-schema/spec`. -->

## Try it

```ts
import { parse, toFieldErrors } from "@friday-friday/schema"
import { z } from "zod" // or valibot, arktype — any Standard Schema V1 implementation

const User = z.object({ id: z.string(), age: z.number() })

const good = parse(User, { id: "u1", age: 30 })
// good: Result<{ id: string; age: number }, ValidationFailure>
// -> Ok({ id: "u1", age: 30 })

const bad = parse(User, { id: 1, age: "not-a-number" })
// -> Err({ _tag: "ValidationFailure", issues: [
//      { message: <zod's message>, path: ["id"] },
//      { message: <zod's message>, path: ["age"] },
//    ]) — vendor extras (`input`, `expected`, path-segment `value`) are dropped. The vendor's
//        `message` is kept and may quote the received value — see Traps
if (!bad.ok) {
  Object.keys(toFieldErrors(bad.error)) // ["id", "age"] — dot-joined paths; root issues land under "_errors"
}
```

The `Err` is plain data — it survives `JSON.parse(JSON.stringify(r))` and `structuredClone(r)` unchanged, so it can cross a server boundary like any `Result` (RFC-0001 §5.2; tested). An async-validating schema (a `refine` that awaits) makes `parse` throw `Panic` telling you so — so does a vendor that answers a throwing check with a promise — call `parseAsync(schema, input)` instead, which awaits async vendors and works for sync schemas too.

## Install

```sh
pnpm add @friday-friday/schema @friday-friday/core zod
```

`zod` stands for whichever Standard Schema V1 vendor you already use — schema never imports a vendor at runtime (`@standard-schema/spec` is a types-only dependency), so the vendor stays your dependency, not a pinned peer.

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                  | range         | floor tested by CI                                     |
| --------------------- | ------------- | ------------------------------------------------------ |
| `@friday-friday/core` | `workspace:^` | workspace (ADR-0006: core is a peer, one copy per app) |

No vendor peer: any Standard Schema V1 implementation works. Zod ^4.6.7, Valibot ^1.5.0 and ArkType ^2.2.9 are dev-only test fixtures proving the absence of a runtime hard dependency; the CI peer-floor matrix has no row for this package because it has no vendor peer. `@standard-schema/spec` ^1.1.0 rides along as a types-only dependency (spec 1.1 adds `StandardTypedV1`/`StandardJSONSchemaV1`).

## Errors

| tag                 | props                                                   | `/wire` status                                      | owner                   |
| ------------------- | ------------------------------------------------------- | --------------------------------------------------- | ----------------------- |
| `ValidationFailure` | `issues` (required: `ReadonlyArray<{ message, path }>`) | 422 (RFC-0001 §6 default)                           | `@friday-friday/schema` |
| `Unsupported`       | `reason` (required)                                     | 500 as `InternalDefect` (unmapped tag, RFC-0001 §6) | `@friday-friday/schema` |

`Unsupported` is `toJsonSchema`'s error channel only. A fixed tag guarantees only `_tag` and an optional `message`; the one prop exempt from that rule in the whole vocabulary is `ValidationFailure`'s `issues`, which is required (RFC-0001 §2). `Unsupported` is a single-producer tag outside the fixed vocabulary, with a required `reason`. Defects never appear in `E`: a vendor `validate` that throws or rejects throws `Panic(cause)` (sync `parse` throws it, `parseAsync` rejects with it), and so does `parse` on a schema that validates asynchronously — use `parseAsync` for those. A sync-looking schema can still come back a Promise: a vendor may answer a throwing check with one (zod 4.6.7 does), `parse` names that possibility in its Panic and silences the refused native Promise's rejection, and `parseAsync` rejects with `Panic(cause)` carrying the original error (decision 2026-12-15).

## API

- `parse(schema, input)` — synchronous validation; `Ok(output)` with the vendor's inferred type, `Err(ValidationFailure)` on mismatch; throws `Panic` if the schema validates async (any thenable counts — a vendor may answer a throwing check with a plain native Promise, whose rejection `parse` silences before throwing; a `then`-overriding subclass, like a cross-realm Promise, is left alone) or the vendor throws; the original error arrives via `parseAsync` as `Panic(cause)`.
- `parseAsync(schema, input)` — the same, awaiting async vendors; works for sync schemas too and never throws synchronously.
- `toValidationFailure(issues)` — the one `ValidationFailure` producer: each issue (Standard Schema or wire-rebuilt, `IssueLike`) projected to exactly `{ message, path }`, idempotent; adapters (`hono` `sv`, tRPC `errorFormatter`) call it instead of re-declaring the shape.
- `toFieldErrors(failure)` — per-field message lists keyed by the dot-joined path; root issues keyed `"_errors"`; accepts failures rebuilt from the wire whose paths are missing or `null` (read as the root).
- `toFormErrors(failure)` — `toFieldErrors` plus an always-present `"_errors"` bucket (the `zod.flatten()`-style shape forms expect).
- `branded(schema, tag)` — validate, then stamp a phantom brand (`Brand<T, tag>`); type-level only, nothing added at runtime, wire contracts unaffected.
- `toJsonSchema(schema, io, target?)` — `StandardJSONSchemaV1` to a JSON Schema document (`"input"`/`"output"`, `draft-2020-12` default); a throwing converter is wrapped as `Err(Unsupported)`.
- `ValidationFailure` / `Unsupported` — the error factories; each name is also the error type via `ReturnType` (`ValidationFailureInstance` is the explicit alias).
- Types: `ValidationIssue` — one projected issue, `{ message, path }`, the only fields that ever cross a boundary.
- Type `IssueLike` — what `toValidationFailure` accepts: Standard Schema issues and reader-shaped wire issues (`path` maybe missing/`null`).
- Type `ValidationFailureLike` — what the flatteners accept: a `ValidationFailure` or one rebuilt from the wire.
- Type `Brand<T, B>` / `Branded<S, B>` — the phantom brand and the parser it stamps; `brand` is a type-only export (importing it as a value is a runtime `SyntaxError`, #32).
- Types `StandardSchemaV1` / `StandardJSONSchemaV1` — re-exported from the spec (types only) so adapters compose it without re-declaring the shape.

## When not to use this

- Vendor behavior stays vendor behavior: coercion, transforms, defaults and the vendors' own rich error objects are yours to configure; schema adds only the Result boundary and the projection.
- Need a vendor's "why" (`expected >= 1024`, a custom `refine` message)? The projection keeps the vendor-authored `message` verbatim, but adapters like `@friday-friday/env` deliberately discard it — run `parse` locally instead.
- Environment variables specifically: `@friday-friday/env` wraps this package with value-free messages and blank-as-unset.
- Client/server env-splitting UX: T3 Env (`@t3-oss/env-core`) owns it; `parseEnv` documents interop rather than competing.
- A vendor `validate` that throws is a defect, and defects are core's business: schema throws `Panic(cause)`; boundary triage (`trySync`/`tryAsync`) lives in `@friday-friday/core`, not here.
- Want the Result primitives themselves (`ok`, `err`, `pipe`, `match`)? They live in `@friday-friday/core`; no adapter or support package re-exports them (#44 decision 6).

## Traps absorbed

- No vendor hard dependency: `@standard-schema/spec` is types-only, so Zod/Valibot/ArkType can never appear in your bundle through this package (Design Report §5.7, §Key finding 3).
- A sync `parse` fed an async-validating schema must not misread a thenable as a value, and it never invokes a vendor's own `then`: any thenable (cross-realm included) throws `Panic` naming `parseAsync`. The one thing it does to a result it refuses is to silence the rejection of a native Promise (`instanceof Promise`) whose `then` is `Promise.prototype.then` — a `Promise` subclass that overrides `then`, like a cross-realm Promise, is left alone and its rejection stays unhandled (stated, not fixed; a Proxy wrapping a native Promise passes both checks, its `get` traps observing the read, and its
  rejection still surfaces unhandled). A vendor may answer a throwing check with a promise (zod 4.6.7 does, by re-running the check asynchronously), and the silenced rejection keeps that error from crashing the process behind the Panic's back — the error itself arrives through `parseAsync` as `Panic(cause)` (Design Report §5.7, decision 2026-12-15).
- Vendors attach the submitted input to their issues; the projection keeps only `{ message, path }`, so nothing validated echoes back — but the vendor-authored `message` is kept verbatim, and some vendors' defaults quote the received value, so choose messages accordingly for secret fields (Design Report §5.3, §5.7).
- Issue paths arrive as `PropertyKey | { key }` segments; they are normalized to `string | number` with symbols noted as `"[symbol]"`, and a missing/`null` path or a nullish segment is the root `[]` — an unknown location is reported against the form, never a guessed field (Design Report §5.7).
- A field named `constructor`, `toString` or `__proto__` must not read an inherited member as its bucket or reassign a prototype in the flatteners (#45).
- The spec says a JSON Schema converter "may throw if conversion is not supported" — the throw is wrapped as `Err(Unsupported)` (Design Report §5.7).
- One owner for `ValidationFailure` across the suite, so adapters cannot fork the shape and core's guards keep recognizing it (ADR-0005; #32, #45).
- Wire contract as a test invariant: every output (`ValidationFailure` included) deep-equals its own JSON round-trip and `structuredClone`, and re-projecting wire-rebuilt issues changes nothing — `toValidationFailure` is idempotent (RFC-0001 §5.2; tested).
- A vendor `validate` that returns `null`/`undefined` breaks the spec contract: that read fails as a defect (`Panic`), never a bare `TypeError`, and `toPanic` stays total even for a thrown revoked Proxy (#45 review; RFC-0001 §3; tested).

## Further

[../../GLOSSARY.md](../../GLOSSARY.md) · [RFC-0001](../../docs/spec/rfc-0001-core.md) §2 (error taxonomy), §6 (422 default) · [ADR-0005](../../docs/adr/0005-core-owns-the-fixed-vocabulary.md) (fixed vocabulary) · [ADR-0006](../../docs/adr/0006-suite-packages-are-peer-dependencies.md) (core as peer) · consumers: [`@friday-friday/env`](../env), [`@friday-friday/http`](../http), [`@friday-friday/next`](../next) (`action` validates with `parseAsync`), [`@friday-friday/hono`](../hono) (`sv`), [`@friday-friday/trpc`](../trpc) (`errorFormatter`), [`@friday-friday/tanstack-start`](../tanstack-start) (`resultHandler`) · end-to-end usage: [`../../examples/next-app`](../../examples/next-app)
