# RFC 0001 — Core spec: Result shape, error taxonomy, wire envelope, Problem Details

Status: **Accepted** (Phase 0 deliverable, Design Report §3 + IDEA.md §4). Scope names in code: `@friday-friday/*`.

## 1. Result shape

```ts
export interface Ok<out T> { readonly ok: true; readonly value: T }
export interface Err<out E> { readonly ok: false; readonly error: E }
export type Result<T, E = never> = Ok<T> | Err<E>;
export type AsyncResult<T, E = never> = Promise<Result<T, E>>;
```

- Interfaces (not object type aliases) with `out` variance annotations: cached identity, cheaper checks, covariant in both params.
- No classes, no prototypes: Results survive `structuredClone`, RSC payloads, `"use cache"`, tRPC transformers, `JSON.stringify` unchanged.
- `E` defaults to `never`; error unions grow by `|` only.
- Discriminant is `ok: boolean` — cheapest narrowing (`if (r.ok)`), no clash with `status` in adapter code.

## 2. Error taxonomy

Errors are **plain data** with a literal `_tag`, built by a factory with a structural guard — never `instanceof`:

```ts
export interface TaggedError<Tag extends string> { readonly _tag: Tag; readonly message?: string }
export interface ErrorFactory<Tag extends string, P extends object> {
  (props: P & { message?: string; cause?: unknown; _tag?: never }): TaggedError<Tag> & Readonly<P>;
  readonly tag: Tag;
  is(u: unknown): u is TaggedError<Tag> & Readonly<P>;
}
// A fixed tag (the table below; `FixedProps` is core-internal) takes the first overload, whose
// `FixedTagRule` checks P against ADR-0005 (#92). An omitted or empty `P` is swapped for the
// tag's REQUIRED props in the result — distributively over a union `Tag`, derived from
// `FixedProps` via `RequiredKeys`, written inline — so a factory built props-less, with `<{}>`,
// or through a union tag that includes a required-props fixed tag, still demands them
// (`ValidationFailure`'s `issues`; #123 — TS never checks a default against its constraint at a
// call site, and TS2558 never fires for zero type arguments, so the swap must live in the
// result). The other fixed tags swap in `{}`, i.e. today's type. App and adapter tags take the
// second overload, unconstrained; a generic pass-through helper (`<T extends string>(t: T)`)
// resolves through it too, so wrappers compile — and, their body being checked once against the
// unconstrained overload, a fixed tag passed THROUGH such a wrapper is not guarded.
export function taggedError<const Tag extends keyof FixedProps>(
  tag: Tag
): <P extends object & FixedTagRule<Tag, P> = {}>() => ErrorFactory<
  Tag,
  [keyof P] extends [never]
    ? { readonly [K in Tag extends keyof FixedProps ? RequiredKeys<FixedProps[Tag]> : never]:
          Tag extends keyof FixedProps ? (K extends keyof FixedProps[Tag] ? FixedProps[Tag][K] : never) : never }
    : P
>;
export function taggedError<const Tag extends string>(tag: Tag): <P extends object = {}>() => ErrorFactory<Tag, P>;
```

Fixed vocabulary (ADR-0005). Each fixed tag has one owner, which exports its factory (core's from its root; schema's `ValidationFailure`). A fixed tag guarantees only `_tag` and an optional `message`; every other prop is optional except `ValidationFailure`'s `issues`:

| Layer | Tag | Owner | Props | `/wire` default status |
|---|---|---|---|---|
| Domain (in `E`) | `NotFound` | core | `resource?`, `id?` | 404 |
| Domain (in `E`) | `Conflict` | core | `field?`, `constraint?` | 409 |
| Domain (in `E`) | `Forbidden` | core | `required?` | 403 |
| Domain (in `E`) | `Unauthenticated` | core | none | 401 |
| Domain (in `E`) | `ValidationFailure` | schema | `issues` (required) | 422 |
| Infrastructure (in `E`) | `Timeout` | core | `ms?` | 504 |
| Infrastructure (in `E`) | `NetworkError` | core | `reason?` | 502 |
| Infrastructure (in `E`) | `DbUnavailable` | core | none (db produces it from connection failures) | 503 |
| Defects (never in `E`) | thrown `Panic extends Error`; `InternalDefect` exists only at the wire | core | | 500 |

App tags and adapter tags (one producer each) may require props. A package that needs more data on a fixed tag declares its own factory for that tag with extra **optional** props that keep core's types; `taggedError`'s types reject anything else (a required prop, a retyped prop such as `NotFound<{ id?: number }>`), naming each bad prop in the error, e.g. `Type '{ id: string; }' does not satisfy the constraint 'object & { readonly "ADR-0005": { readonly id: "must be optional: \"NotFound\" is a fixed tag"; }; }'`. Infrastructure tags cross `/wire` as tag + status only unless `safeProps` names a key.

Rules:
- `cause` stays server-side; stripped (or replaced by a digest) before any boundary.
- The factory owns `_tag` (#60): a `_tag` prop is a type error (`_tag?: never`, which also catches one spread in) and is overwritten at runtime, so `is()` and `matchTag` can't be fooled by a stray prop.
- `matchTag` on a runtime tag with no own handler (e.g. rebuilt from the wire) is a defect: `Panic("matchTag: no handler for _tag <tag>")`.
- `toThrowable(e)` produces a real `Error` (`name = _tag`, data attached, never a `cause`: React's dev serializer would send it to the browser, #53) for Error Boundaries / `catchError` paths. Only a throw in the browser keeps `data`; see docs/decisions/2026-11-19-next-client-thrown-only.md.
- Value + type twin: every error is declared as `export const X: ErrorFactory<"X", P> = taggedError("X")<P>()` plus `export type X = ReturnType<typeof X>`, so one name is both the factory and the error type. Core follows it too: root exports `Timeout` (factory and type), which `/async`'s `timeout()` produces; `/async` does not re-export it (#92), and the `timeout()` signature is `TimeoutFn` (#64).
- No Option type: `T | undefined` + `fromNullable(x, () => NotFound(...))`.

## 3. Defects and triage

Defects are thrown, not values. Callbacks that throw inside `map`/`andThen` rethrow as `Panic` with the original `cause`. Boundary triage is mandatory and explicit:

```ts
interface TryOptions<E> {
  readonly catch: (cause: unknown) => E | undefined; // undefined => defect, rethrow
  readonly rethrow?: (cause: unknown) => void;       // framework sentinels first
  readonly signal?: AbortSignal;
}
function tryAsync<T, E>(fn: (signal?: AbortSignal) => Promise<T>, opts: TryOptions<E>): AsyncResult<T, E>;
function trySync<T, E>(fn: () => T, opts: Omit<TryOptions<E>, "signal">): Result<T, E>;
```

Every lane (sync combinators, `/async`, `/gen`) converts through one exported, idempotent `toPanic(cause): Panic`: a foreign throw or rejection becomes `Panic` with the original as `cause`, and an existing `Panic` passes through as the same instance, even one from another copy of core: `Panic` carries a non-enumerable `Symbol.for("@friday-friday/core/Panic")` brand, and the exported structural guard `isPanic(u): u is Panic` checks it (never `instanceof`, IDEA §4.2; ADR-0006). Adapters and bridges reuse it after rethrowing their framework sentinels. A `Panic` has a short, bounded message that never prints the thrown value's data (a thrown config object must not leak its secrets into logs): a string as-is, other primitives via `String()`, an object by its string `_tag`/`message` only (`name` standing in for a missing message; a tagged error reads `Tag: message`, an `Error` its message), else `"Non-Error thrown"`; capped at 200 chars, the full value stays on `cause`. `toPanic` and the message are total: a value that throws when inspected (revoked Proxy, throwing getter) gives `"Unprintable thrown value"`.

No global rethrow registry. Adapters export pre-bound variants (`@friday-friday/next`'s `tryAsync` calls `unstable_rethrow` first, walking `cause` to depth 5). They export framework glue only, never re-exports of core's primitives (`ok`, `err`, `taggedError`, `toThrowable`) or of a vendor's namespaces (#44 decision 6, #64).

## 4. Combinators

Pure, pipeable, **dual** (data-first/data-last via `arguments.length`), separate named exports with `/*#__PURE__*/`:
`map, mapErr, andThen, orElse, tap, tapErr, unwrapOr, match, matchTag, fromNullable, all, partition`.
`pipe` = explicit overloads to 16 arity; `flow` to 12. No HKTs, no recursive pipe types.
`/async` subpath: `mapAsync, andThenAsync, allAsync, retry, timeout, mapConcurrent` — all accept `{ signal }`.

> **Errata (2026-11-16, PR #12 review):** cancellation-capable helpers (`allAsync`, `mapConcurrent`, `retry`, `timeout`, `tryAsync`) take `{ signal }` and FORWARD it into the user callback/thunk so underlying work can observe cancellation. The pure duals (`mapAsync`, `andThenAsync`, `orElseAsync`, `tapAsync`, `tapErrAsync`) perform no cancellation of their own — callers bind their signal in the callback closure; they extend the named inventory, mirroring the sync surface. See `docs/decisions/2026-11-16-async-signal-handling.md`.

> **Errata (2026-12-12):** `/*#__PURE__*/` does its work only directly before a call, so it sits before each `dual(...)` call and each `taggedError(...)` factory call. `all`, `partition` and the `/async` helpers are plain function exports and carry none: their annotations used to sit before function expressions, where they marked nothing (Rolldown reported each one as `[INVALID_ANNOTATION]`, and `dist` is byte-identical without them). Unused exports tree-shake as before.

`/gen` subpath (opt-in): `gen`, `genAsync` with a `$()` wrapper so Results stay pure data.

## 5. Wire envelope

1. Results cross boundaries as plain JSON: `{ ok, value }` / `{ ok: false, error: { _tag, ...props } }`.
2. Contract tests: `JSON.parse(JSON.stringify(r))` deep-equals `r`; `structuredClone(r)` deep-equals `r` — for every public constructor and combinator output.
3. `cause` never crosses a boundary. Sanitizers drop it and non-JSON-safe props before serialization.
4. Per-boundary mapping summary (normative for adapters):

| Boundary | Err becomes |
|---|---|
| Next.js Server Action | returned Result via `useActionState` (`{ ok: null }` idle state); sentinels rethrown, never swallowed |
| Next.js Route Handler | `Response.json(value)` or `application/problem+json` via `toResponse` |
| TanStack Query | thrown plain `E` in `queryFn` (`Ok(undefined)` → `null`) |
| tRPC | `TRPCError` on the error channel, `data.friday_friday = sanitize(e)` via `errorFormatter()` (validation: schema `ValidationFailure`; `INTERNAL_SERVER_ERROR`: the `InternalDefect` envelope) |
| TanStack Start | returned as data (`Err(ValidationFailure)` with structured issues); only defects throw |
| Better Auth | normalized `Result<T, AuthError>` from throw (`isAPIError`) and `{ data, error }` tuple |

## 6. Problem Details mapping (RFC 9457)

`problem(e, status)` emits `application/problem+json`:

```json
{ "type": "https://friday-friday.dev/errors/<_tag-kebab>",
  "title": "<human title for tag>", "status": <status>,
  "detail": "<message?>", "tag": "<_tag>", ...safeProps }
```

- `tag` is the reconstruction key for clients (`HttpError` parses it back into the tagged error — lossless Hono↔client round-trips).
- `safeProps` = allowlisted JSON-safe props of the error; `cause` and anything non-JSON-safe is dropped. Infrastructure tags (`NetworkError`, `DbUnavailable`, `Timeout`) send tag + status only: `message` and props cross only when `safeProps` names them (ADR-0005).
- Default tag→status suggestions (adapters take explicit status maps; these are only fallbacks): `NotFound→404`, `Forbidden→403`, `Unauthenticated→401`, `Conflict→409`, `ValidationFailure→422`, `NetworkError→502`, `DbUnavailable→503`, `Timeout→504` (ADR-0005), everything else→`500` as `InternalDefect`.

> **Note (2026-12-12, #122):** the `safeProps` allowlist is now exposed opt-in at two boundary exits, each forwarding to core `/wire` unchanged. `@friday-friday/next`'s `toResponse(r, statuses?, { safeProps })` passes it to `toProblem`; `@friday-friday/trpc`'s `errorFormatter({ safeProps })` applies it where a tagged-error cause is sanitized into `data.friday_friday` (the `InternalDefect` envelope and schema's `ValidationFailure` projection keep their fixed shapes regardless). Default behavior is unchanged: the denylist projection (`cause` and non-JSON-safe props dropped; infrastructure tags cross as tag + status unless the allowlist names `message`/props) holds for every problem body and for `data.friday_friday`. One exception, **open when #122 shipped**: at tRPC the allowlist governed `data.friday_friday` only — tRPC's own `shape.message` is a separate channel that tRPC derives from the cause (`TRPCError` copies `cause.message`), and it still carried a MAPPED tagged error's `message` (an infrastructure tag's included) with or without the allowlist, so a `DbUnavailable` DSN crossed `error.message` while `data.friday_friday` was tag-only. **Closed 2026-12-12** (docs/decisions/2026-12-12-trpc-shape-message.md): `errorFormatter` now treats `shape.message` as the same wire channel — an infrastructure tag's message crosses it only when `safeProps` names `message`; otherwise `shape.message` becomes the non-sensitive stand-in the problem channel would carry for the same error (the tag in words, e.g. `Db Unavailable`, matching `toProblem`'s `title`). Domain and app tags keep tRPC's derived `message`. The closure covers `errorFormatter`'s production output: in development mode tRPC's own `data.stack` still embeds the message line (dev is a trusted channel), and `resultMiddleware` without `errorFormatter()` falls back to tRPC's default shape, which forwards `cause.message` — pair them. Already-released versions still ship the leak on their default path; until upgraded, pass `safeProps: ["message"]` only knowingly. Hono's `respond(c, r, statuses)` keeps the status map only: an options parameter is an API-shape change to a shipped export, deferred to the maintainer — a caller who needs the allowlist builds the problem body with core `toProblem(e, status, { safeProps })` and sends it with hono's `c.json(body, status, { "Content-Type": PROBLEM_CONTENT_TYPE })` (hono's `problem()` likewise takes no options). Prior art: tRPC's own `errorFormatter` lets callers control which error fields cross its boundary — "If you need stricter control over which error fields are returned, use error formatting" (trpc.io error-handling docs, retrieved 2026-12-12).

## 7. Naming

Code uses `@friday-friday/*` (`@friday-friday/core`, `/schema`, `/next`, …). The report's `@fl/*` and "Plainfp" remain placeholders; run `npm view` before any publish.

Names the suite puts on someone else's wire or telemetry use the `friday_friday` namespace (snake_case, so it is a valid key and attribute segment everywhere), never the report's `fl` placeholder:

| Where | Name |
|---|---|
| tRPC error shape member (`errorFormatter`) | `data.friday_friday` |
| OpenTelemetry attribute (`traced`) | `friday_friday.error.tag` |
