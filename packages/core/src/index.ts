/**
 * `@friday-friday/core` — sync surface (RFC-0001 §1–§4, Design Report §3.1–§3.4).
 *
 * - Results are plain data (`{ ok, value } | { ok, error }`): no classes, no prototypes,
 *   so they survive `structuredClone`, RSC payloads and `JSON.stringify` unchanged.
 * - Tagged errors are plain data with a literal `_tag` and a structural `is()` guard
 *   (never `instanceof`: duplicate module copies break it).
 * - Defects are thrown, not values: a callback that throws inside a combinator is rethrown
 *   as `Panic` with the original as `cause`, through the one idempotent `toPanic` conversion.
 * - Every combinator is dual (data-first and data-last, dispatched on `arguments.length`)
 *   and a separate `#__PURE__`-annotated export so unused ones tree-shake.
 * - `pipe` / `flow` are explicit overloads (16 / 12 arity): no recursive types, no HKTs.
 * - Every export carries an explicit type so the package is `isolatedDeclarations` clean.
 */

import { call, dual } from "./internal.ts"

// ---------------------------------------------------------------------------
// §1 Result shape
// ---------------------------------------------------------------------------

/**
 * The success member of a {@link Result}: plain data `{ ok: true, value }`, no class and no
 * prototype, so it survives `structuredClone`, RSC payloads and `JSON.stringify` unchanged
 * (Design Report §3.1). Narrow with `if (r.ok)` — the cheapest discriminant, and the reason
 * the union carries a boolean instead of a `_tag` that would clash with the error's own tag.
 */
export interface Ok<out T> {
  readonly ok: true
  readonly value: T
}

/**
 * The failure member of a {@link Result}: plain data `{ ok: false, error }` whose `error` is a
 * tagged error (or any value the app chose) — an EXPECTED failure, never a defect. Defects are
 * thrown as `Panic`, not stored in `E` (Design Report §3.3). Build one with {@link err}.
 */
export interface Err<out E> {
  readonly ok: false
  readonly error: E
}

/**
 * The plain-data union `{ ok: true, value } | { ok: false, error }` this whole suite exchanges —
 * no third member, because defects are thrown, not values (Design Report §3.1). `E` defaults to
 * `never`; error unions grow by `|` only (through `andThen` / `orElse`).
 *
 * @example
 * ```ts
 * import { err, ok, type Result } from "@friday-friday/core"
 *
 * const parsePort = (raw: string): Result<number, "InvalidPort"> => {
 *   const n = Number(raw)
 *   return Number.isInteger(n) && n > 0 && n < 65536 ? ok(n) : err("InvalidPort")
 * }
 *
 * parsePort("8080") // => { ok: true, value: 8080 }
 * parsePort("0") // => { ok: false, error: "InvalidPort" }
 * ```
 */
export type Result<T, E = never> = Ok<T> | Err<E>

/**
 * `Promise<Result<T, E>>` — what every `/async` helper and `/gen`'s `genAsync` returns; the sync
 * surface and `gen` return `Result` directly. The promise REJECTS only for a defect (`Panic`) or
 * a framework sentinel; an expected failure resolves as `Err`, so awaiting never needs a
 * try/catch (Design Report §3.1, RFC-0001 §1, §3).
 */
export type AsyncResult<T, E = never> = Promise<Result<T, E>>

/** The `T` of a `Result` (or `Ok`) type; `never` for `Err`. */
export type InferOk<R> = R extends Ok<infer T> ? T : never

/** The `E` of a `Result` (or `Err`) type; `never` for `Ok`. */
export type InferErr<R> = R extends Err<infer E> ? E : never

/**
 * Build an `Ok`: wrap a success value as plain data (Design Report §3.1). The twin of
 * {@link err}; when a function can fail, type the failure path first — the error channel is
 * what this library exists to make explicit.
 *
 * @example
 * ```ts
 * import { err, ok, type Result } from "@friday-friday/core"
 *
 * const divide = (n: number, d: number): Result<number, "DivideByZero"> =>
 *   d === 0 ? err("DivideByZero") : ok(n / d)
 *
 * divide(6, 3) // => { ok: true, value: 2 }
 * divide(6, 0) // => { ok: false, error: "DivideByZero" }
 * ```
 */
export const ok = <T>(value: T): Ok<T> => ({ ok: true, value })

/**
 * Build an `Err`: an expected failure as plain data, carrying a tagged error (or any
 * app-chosen value) in `error` (Design Report §3.1). Return it instead of throwing — a throw
 * that crosses a combinator becomes a defect (`Panic`), which no `E` can type.
 *
 * @example
 * ```ts
 * import { err } from "@friday-friday/core"
 *
 * err({ _tag: "NotFound", id: "9" }) // => { ok: false, error: { _tag: "NotFound", id: "9" } }
 * err("boom") // any value is allowed, but prefer tagged errors so matchTag can dispatch
 * ```
 */
export const err = <E>(error: E): Err<E> => ({ ok: false, error })

/** Structural guard: `{ ok: true, value }` or `{ ok: false, error }` — arrays, `null`, `{ ok: "x" }` are rejected. */
export const isResult = (u: unknown): u is Result<unknown, unknown> =>
  typeof u === "object" && u !== null && "ok" in u && typeof u.ok === "boolean" &&
  (u.ok ? "value" in u : "error" in u)

// ---------------------------------------------------------------------------
// §2 Error taxonomy — plain data with a literal `_tag`
// ---------------------------------------------------------------------------

/**
 * The shape every tagged error guarantees: a literal `_tag` plus an optional `message` (Design
 * Report §3.2). Any other prop comes from the error's own props type — optional on fixed tags
 * (ADR-0005) — and is expected to stay JSON-safe; sanitizers drop anything else before a
 * boundary (RFC-0001 §5).
 */
export interface TaggedError<Tag extends string> {
  readonly _tag: Tag
  readonly message?: string
}

/**
 * What {@link taggedError} returns: a factory that builds tagged errors of one tag and carries
 * the `.tag` literal plus the structural `.is()` guard — check errors with `factory.is(u)`,
 * never `instanceof`, which breaks across duplicate module copies and wire round-trips (Design
 * Report §3.2). Calling it accepts `message` and `cause` on top of `P`; `cause` stays
 * server-side and sanitizers strip it before any boundary. Core's fixed vocabulary exports
 * ready-made factories ({@link NotFound}, {@link Timeout}, …).
 */
export interface ErrorFactory<Tag extends string, P extends object> {
  /** `_tag?: never`: the factory owns its tag, so a `_tag` prop (even one spread in) is a type error. */
  (props: P & { message?: string; cause?: unknown; _tag?: never }): TaggedError<Tag> & Readonly<P>
  readonly tag: Tag
  /** Structural: `u._tag === tag`. Works across module copies, `JSON.parse` output and `structuredClone`. */
  is(u: unknown): u is TaggedError<Tag> & Readonly<P>
}

/**
 * The fixed vocabulary's props by tag (ADR-0005). Core's seven come from the factories below
 * (their annotations, not their initializers, so this is not circular). Schema owns
 * `ValidationFailure`, whose `issues` is the one required prop of a fixed tag.
 */
interface FixedProps {
  readonly NotFound: Omit<NotFound, keyof TaggedError<"NotFound">>
  readonly Conflict: Omit<Conflict, keyof TaggedError<"Conflict">>
  readonly Forbidden: Omit<Forbidden, keyof TaggedError<"Forbidden">>
  // oxlint-disable-next-line typescript/no-generated-empty-object-type -- `{}` today (ADR-0005: no props), derived so it can't drift
  readonly Unauthenticated: Omit<Unauthenticated, keyof TaggedError<"Unauthenticated">>
  readonly Timeout: Omit<Timeout, keyof TaggedError<"Timeout">>
  readonly NetworkError: Omit<NetworkError, keyof TaggedError<"NetworkError">>
  // oxlint-disable-next-line typescript/no-generated-empty-object-type -- `{}` today (ADR-0005: no props), derived so it can't drift
  readonly DbUnavailable: Omit<DbUnavailable, keyof TaggedError<"DbUnavailable">>
  readonly ValidationFailure: {
    readonly issues: ReadonlyArray<{ readonly message: string; readonly path: ReadonlyArray<string | number> }>
  }
}

/** The keys of `T` that are not optional. */
type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T]

/** Why prop `K` of `P` breaks ADR-0005 for the fixed tag `Tag` with core props `C`; `never` when it doesn't. */
type FixedPropViolation<Tag extends string, K, P, C> = K extends RequiredKeys<C>
  ? K extends RequiredKeys<P> ? Retyped<Tag, K, P, C> : `is required by "${Tag}"`
  : K extends RequiredKeys<P> ? `must be optional: "${Tag}" is a fixed tag`
  : Retyped<Tag, K, P, C>

/** A prop core declares must keep core's type (`id?: number` on `NotFound` is a retype). */
type Retyped<Tag extends string, K, P, C> = K extends keyof P & keyof C
  ? [P[K]] extends [C[K]] ? never : `must keep core's "${Tag}" type`
  : never

/**
 * `taggedError`'s check on `P` for a fixed tag (ADR-0005, #92): every prop is optional unless
 * core requires it, and every prop core declares keeps core's type. A violation turns the
 * constraint into `{ "ADR-0005": { [prop]: why } }`, which no props type satisfies.
 * `{}` always passes, so the `= {}` default type-checks while `Tag` is generic.
 */
type FixedTagRule<Tag extends keyof FixedProps, P> = [keyof P] extends [never] ? object : Ruling<
  {
    readonly [
      K in keyof P | RequiredKeys<FixedProps[Tag]> as FixedPropViolation<Tag, K, P, FixedProps[Tag]> extends never ?
        never
        : K
    ]: FixedPropViolation<Tag, K, P, FixedProps[Tag]>
  }
>

/** `object` when nothing is wrong; otherwise a type no props object satisfies, naming each bad prop. */
type Ruling<Violations> = [keyof Violations] extends [never] ? object : { readonly "ADR-0005": Violations }

/**
 * Build a tagged-error factory. Usage (explicit annotation + `ReturnType` twin type):
 *
 * ```ts
 * import { type ErrorFactory, taggedError } from "@friday-friday/core"
 *
 * export const PaymentDeclined: ErrorFactory<"PaymentDeclined", { reason: string }> =
 *   taggedError("PaymentDeclined")<{ reason: string }>()
 * export type PaymentDeclined = ReturnType<typeof PaymentDeclined>
 * ```
 *
 * For a fixed tag, import core's factory below (ADR-0005); an app tag may require props.
 * A package that extends a fixed tag may add only optional props and must keep core's prop
 * types: anything else fails `P`'s constraint, naming each bad prop under `"ADR-0005"` (#92).
 * A fixed tag with a required prop (only schema's `ValidationFailure`'s `issues`, ADR-0005)
 * keeps it required on the factory's props however the factory is built: with NO props type,
 * with `<{}>`, or through a union tag that includes the fixed tag (#123). Write the props type
 * out, exactly as schema does. `tooling/eslint-plugin`'s `no-inferred-required-error-props`
 * flags the props-less build call itself. App and adapter tags are unconstrained.
 *
 * `cause` is kept on the object at runtime (server-side only) but is not part of the
 * public type: sanitizers strip it before any boundary (RFC-0001 §5).
 *
 * First overload: a FIXED tag (ADR-0005). The rule holds in `P`'s constraint (#92). An omitted or
 * empty `P` is swapped for the tag's required props in the RESULT, so the factory still demands
 * them (the `issues` of `ValidationFailure`; #123 — TS never checks a default against its
 * constraint at a call site, and TS2558 never fires for zero type arguments). The swap is
 * distributive over a union `Tag` and derived from `FixedProps` via `RequiredKeys`, so it cannot
 * drift from the table; it is written inline so the use-site error renders it expanded and names
 * the missing prop. */
export function taggedError<const Tag extends keyof FixedProps>(
  tag: Tag
): <P extends object & FixedTagRule<Tag, P> = {}>() => ErrorFactory<
  Tag,
  [keyof P] extends [never] ? {
      readonly [
        K in Tag extends keyof FixedProps ? RequiredKeys<FixedProps[Tag]> : never
      ]: Tag extends keyof FixedProps ? (K extends keyof FixedProps[Tag] ? FixedProps[Tag][K] : never) : never
    }
    : P
>
/** Second overload: app and adapter tags — one producer each — unconstrained. */
export function taggedError<const Tag extends string>(tag: Tag): <P extends object = {}>() => ErrorFactory<Tag, P>
export function taggedError<const Tag extends string>(tag: Tag): <P extends object = {}>() => ErrorFactory<Tag, P> {
  return <P extends object = {}>(): ErrorFactory<Tag, P> =>
    Object.assign(
      (props: P & { message?: string; cause?: unknown }): TaggedError<Tag> & Readonly<P> => {
        // The factory owns `_tag` (#60): a `_tag` in props (spread in, or off-the-wire data) is
        // overwritten. Assigned after the spread so `_tag` stays the first key in JSON output.
        const e = { _tag: tag, ...props }
        e._tag = tag
        return e
      },
      {
        tag,
        is: (u: unknown): u is TaggedError<Tag> & Readonly<P> =>
          typeof u === "object" && u !== null && "_tag" in u && u._tag === tag
      }
    )
}

// ---------------------------------------------------------------------------
// §2 Fixed vocabulary — ADR-0005: core owns one factory per fixed tag (schema owns
// `ValidationFailure`). A fixed tag guarantees only `_tag` and an optional `message`: every
// other prop is optional and JSON-safe, so narrowing through any package's `is()` stays sound
// for errors built in-process. Errors rebuilt from the wire carry untrusted JSON: read their
// props as hints. `/*#__PURE__*/` keeps each factory out of bundles that don't use it.
// ---------------------------------------------------------------------------

/** Domain tag: the thing asked for does not exist. */
export const NotFound: ErrorFactory<"NotFound", { readonly resource?: string; readonly id?: string }> =
  /*#__PURE__*/ taggedError("NotFound")<{ readonly resource?: string; readonly id?: string }>()
export type NotFound = ReturnType<typeof NotFound>

/** Domain tag: the write clashes with existing state (a unique key, a stale version). */
export const Conflict: ErrorFactory<"Conflict", { readonly field?: string; readonly constraint?: string }> =
  /*#__PURE__*/ taggedError("Conflict")<{ readonly field?: string; readonly constraint?: string }>()
export type Conflict = ReturnType<typeof Conflict>

/** Domain tag: authenticated, but lacking the permission or role named by `required`. */
export const Forbidden: ErrorFactory<"Forbidden", { readonly required?: string }> = /*#__PURE__*/ taggedError(
  "Forbidden"
)<{ readonly required?: string }>()
export type Forbidden = ReturnType<typeof Forbidden>

/** Domain tag: no (valid) session. */
export const Unauthenticated: ErrorFactory<"Unauthenticated", {}> = /*#__PURE__*/ taggedError("Unauthenticated")()
export type Unauthenticated = ReturnType<typeof Unauthenticated>

/** Infrastructure tag: a time budget of `ms` milliseconds ran out (`/async` `timeout()` produces it). */
export const Timeout: ErrorFactory<"Timeout", { readonly ms?: number }> = /*#__PURE__*/ taggedError("Timeout")<
  { readonly ms?: number }
>()
export type Timeout = ReturnType<typeof Timeout>

/** Infrastructure tag: the transport failed before a response arrived. */
export const NetworkError: ErrorFactory<"NetworkError", { readonly reason?: string }> = /*#__PURE__*/ taggedError(
  "NetworkError"
)<{ readonly reason?: string }>()
export type NetworkError = ReturnType<typeof NetworkError>

/** Infrastructure tag: the database can't be reached (connection failures). */
export const DbUnavailable: ErrorFactory<"DbUnavailable", {}> = /*#__PURE__*/ taggedError("DbUnavailable")()
export type DbUnavailable = ReturnType<typeof DbUnavailable>

/** A real `Error` built from a tagged error: `name` is the `_tag`, the error itself is `data`. */
export interface Throwable<E extends TaggedError<string>> extends Error {
  name: E["_tag"]
  readonly data: E
}

/**
 * Wrap a tagged error in a real `Error` for the few places that need one (Error Boundaries,
 * `catchError`, logging stacks). The Error never has a `cause` (RFC-0001 §2: `cause` stays
 * server-side): React's dev Flight serializer sends any `cause` on a thrown Error to the browser
 * (#53). Server-side logging reaches it through `data.cause`.
 */
export const toThrowable = <E extends TaggedError<string>>(e: E): Throwable<E> =>
  Object.assign(new Error(e.message), { name: e._tag, data: e })

// ---------------------------------------------------------------------------
// §3 Defects
// ---------------------------------------------------------------------------

/**
 * The Panic brand (#62, #44 decision 2): a registered symbol, so every copy of core (version skew
 * can load two) shares it where `instanceof` would not (the IDEA §4.2 hazard for tagged errors).
 */
const PANIC: unique symbol = Symbol.for("@friday-friday/core/Panic")

/**
 * A defect: a callback passed to a combinator threw. The original throw is `cause`.
 * Never appears in `E`; adapters sanitize it into `InternalDefect` at the edge.
 * Recognise one with `isPanic`, not `instanceof`: a Panic from another copy of core fails `instanceof`.
 */
export class Panic extends Error {
  override readonly name = "Panic" as const
  constructor(cause: unknown) {
    super(describeCause(cause), { cause })
    // Non-enumerable (defineProperty's default), so the brand never spreads or serializes.
    Object.defineProperty(this, PANIC, { value: true })
  }
}

/**
 * A short, bounded log line for any thrown value (RFC-0001 §3) that never prints the value's
 * data: a primitive via `String()` (a string as-is); an object or function only by its string
 * `_tag` and `message` (`name` standing in for a missing message), so a tagged error reads
 * `Tag: message` and an `Error` its message; anything else `"Non-Error thrown"`. A thrown config
 * object can't leak its secrets into logs, and the full value stays on `.cause`. Capped at 200
 * chars. Total: a revoked Proxy or a throwing getter gives `"Unprintable thrown value"`.
 */
const describeCause = (cause: unknown): string => {
  try {
    const { _tag, message, name }: { _tag?: unknown; message?: unknown; name?: unknown } = Object(cause)
    return (Object(cause) !== cause
      ? String(cause)
      : [_tag, message || name].filter((part) => typeof part === "string" && part).join(": ") || "Non-Error thrown")
      .slice(0, 200)
  } catch {
    return "Unprintable thrown value"
  }
}

/**
 * Structural Panic guard: true for a `Panic` from ANY copy of core, by its registered-symbol brand
 * (never by `instanceof` or `name`, so a lookalike or a `structuredClone`d Panic is not one).
 * Total: a revoked Proxy or a throwing trap is no Panic.
 */
export const isPanic = (u: unknown): u is Panic => {
  try {
    return typeof u === "object" && u !== null && PANIC in u && u[PANIC] === true
  } catch {
    return false
  }
}

/**
 * The one defect conversion every lane uses (IDEA §4.3, RFC-0001 §3): a foreign throw becomes
 * `Panic` with the original as `cause`; an existing `Panic` is returned as the SAME instance, so
 * nested combinators and adapters never double-wrap. Exported for adapters and bridges that
 * triage throws at their own seam (rethrow framework sentinels first, then `throw toPanic(cause)`).
 * Recognises `Panic` by `isPanic`, so a Panic from a duplicate copy of core is not re-wrapped either.
 * Total: never throws, whatever was thrown (revoked Proxy, throwing getters, null prototype).
 */
export const toPanic = (cause: unknown): Panic => isPanic(cause) ? cause : new Panic(cause)

/** Boundary triage (sync half; the async half lives in `./async.js`). */

export interface TryOptions<E> {
  /** Map an unknown throw to a domain error, or return `undefined` to treat it as a defect (rethrow). */
  readonly catch: (cause: unknown) => E | undefined
  /** Framework sentinels to rethrow before mapping (e.g. Next.js redirect/notFound); called first. */
  readonly rethrow?: (cause: unknown) => void
  /** Cancellation is an async concern; accepted here so sync/async call sites can share options. */
  readonly signal?: AbortSignal
}

/** The signature of {@link trySync} — the sync half of boundary triage (RFC-0001 §3, Design Report §3.3). */
export interface TrySync {
  <T, E>(fn: () => T, opts: TryOptions<E>): Result<T, E>
}

/**
 * Run `fn`, triaging every throw at the boundary (RFC-0001 §3):
 * `rethrow` runs first so framework sentinels propagate untouched; then `catch` maps the
 * cause to a domain error — returning `undefined` means "defect", rethrown as `Panic`.
 */
export const trySync: TrySync = /*#__PURE__*/ <T, E>(fn: () => T, opts: TryOptions<E>): Result<T, E> => {
  try {
    return ok(fn())
  } catch (cause) {
    opts.rethrow?.(cause)
    const mapped = call(opts.catch, cause)
    if (mapped === undefined) throw toPanic(cause)
    return err(mapped)
  }
}

// ---------------------------------------------------------------------------
// §4 Combinators — pure, pipeable, dual, separate `/*#__PURE__*/` exports
// ---------------------------------------------------------------------------

/**
 * Transform the Ok value; an Err passes through untouched (the same envelope object, Design
 * Report §3.4). Dual: data-first `map(r, f)` or data-last `map(f)` in `pipe`. Use it when `f`
 * cannot fail; when `f` returns a Result use {@link andThen}, and to work on the error channel
 * use {@link mapErr}. A throwing `f` is a defect: rethrown as `Panic` with the original as
 * `cause`, never captured in `E` (RFC-0001 §3).
 *
 * @example
 * ```ts
 * import { err, map, ok, pipe, type Result } from "@friday-friday/core"
 *
 * const e: Result<number, string> = err("boom")
 *
 * pipe(ok(2), map((n: number) => n * 10)) // => { ok: true, value: 20 }
 * map(e, (n: number) => n * 10) // => { ok: false, error: "boom" }
 * ```
 */
export const map: {
  <T, U>(f: (value: T) => U): <E = never>(r: Result<T, E>) => Result<U, E>
  <T, U, E = never>(r: Result<T, E>, f: (value: T) => U): Result<U, E>
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, f: (value: unknown) => unknown) => r.ok ? ok(call(f, r.value)) : r)

/**
 * Transform the error inside an Err, keeping it an Err; an Ok passes through untouched (Design
 * Report §3.4). Reach for it to add context to a failure ("which id was missing?"); reach for
 * {@link orElse} instead when the failure can be RECOVERED from — that callback returns a whole
 * new Result and may succeed. Dual: data-first `mapErr(r, f)` or data-last `mapErr(f)`.
 *
 * @example
 * ```ts
 * import { err, mapErr, ok, pipe } from "@friday-friday/core"
 *
 * pipe(err("no-file"), mapErr((e: string) => `load failed: ${e}`)) // => { ok: false, error: "load failed: no-file" }
 * pipe(ok(3), mapErr(() => "never runs")) // => { ok: true, value: 3 }
 * ```
 */
export const mapErr: {
  <E, F>(f: (error: E) => F): <T>(r: Result<T, E>) => Result<T, F>
  <T, E, F>(r: Result<T, E>, f: (error: E) => F): Result<T, F>
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, f: (error: unknown) => unknown) =>
  r.ok ? r : err(call(f, r.error))
)

/**
 * Chain the next fallible step: run `f` on the Ok value and return its Result directly, so the
 * error union grows by `|` (`E | F`) instead of nesting (Design Report §3.4). Use {@link map}
 * when `f` returns a plain value. The first Err short-circuits and comes back as the same
 * envelope object — later steps never run.
 *
 * @example
 * ```ts
 * import { andThen, err, ok, pipe } from "@friday-friday/core"
 *
 * const positive = (n: number) => n > 0 ? ok(n) : err("Negative")
 *
 * pipe(ok(3), andThen(positive)) // => { ok: true, value: 3 }
 * pipe(ok(-1), andThen(positive)) // => { ok: false, error: "Negative" }
 * pipe(err("first"), andThen(positive)) // => { ok: false, error: "first" }
 * ```
 */
export const andThen: {
  <T, U, F = never>(f: (value: T) => Result<U, F>): <E = never>(r: Result<T, E>) => Result<U, E | F>
  <T, U, E = never, F = never>(r: Result<T, E>, f: (value: T) => Result<U, F>): Result<U, E | F>
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, f: (value: unknown) => unknown) => r.ok ? call(f, r.value) : r)

/**
 * Recover from an Err: run `f` on the error and return its Result — which may succeed, so this
 * is the combinator for fallbacks and alternative lookups (Design Report §3.4). Use
 * {@link mapErr} instead to only relabel the failure. An Ok passes through untouched.
 * Dual: data-first `orElse(r, f)` or data-last `orElse(f)` in `pipe`.
 */
export const orElse: {
  <E, U, F = never>(f: (error: E) => Result<U, F>): <T>(r: Result<T, E>) => Result<T | U, F>
  <T, E, U, F = never>(r: Result<T, E>, f: (error: E) => Result<U, F>): Result<T | U, F>
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, f: (error: unknown) => unknown) => r.ok ? r : call(f, r.error))

/** Run `f` on the value for its effect; the Result is returned unchanged (same object). */
export const tap: {
  <T>(f: (value: T) => void): <E = never>(r: Result<T, E>) => Result<T, E>
  <T, E = never>(r: Result<T, E>, f: (value: T) => void): Result<T, E>
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, f: (value: unknown) => void) => {
  if (r.ok) call(f, r.value)
  return r
})

/** Run `f` on the error for its effect; the Result is returned unchanged (same object). */
export const tapErr: {
  <E>(f: (error: E) => void): <T>(r: Result<T, E>) => Result<T, E>
  <T, E>(r: Result<T, E>, f: (error: E) => void): Result<T, E>
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, f: (error: unknown) => void) => {
  if (!r.ok) call(f, r.error)
  return r
})

/**
 * Extract the value, falling back when the Result is an Err — the one-liner for "I just need
 * a number out of this". Use {@link match} instead when the Err path must compute something
 * from the error or the two paths need different types. Dual: `unwrapOr(r, fallback)` or
 * `unwrapOr(fallback)` in `pipe`; the fallback is returned as-is on Err.
 */
export const unwrapOr: {
  <D>(fallback: D): <T, E = never>(r: Result<T, E>) => T | D
  <T, D, E = never>(r: Result<T, E>, fallback: D): T | D
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, fallback: unknown) => r.ok ? r.value : fallback)

/** The `{ ok, err }` handler object {@link match} dispatches on — both required, so no path falls through. */
export interface MatchHandlers<T, E, A, B> {
  readonly ok: (value: T) => A
  readonly err: (error: E) => B
}

/**
 * Consume both paths at once: run the `ok` handler on the value or the `err` handler on the
 * error, yielding one value (Design Report §3.4). This is the terminal step when a Result's
 * lane must end in a single value (a response, a render state); {@link unwrapOr} when only the
 * Ok side matters, {@link matchTag} when the error is tagged and each tag needs its own branch.
 * Dual: data-first `match(r, handlers)` or data-last `match(handlers)` in `pipe`.
 *
 * @example
 * ```ts
 * import { err, match, ok, type Result } from "@friday-friday/core"
 *
 * const label = (r: Result<number, string>) =>
 *   match(r, { ok: (n: number) => `got ${n}`, err: (e: string) => `failed: ${e}` })
 *
 * label(ok(2)) // => "got 2"
 * label(err("timeout")) // => "failed: timeout"
 * ```
 */
export const match: {
  <T, E, A, B>(handlers: MatchHandlers<T, E, A, B>): (r: Result<T, E>) => A | B
  <T, E, A, B>(r: Result<T, E>, handlers: MatchHandlers<T, E, A, B>): A | B
} = /*#__PURE__*/ dual((r: Result<unknown, unknown>, h: MatchHandlers<unknown, unknown, unknown, unknown>) =>
  r.ok ? call(h.ok, r.value) : call(h.err, r.error)
)

/**
 * The minimal shape {@link matchTag} requires of an error: anything with a string `_tag`.
 * Fixed-vocabulary errors satisfy it structurally — there is no base class, so wire-decoded
 * errors (plain JSON objects) dispatch exactly like in-process ones (Design Report §3.2).
 */
export interface Tagged {
  readonly _tag: string
}

/** One handler for `ok` plus one per `_tag` in `E` — exhaustive by construction. */
export type TagHandlers<T, E extends Tagged> =
  & { readonly ok: (value: T) => unknown }
  & { readonly [K in E["_tag"]]: (error: Extract<E, { readonly _tag: K }>) => unknown }

/**
 * Dispatch on a tagged error's `_tag`: one handler per tag in `E` plus the `ok` handler,
 * exhaustive by construction — adding a tag to the union breaks compilation until its handler
 * lands (Design Report §3.2, §3.4). Dispatch is structural, never `instanceof`, so
 * wire-decoded errors work; a runtime tag with NO handler (data rebuilt from the wire outside
 * `E`) throws `Panic` — a defect, not a silent miss (#60). Dual: data-first or data-last in
 * `pipe`.
 *
 * @example
 * ```ts
 * import { err, matchTag, NotFound, ok, type Result } from "@friday-friday/core"
 *
 * function page(r: Result<string, ReturnType<typeof NotFound>>): string {
 *   return matchTag(r, {
 *     ok: (html) => html,
 *     NotFound: (e) => `missing ${e.id ?? "resource"}`
 *   })
 * }
 *
 * page(ok("<h1>hi</h1>")) // => "<h1>hi</h1>"
 * page(err(NotFound({ id: "42" }))) // => "missing 42"
 * ```
 */
export const matchTag: {
  /** Data-first: `T`/`E` come from `r`; `NoInfer` keeps the handlers from polluting inference.
   * `E = never` default: a bare `Ok<number>` argument matches only the `Ok` branch, leaving `E`
   * uninferred — without the default it falls back to `Tagged` and demands every tag handler. */
  <T, E extends Tagged = never, H extends NoInfer<TagHandlers<T, E>> = NoInfer<TagHandlers<T, E>>>(
    r: Result<T, E>,
    handlers: H
  ): ReturnType<H[keyof H]>
  /** Data-last, unannotated handlers: `T`/`E` stay open here and unify where the returned function is applied. */
  <T, E extends Tagged, H extends TagHandlers<T, E>>(handlers: H): (r: Result<T, E>) => ReturnType<H[keyof H]>
  /** Data-last, annotated handlers (standalone `const f = matchTag({ ok: (n: number) => ... })`):
   * the strict overload rejects annotated params while `T` is unresolved (contravariance), so this
   * loose overload carries exhaustiveness through the returned function's `E` constraint instead. */
  <H extends { readonly ok: (value: any) => unknown } & { readonly [tag: string]: (error: any) => unknown }>(
    handlers: H
  ): <
    T extends H extends { readonly ok: (value: infer T2) => unknown } ? T2 : never,
    E extends Tagged & { readonly _tag: Exclude<keyof H, "ok"> & string }
  >(
    r: Result<T, E>
  ) => ReturnType<H[keyof H]>
} = /*#__PURE__*/ dual((r: Result<unknown, Tagged>, h: TagHandlers<unknown, Tagged>) => {
  if (r.ok) return call(h.ok, r.value)
  const tag = r.error._tag
  // A tag with no handler (rebuilt from the wire, or outside the type's E) is a defect (#60).
  // Own handlers only, never `ok`: an inherited `constructor`/`toString` or the `ok` handler must
  // not be dispatched to by a stray tag.
  if (tag === "ok" || !Object.hasOwn(h, tag)) throw new Panic(`matchTag: no handler for _tag ${tag}`)
  return call(h[tag]!, r.error)
})

/** No Option type: lift `T | null | undefined` into a Result, building the error lazily. */
export const fromNullable: {
  <E>(onNone: () => E): <T>(value: T) => Result<NonNullable<T>, E>
  <T, E>(value: T, onNone: () => E): Result<NonNullable<T>, E>
} = /*#__PURE__*/ dual((value: unknown, onNone: () => unknown) =>
  value == null ? err(call(onNone, undefined)) : ok(value)
)

/** All `Ok` → `Ok` of the values (tuple-aware); otherwise the first `Err` in input order (same object).
 *
 * Two overloads because TS can't do both jobs in one constraint: a variadic-tuple param forces
 * tuple inference for literals (a plain `const R extends ReadonlyArray<...>` mangles element
 * unions — TS infers only the `Err` branch per element), while a generic `ReadonlyArray` overload
 * handles array inputs (tuple params reject `Array<T>`: "no match at position 0").
 * Re-checked 2026-12-12 (#115): the const-param mangling no longer reproduces with literal
 * arrays on 7.0.2, 7.1.0-beta or 7.1.1-rc (the original [never, never] came from narrowed
 * inputs, see fda81cd); the overloads stay until the 7.1 stable re-check.
 */
export interface All {
  <R extends readonly [] | readonly [Result<unknown, unknown>, ...Array<Result<unknown, unknown>>]>(
    results: R
  ): Result<{ -readonly [K in keyof R]: InferOk<R[K]> }, InferErr<R[number]>>
  <T, E>(results: ReadonlyArray<Result<T, E>>): Result<Array<T>, E>
}

/** All `Ok` → `Ok` of the values (tuple-aware); otherwise the first `Err` in input order (same object).
 *
 * Two overloads because TS can't do both jobs in one constraint: a variadic-tuple param forces
 * tuple inference for literals (a plain `const R extends ReadonlyArray<...>` mangles element
 * unions — TS infers only the `Err` branch per element), while a generic `ReadonlyArray` overload
 * handles array inputs (tuple params reject `Array<T>`: "no match at position 0"). The
 * implementation is a concrete-typed function cast to `All` — a generic body cannot satisfy the
 * generic signature directly (unknown is not assignable to T), same trick as `dual`'s `any`.
 * Re-checked 2026-12-12 (#115): const-param mangling not reproducible on 7.0.2/7.1.0-beta/7.1.1-rc
 * (original observation was narrowed inputs, see fda81cd); overloads kept for the 7.1 stable re-check.
 */
export const all: All = /*#__PURE__*/ (
  results: ReadonlyArray<Result<unknown, unknown>>
): Result<Array<unknown>, unknown> => {
  const values: Array<unknown> = []
  for (const r of results) {
    if (!r.ok) return r
    values.push(r.value)
  }
  return ok(values)
  // The concrete impl cannot satisfy the mapped-tuple overload generically (unknown vs T) —
  // same reason dual() leans on `any`. Deliberate idiom, not a shortcut.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see comment above
}

/** The signature of {@link partition}: `[values, errors]`, each array keeping input order. */
export interface Partition {
  <T, E>(results: ReadonlyArray<Result<T, E>>): [Array<T>, Array<E>]
}

/** Split into `[values, errors]`, each in input order. */
export const partition: Partition = /*#__PURE__*/ <T, E>(
  results: ReadonlyArray<Result<T, E>>
): [Array<T>, Array<E>] => {
  const values: Array<T> = []
  const errors: Array<E> = []
  for (const r of results) {
    if (r.ok) values.push(r.value)
    else errors.push(r.error)
  }
  return [values, errors]
}

// ---------------------------------------------------------------------------
// pipe / flow — explicit overloads, no recursive types
// ---------------------------------------------------------------------------

/**
 * Thread a value through functions left to right — the style the dual combinators' data-last
 * forms are built for: `pipe(r, map(f), andThen(g))` reads top-to-bottom like the data flow
 * (Design Report §3.4). Explicit overloads up to 16 functions, never recursive types, so pipes
 * cannot trigger TS2589 instantiation-depth errors. Use {@link flow} instead to compose a
 * REUSABLE function before any value exists, or when the first step takes several arguments.
 *
 * @example
 * ```ts
 * import { andThen, err, map, ok, pipe } from "@friday-friday/core"
 *
 * const score = pipe(
 *   ok(2),
 *   map((n: number) => n * 10),
 *   andThen((n: number) => n > 15 ? ok(n) : err("too-low"))
 * )
 * score // => { ok: true, value: 20 }
 *
 * pipe(ok(1), map((n: number) => n * 10), andThen((n: number) => n > 15 ? ok(n) : err("too-low")))
 * // => { ok: false, error: "too-low" } — the same pipe, Err path
 * ```
 */
export function pipe<A>(a: A): A
export function pipe<A, B>(a: A, ab: (a: A) => B): B
export function pipe<A, B, C>(a: A, ab: (a: A) => B, bc: (b: B) => C): C
export function pipe<A, B, C, D>(a: A, ab: (a: A) => B, bc: (b: B) => C, cd: (c: C) => D): D
export function pipe<A, B, C, D, E>(a: A, ab: (a: A) => B, bc: (b: B) => C, cd: (c: C) => D, de: (d: D) => E): E
export function pipe<A, B, C, D, E, F>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F
): F
export function pipe<A, B, C, D, E, F, G>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G
): G
export function pipe<A, B, C, D, E, F, G, H>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H
): H
export function pipe<A, B, C, D, E, F, G, H, I>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I
): I
export function pipe<A, B, C, D, E, F, G, H, I, J>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J
): J
export function pipe<A, B, C, D, E, F, G, H, I, J, K>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K
): K
export function pipe<A, B, C, D, E, F, G, H, I, J, K, L>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L
): L
export function pipe<A, B, C, D, E, F, G, H, I, J, K, L, M>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L,
  lm: (l: L) => M
): M
export function pipe<A, B, C, D, E, F, G, H, I, J, K, L, M, N>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L,
  lm: (l: L) => M,
  mn: (m: M) => N
): N
export function pipe<A, B, C, D, E, F, G, H, I, J, K, L, M, N, O>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L,
  lm: (l: L) => M,
  mn: (m: M) => N,
  no: (n: N) => O
): O
export function pipe<A, B, C, D, E, F, G, H, I, J, K, L, M, N, O, P>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L,
  lm: (l: L) => M,
  mn: (m: M) => N,
  no: (n: N) => O,
  op: (o: O) => P
): P
export function pipe<A, B, C, D, E, F, G, H, I, J, K, L, M, N, O, P, Q>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L,
  lm: (l: L) => M,
  mn: (m: M) => N,
  no: (n: N) => O,
  op: (o: O) => P,
  pq: (p: P) => Q
): Q
export function pipe(a: unknown, ...fns: Array<(x: unknown) => unknown>): unknown {
  return fns.reduce((x, f) => f(x), a)
}

/**
 * Compose functions left to right into one reusable function: `flow(f, g)(x)` is `g(f(x))`;
 * the first function may take several arguments, the rest are unary (Design Report §3.4).
 * Explicit overloads up to 12 functions — no recursive types. Use {@link pipe} when you
 * already hold the value and want each step applied immediately; `flow` builds the pipeline
 * first (a module-level transform, an argument to another combinator).
 *
 * @example
 * ```ts
 * import { err, flow, ok, type Result } from "@friday-friday/core"
 *
 * const halve = flow(
 *   (n: number): Result<number, "odd"> => n % 2 === 0 ? ok(n / 2) : err("odd"),
 *   (r: Result<number, "odd">) => (r.ok ? `half: ${r.value}` : `refused: ${r.error}`)
 * )
 *
 * halve(10) // => "half: 5"
 * halve(5) // => "refused: odd"
 * ```
 */
export function flow<A extends ReadonlyArray<unknown>, B>(ab: (...a: A) => B): (...a: A) => B
export function flow<A extends ReadonlyArray<unknown>, B, C>(ab: (...a: A) => B, bc: (b: B) => C): (...a: A) => C
export function flow<A extends ReadonlyArray<unknown>, B, C, D>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D
): (...a: A) => D
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E
): (...a: A) => E
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F
): (...a: A) => F
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F, G>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G
): (...a: A) => G
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F, G, H>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H
): (...a: A) => H
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F, G, H, I>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I
): (...a: A) => I
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F, G, H, I, J>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J
): (...a: A) => J
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F, G, H, I, J, K>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K
): (...a: A) => K
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F, G, H, I, J, K, L>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L
): (...a: A) => L
export function flow<A extends ReadonlyArray<unknown>, B, C, D, E, F, G, H, I, J, K, L, M>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J,
  jk: (j: J) => K,
  kl: (k: K) => L,
  lm: (l: L) => M
): (...a: A) => M
export function flow(
  first: (...args: Array<unknown>) => unknown,
  ...rest: Array<(x: unknown) => unknown>
): (...args: Array<unknown>) => unknown {
  return (...args) => rest.reduce((x, f) => f(x), first(...args))
}
