/**
 * `@friday-friday/core/gen` — opt-in do-notation (RFC-0001 §4, Design Report §3.5).
 *
 * Plain Results can't carry `[Symbol.iterator]` without becoming non-JSON-clean, so `gen`
 * drives a user generator whose `yield*` delegations go through the `$()` wrapper: the wrapper
 * yields the Err envelope for `gen` to short-circuit on, or immediately returns the Ok value.
 * Results stay pure data — the wire contracts hold for every output.
 *
 * `$()` iterators are one-shot (a Generator is consumed once); create a fresh `$()` per use.
 * Short-circuit note: `gen`/`genAsync` return the Err envelope WITHOUT calling `iterator.return()`,
 * so a user body's `finally` cleanup does not run on the Err path — keep `finally`-worthy work
 * out of generator bodies (use tryAsync/retry for resource safety).
 * Prefer plain `async/await` with early returns for flows of fewer than ~4 steps — generators
 * cost stack-trace quality and some inference time.
 */

import { type AsyncResult, type Err, ok, Panic, type Result, toPanic } from "./index.ts"

/** The error channel extracted from a yielded `Err` envelope. `Err<any>` here is the deliberate
 * idiom documented on `dual()` in index.ts: the envelope is returned verbatim, never sniffed. */
type YieldedError<Y> = Y extends Err<infer E> ? E : never

/**
 * Wrap a Result so it can be consumed by `yield*` inside a `gen`/`genAsync` body.
 * One-shot: the returned Generator is consumed by exactly one `yield*` delegation.
 */
export function $<T, E>(r: Result<T, E>): Generator<Err<E>, T, unknown> {
  return (function*() {
    if (r.ok) return r.value
    // Yield hands the Err envelope to `gen`, which short-circuits and never resumes this
    // generator; a manual resume (misuse) throws instead of producing a bogus value.
    yield r
    throw new Panic("a $() iterator was resumed after yielding; drive it via gen/genAsync only")
  })()
}

/**
 * Drive a sync generator body through `$()`: each `yield* $(r)` either unwraps an Ok value
 * into the body or short-circuits the whole `gen` on the first Err — returned as the SAME
 * envelope object, and the body never resumes past that yield (Design Report §3.5, RFC-0001
 * §4). Results themselves carry no iterator, so they stay pure JSON-safe data. Reach for it
 * when a flow of ~4+ sequential Results reads worse than its `andThen` chain; below that,
 * plain `if (!r.ok) return r` keeps better stack traces and faster inference.
 *
 * Trap: the Err path does NOT run the body's `finally` blocks (the iterator is never resumed
 * after the short-circuit) — keep resource cleanup out of generator bodies (module header).
 *
 * Inference: the body's error type comes from its `yield* $(…)` arguments and nothing else, at
 * any number of steps, and a body with no `yield*` infers `Result<T, never>`. `$` infers `E`
 * from the argument's declared type and `ok()` is declared to return `Ok<T>`, so one
 * `yield* $(ok(1))` — first, last, or between real-error steps — turns the whole result into
 * `Result<T, unknown>`: a value that cannot fail needs no `yield*`. If such a step must stay,
 * annotate the generator's return type (`Generator<Err<E>, T, unknown>`) or the type arguments
 * (`gen<Err<E>, T>(…)`). Identical on TS 6.0.3, 7.0.2 and 7.1.0-beta (probed 2026-12-12) —
 * 7.1 stable not yet probed — U.
 *
 * @example
 * ```ts
 * import { err, NotFound, ok, type Result } from "@friday-friday/core"
 * import { $, gen } from "@friday-friday/core/gen"
 *
 * const findUser = (id: string): Result<{ profile: string }, ReturnType<typeof NotFound>> =>
 *   id === "1" ? ok({ profile: "admin" }) : err(NotFound({ id }))
 *
 * const good = gen(function*() {
 *   const user = yield* $(findUser("1"))
 *   return user.profile
 * })
 * good // => { ok: true, value: "admin" }
 *
 * const bad = gen(function*() {
 *   const user = yield* $(findUser("9"))
 *   return user.profile
 * })
 * bad // => Err(NotFound({ id: "9" })) — the body never resumes past the yield
 * ```
 */
export function gen<Y extends Err<any>, T>(f: () => Generator<Y, T>): Result<T, YieldedError<Y>> {
  try {
    const iterator = f()
    const step = iterator.next()
    if (step.done) return ok(step.value)
    // Short-circuit on the first yield: it can only be an Err envelope ($ returns Ok values
    // via the generator's return channel, never via yield). Identity is preserved.
    return step.value
  } catch (e) {
    throw toPanic(e)
  }
}

/**
 * The async twin of {@link gen}: drive an `async function*` body whose steps await I/O via
 * `yield* $(await step)`, short-circuiting on the first Err with the same envelope object
 * (Design Report §3.5). The same traps apply as {@link gen}: `finally` blocks in the body do
 * not run on the Err path, and a throwing body is a defect (`Panic`). The inference rule is
 * the same too — annotate `AsyncGenerator<Err<E>, T, unknown>` or `genAsync<Err<E>, T>(…)`
 * when a step cannot fail.
 *
 * @example
 * ```ts
 * import { type AsyncResult, err, ok } from "@friday-friday/core"
 * import { $, genAsync } from "@friday-friday/core/gen"
 *
 * const findProfile = (id: string): AsyncResult<string, "NotFound"> =>
 *   Promise.resolve(id === "1" ? ok("admin") : err("NotFound"))
 *
 * const good = await genAsync(async function*() {
 *   const id = yield* $(await findProfile("1"))
 *   return `profile:${id}`
 * })
 * good // => { ok: true, value: "profile:admin" }
 *
 * const bad = await genAsync(async function*() {
 *   const id = yield* $(await findProfile("9"))
 *   return `profile:${id}`
 * })
 * bad // => { ok: false, error: "NotFound" } — the body never resumes past the yield
 * ```
 */
export function genAsync<Y extends Err<any>, T>(
  f: () => AsyncGenerator<Y, T>
): AsyncResult<T, YieldedError<Y>> {
  const drive = async (): Promise<Result<T, YieldedError<Y>>> => {
    try {
      const iterator = f()
      const step = await iterator.next()
      if (step.done) return ok(step.value)
      return step.value
    } catch (e) {
      throw toPanic(e)
    }
  }
  return drive()
}
