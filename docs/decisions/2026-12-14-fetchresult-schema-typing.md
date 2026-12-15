# 2026-12-14 — `fetchResult`: let the schema drive `T` (`FetchOptions<T>`, `schema: StandardSchemaV1<unknown, T>`)

**Status: proposed (awaiting Eric).** A type-level change to a shipped export's shape
(`FetchOptions` becomes generic, `fetchResult` takes `FetchOptions<T>`); the register row asks for
this note first. The prototype lives in a scratch copy; nothing in the tree changes here.

## What was wrong (register row, "Found while documenting" 2026-12-12)

`FetchOptions.schema` is typed `unknown` and the decoded value is asserted as `T`, so the schema
is a runtime-only hint: the compiler cannot connect it to `T`. Measured at this commit
(2026-12-14, TypeScript 7.0.2 — the local `./node_modules/.bin/tsc` — probing via a deliberate
`const probe: 1 = value` mismatch, typechecking the source `packages/http/src/index.ts` with
`--ignoreConfig --noEmit --strict --skipLibCheck --module esnext --moduleResolution bundler
--target esnext`):

- `fetchResult(url, { schema: User })` — no explicit type argument — yields
  `Result<unknown, FetchError>`; the decoded body's type is thrown away;
- `fetchResult<{ id: string; name: string }>(url, { schema: User })` works, but only because the
  caller repeats the schema's output by hand (the README and `FetchOptions`' TSDoc both say to
  "keep them in step");
- `fetchResult<{ id: number }>(url, { schema: User })` — the type argument DISAGREEING with the
  schema's output — compiles unchecked, yielding `Result<{ id: number }, FetchError>`. The
  "unchecked assertion" the docs name is real.

The package is not published (its README says "Not on npm yet"; releases are deferred per
ADR-0001 and the register row), and no in-repo code consumes `fetchResult` outside `packages/http`;
in prose it appears twice more, in a doc comment of the example's route and in one line of the
query README (grep).

## What changes (the exact proposed signatures)

```ts
export interface FetchOptions<T = unknown> {
  readonly schema?: StandardSchemaV1<unknown, T>
  // signal, timeoutMs, retries unchanged
}
export function fetchResult<T>(url: string, opts?: FetchOptions<T>): AsyncResult<T, FetchError>
```

`StandardSchemaV1` comes from `@friday-friday/schema`'s existing types-only re-export — no new
dependency, and the same source every other adapter uses. The default `T = unknown` keeps plain
`FetchOptions` valid for existing non-generic uses. In the decode step, two of the four
assertions go — `opts.schema as never` (the schema is now a typed `StandardSchemaV1`) and
`decoded.value as T` (the decoded value is `T`) — and so does the explicit
`Result<unknown, ValidationFailure>` annotation on `decoded`: with that annotation kept, the
prototype does not compile (TS2322 at `return ok(decoded.value)`), because it pins the decoded
value to `unknown` however `parseAsync` was called. The two assertions that remain are the
contracts they always were: `json as T` in no-schema mode and `undefined as T` for 204/205
(RFC 9110: nothing to decode, before any schema runs).

## Measured (2026-12-14, TS 7.0.2, Vitest 5.1.0; zod 4.6.7 and valibot 1.5.0)

zod is a devDependency of `packages/http`; valibot is not, and the scratch copy resolved it from
`packages/schema/node_modules`.

The prototype was typechecked as a scratch copy of `packages/http/src/index.ts`:

- **(a) Inference** — `fetchResult(url, { schema: User })` yields
  `Result<{ id: string; name: string }, FetchError>` on zod AND on valibot, identical shapes. A
  coercion schema (`z.object({ n: z.coerce.number() })`) infers `{ n: number }` — the OUTPUT side,
  which is the decoded value; `z.string().default("x")` infers `string`.
- **(b) Every existing shape still compiles** — explicit type argument with a schema; no-schema
  without a type argument (`Result<unknown, FetchError>`, unchanged); no-schema with one;
  `fetchResult<void>` for a 204.
- **(c) Disagreement is now an error** — `fetchResult<{ id: number }>(url, { schema: User })` is
  TS2322 at the `schema` property on both vendors, and the message names the exact mismatch
  (`Type 'ZodObject<...>' is not assignable to type 'StandardSchemaV1<unknown, { id: number; }>'`
  … `The types of 'value.id' are incompatible`). The unchecked assertion becomes a checked one.
- **(d) A spec-legal schema with no `types` property** (a hand-rolled validate-only
  `StandardSchemaV1`) still compiles and infers `T = unknown` — the option's default — so
  duck-typed vendors degrade to today's behavior instead of failing.
- **The package's own suite passes against the scratch copy**: `http.test.ts` (37 tests) and
  `http.test-d.ts` (3 type tests), copied to temp files importing the scratch module, run with
  `vitest run --typecheck` (Vitest 5.1.0, the root `tsconfig.json`, so the repo's real strictness
  — `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` — applies): 40/40 passed.
- **Zero runtime cost**: the scratch copy built with the package's tsdown config produces JS
  byte-identical to `dist/index.js` modulo comments (comment-stripped diff empty; assertions
  erase at compile time). The raw build grows only in TSDoc text: the diff against `dist/index.js`
  is the two doc lines that changed. The
  declaration emit is clean (`dts: true` — `FetchOptions<T = unknown>` and the new signature
  survive isolatedDeclarations' oxc transform).
- **Instantiation cost, honestly**: on this probe, with the source imported by its path, today's
  and the prototype's (`tsc --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck
  --module esnext --moduleResolution bundler --target esnext --extendedDiagnostics`):

  ```ts
  import { z } from "zod"
  import { fetchResult } from "@friday-friday/http"

  const User = z.object({ id: z.string(), name: z.string() })
  export const a = fetchResult("/users/1", { schema: User })
  export const b = fetchResult<{ id: string; name: string }>("/users/1", { schema: User })
  export const c = fetchResult("/users/1")
  export const d = fetchResult<{ id: string }>("/users/1")
  export const e = fetchResult<void>("/users/1")
  ```

  "Instantiations" moves **861 → 1433 (+572)** and "Types" 1322 → 1779 (+457), identical across
  two runs. (An earlier measurement gave 731 → 1291 on a probe that was not kept; the probe
  above is the one to re-run.) The absolute size is small against the repo's budget fixtures
  (core 3878, tRPC ~21k on the same compiler), but it is not free: inference walks each
  schema's full type. http has no type-budget fixture pair today — whether to add one is
  listed below.

## Prior art (links opened 2026-12-14)

- **oRPC** (https://orpc.dev/docs/procedure): `.output(schema)` accepts "Zod, Valibot, Arktype,
  and any other Standard Schema library", and "By specifying `.output` or the handler's return
  type, TypeScript can infer the output" — the schema drives the client-visible type. Without an
  output schema, the type still comes from the handler's declared return type or its body — the
  no-schema case is never `unknown` by accident.
- **openapi-fetch** (https://openapi-ts.dev/openapi-fetch/): all types come from the generated
  `paths` type ("no generics, and no manual typing" — `client.GET("/url")` infers `data`/`error`);
  there is no untyped mode to speak of — the schema-driven type is the only mode.
- **zod** (https://zod.dev/api): `schema.parse` returns the schema's output type (`z.output`);
  the schema argument has always been what the return type is inferred from. The repo's own
  precedent agrees: tRPC's `resultResolver` exists so `.output(schema)` "validates the Ok value
  and the client infers `T`" (plan, Phase 3; `packages/trpc/src/index.ts`).

All three point the same way: a parse-then-return API types its result from the schema. What the
prototype adds beyond them is the no-schema escape hatch (raw JSON, 204/205), which those APIs
do not need.

## What it can break

- **The one class of call that stops compiling**: an explicit type argument that disagrees with
  the schema's output. That is the point — today it compiles and lies. Nothing in-repo does it
  (the package's own tests re-run green against the prototype; the README example's type argument
  agrees with its schema, and stays valid as-is or can drop the argument).
- **`FetchOptions` becomes generic** — with a default, so `FetchOptions` as a bare type name keeps
  working; only a caller hand-writing `FetchOptions<SomeType>` against the old non-generic shape
  would notice, and none exists here. Not published, so there is no released consumer.
- **The 204/205 wart gets slightly sharper**: with inference, a schema-bearing 204 call is typed
  as the schema's output while the runtime value is `Ok(undefined)` (pinned today by the test
  named `204 / 205 -> Ok(undefined), with or without a schema`). That mismatch already exists at
  runtime;
  today's `unknown` merely hid it. An implementing slice should say so in `FetchOptions.schema`'s
  TSDoc (the README already documents the 204 behavior).
- Docs that state the old contract need the slice: the README's "typed `unknown`…" sentence and
  its example, the module header, `FetchOptions`' and `fetchResult`'s TSDoc (all now say the
  schema drives `T`).

## Alternatives considered

1. **Leave as-is, keep documenting** (the README already instructs "keep them in step"). Cost:
   every caller re-states the schema's output by hand forever, and the schema/type disagreement
   stays silently unchecked — the exact class of bug `parse`/`parseAsync` never allow, in the
   package whose job is to validate untrusted bytes.
2. **Require the schema** (no no-schema mode). Cost: raw-JSON GETs and 204/205 `void` calls lose
   their home; the package's own suite uses no-schema mode throughout its transport tests. Prior
   art shows schema-required APIs skip this problem by not having the mode at all — this package
   would have to drop a documented capability to follow them.
3. **Make `T` conditional** (keep `FetchOptions` non-generic; derive the result from the options
   object's type, e.g. `opts["schema"] extends StandardSchemaV1<unknown, infer O> ? O : unknown`).
   Cost: inference through a whole-object conditional is brittle (an options object stored in a
   variable loses the literal type), error messages render the conditional, and an explicit type
   argument would no longer be CHECKED against the schema — reverting (c) to today's unchecked
   assertion. The generic options parameter is the shape that both infers and checks.
4. **The prototype** — `FetchOptions<T = unknown>` with `schema?: StandardSchemaV1<unknown, T>`.
   Cost: +572 instantiations on the probe, a generic interface in the public surface, and the
   204/205 wart above.

## For Eric to decide

- Land the signature (a type-only slice: source edits, README/TSDoc updates, and type tests pinning
  (a)–(d)), or keep option 1.
- The instantiation delta (+572 on the probe): acceptable as-is, or add an http fixture pair to
  `tooling/type-budget` (today the budget covers core, hono and tRPC only).
- The 204/205-with-schema typing: document it (recommended — runtime behavior is unchanged), or
  make schema-mode results `AsyncResult<T | undefined, …>`, which is more honest but noisier for
  every ordinary 200 call.

## Not verified (U)

- TypeScript 6.0 and 7.1 (beta / rc): the matrix runs three compilers; everything above ran on the
  local 7.0.2 only. Inference through the spec's `InferOutput` (an indexed access under
  `NonNullable`) is exactly the kind of type that pre-releases have moved on before (#115).
- arktype (installed as a fixture) was not probed; only zod and valibot were.
- `pnpm run size` / `size` budget and `pack:check` (publint + attw) were not run against the
  scratch build; the runtime bundle is byte-identical (measured), so the budget should not move,
  but the packed declaration output was not exercised.
- Vendors that type `~standard.validate` to reject the spec's `(value: unknown)` signature, or
  that implement an older spec draft, were not surveyed.
