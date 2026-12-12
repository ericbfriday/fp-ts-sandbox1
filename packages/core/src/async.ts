/**
 * `@friday-friday/core/async` — the async subpath (RFC-0001 §4).
 *
 * - Inputs accept `Result | Promise<Result>` where sensible; every function returns
 *   `Promise<Result>` (`AsyncResult`).
 * - Defects stay defects (IDEA §4.3): a callback, thunk, mapper or predicate that throws or
 *   rejects, and an input promise that rejects, propagates as `Panic` (via core's `toPanic`; an
 *   existing `Panic` passes through as the same instance), never as `Err`. Contract-tested in
 *   `test/defects.test.ts` across the sync, `/async` and `/gen` lanes.
 * - Plain data in, plain data out: outputs survive `JSON` and `structuredClone` unchanged.
 * - Signals (RFC §4 "all accept `{ signal }`", Design Report §3.6; see the RFC errata and the
 *   2026-11-16 decisions note):
 *   - cancellation-capable helpers take `{ signal }` and FORWARD it into the user callback/thunk
 *     so underlying work can actually observe cancellation: `allAsync`, `mapConcurrent`,
 *     `retry`, `timeout`, `tryAsync`;
 *   - pure duals (`mapAsync`, `andThenAsync`, `orElseAsync`, `tapAsync`, `tapErrAsync`) perform
 *     no cancellation of their own; callers bind their signal inside the callback closure.
 * - Abort semantics (documented choices):
 *   - `timeout()` translates a timeout abort into `Err(Timeout)`;
 *   - a *user* signal abort is a defect: `Panic(abort reason)`; a signal that is ALREADY aborted
 *     short-circuits `allAsync`, `mapConcurrent`, `retry` and `timeout` before any user code runs;
 *   - `retry()` is the exception: an abort mid-retry (between attempts, during a delay, or during
 *     an attempt whose fn rejects WITH the abort: `signal.reason` or an `AbortError`) returns the
 *     *last* `Err` when one exists (the domain error that got us here), and throws `Panic` only if
 *     nothing had settled yet. Any other throw after the abort is still a defect (`Panic`).
 */

import { type AsyncResult, err, ok, type Result, Timeout, toPanic, type TryOptions } from "./index.ts"
import { call, callAsync, dual } from "./internal.ts"

/** A `Result` that may already be wrapped in a promise. */
type AsyncInput<T, E> = Result<T, E> | Promise<Result<T, E>>

/** A value that may be produced synchronously or asynchronously. */
type MaybePromise<V> = V | Promise<V>

/**
 * The `{ signal }` every cancellation-capable helper accepts (Design Report §3.6). Helpers that
 * can cancel FORWARD it into the user callback so underlying work can observe abort:
 * `allAsync`, `mapConcurrent`, `retry`, `timeout`, `tryAsync`. The pure duals below perform no
 * cancellation of their own — bind a signal inside the callback closure instead (RFC errata and
 * the 2026-11-16 decisions note). A USER abort is a defect (`Panic`) in `allAsync`,
 * `mapConcurrent` and `timeout`; `retry` returns the last `Err` when one has settled (mid-retry
 * only — aborting before any attempt settles is a defect); `tryAsync` only forwards the signal,
 * and its rejection goes through `catch` like any other. Each helper's doc states its own
 * semantics.
 */
export interface SignalOptions {
  readonly signal?: AbortSignal
}

// ---------------------------------------------------------------------------
// Async-aware duals of the sync combinators (pure: no cancellation of their own)
// ---------------------------------------------------------------------------

/** The dual signature of {@link mapAsync}: data-last `mapAsync(f)` for `pipe`, data-first `mapAsync(r, f)`. */
export interface MapAsync {
  <T, U>(f: (value: T) => MaybePromise<U>): <E = never>(r: AsyncInput<T, E>) => AsyncResult<U, E>
  <T, U, E = never>(r: AsyncInput<T, E>, f: (value: T) => MaybePromise<U>): AsyncResult<U, E>
}

/**
 * The async twin of {@link map}: await the input (a `Result` or a `Promise<Result>`), then
 * await `f` on the Ok value — an Err passes through untouched (RFC-0001 §4). Use it to step
 * into async work mid-flow; when `f` returns a Result use {@link andThenAsync}, and to observe
 * without changing anything use {@link tapAsync}. Pure: no cancellation of its own (see
 * {@link SignalOptions}); a throwing or rejecting `f`, or a rejecting input promise, is a
 * defect — `Panic`, never `Err` (RFC-0001 §3).
 *
 * @example
 * ```ts
 * import { err, ok, pipe } from "@friday-friday/core"
 * import { mapAsync } from "@friday-friday/core/async"
 *
 * const name = async (id: number): Promise<string> => `user-${id}`
 *
 * await pipe(Promise.resolve(ok(1)), mapAsync(name)) // => { ok: true, value: "user-1" }
 * await pipe(Promise.resolve(err("bad")), mapAsync(name)) // => { ok: false, error: "bad" }
 * ```
 */
export const mapAsync: MapAsync = /*#__PURE__*/ dual(
  (r: AsyncInput<unknown, unknown>, f: (value: unknown) => unknown): Promise<Result<unknown, unknown>> =>
    callAsync(async () => {
      const res = await r
      return res.ok ? ok(await f(res.value)) : res
    })
)

/** The dual signature of {@link andThenAsync}: data-last `andThenAsync(f)` for `pipe`, data-first `(r, f)`. */
export interface AndThenAsync {
  <T, U, E2>(f: (value: T) => AsyncInput<U, E2>): <E = never>(r: AsyncInput<T, E>) => AsyncResult<U, E | E2>
  <T, U, E = never, E2 = never>(r: AsyncInput<T, E>, f: (value: T) => AsyncInput<U, E2>): AsyncResult<U, E | E2>
}

/**
 * The async twin of {@link andThen}: chain a step whose Result may come from I/O, passed
 * directly or as a promise; the error union grows by `|` (`E | E2`) and the first Err
 * short-circuits untouched (RFC-0001 §4). Use {@link mapAsync} when the step returns a plain
 * value. A throwing or rejecting callback is a defect (`Panic`), never an `Err`.
 *
 * @example
 * ```ts
 * import { type AsyncResult, err, ok, pipe } from "@friday-friday/core"
 * import { andThenAsync } from "@friday-friday/core/async"
 *
 * const findProfile = (id: string): AsyncResult<string, "NotFound"> =>
 *   Promise.resolve(id === "1" ? ok("admin") : err("NotFound"))
 *
 * await pipe(ok("1"), andThenAsync(findProfile)) // => { ok: true, value: "admin" }
 * await pipe(ok("9"), andThenAsync(findProfile)) // => { ok: false, error: "NotFound" }
 * ```
 */
export const andThenAsync: AndThenAsync = /*#__PURE__*/ dual(
  (
    r: AsyncInput<unknown, unknown>,
    f: (value: unknown) => AsyncInput<unknown, unknown>
  ): Promise<Result<unknown, unknown>> =>
    callAsync(async () => {
      const res = await r
      return res.ok ? await f(res.value) : res
    })
)

/** The dual signature of {@link orElseAsync}: data-last `orElseAsync(f)` for `pipe`, data-first `(r, f)`. */
export interface OrElseAsync {
  <E, U, E2>(f: (error: E) => AsyncInput<U, E2>): <T>(r: AsyncInput<T, E>) => AsyncResult<T | U, E2>
  <T, E, U, E2>(r: AsyncInput<T, E>, f: (error: E) => AsyncInput<U, E2>): AsyncResult<T | U, E2>
}

/**
 * The async twin of {@link orElse}: recover from an Err with a fallback Result (a promise of
 * one is fine, e.g. a second store lookup); an Ok passes through untouched (RFC-0001 §4). The
 * `/async` lane has no `mapErrAsync` — to only relabel the error, `await` first and use the
 * sync {@link mapErr}. A throwing or rejecting callback is a defect (`Panic`).
 */
export const orElseAsync: OrElseAsync = /*#__PURE__*/ dual(
  (
    r: AsyncInput<unknown, unknown>,
    f: (error: unknown) => AsyncInput<unknown, unknown>
  ): Promise<Result<unknown, unknown>> =>
    callAsync(async () => {
      const res = await r
      return res.ok ? res : await f(res.error)
    })
)

/** The dual signature of {@link tapAsync}: data-last `tapAsync(f)` for `pipe`, data-first `(r, f)`. */
export interface TapAsync {
  <T>(f: (value: T) => MaybePromise<void>): <E = never>(r: AsyncInput<T, E>) => AsyncResult<T, E>
  <T, E = never>(r: AsyncInput<T, E>, f: (value: T) => MaybePromise<void>): AsyncResult<T, E>
}

/**
 * Await an effect on the Ok value (logging, metrics, a cache write) and pass the same Result
 * through — the async twin of {@link tap} (RFC-0001 §4). Use it instead of {@link mapAsync}
 * when the step's return value is discarded: nothing is wrapped or replaced, so the type stays
 * `AsyncResult<T, E>`. Runs on the Ok branch only; a rejected callback is a defect (`Panic`).
 */
export const tapAsync: TapAsync = /*#__PURE__*/ dual(
  (r: AsyncInput<unknown, unknown>, f: (value: unknown) => unknown): Promise<Result<unknown, unknown>> =>
    callAsync(async () => {
      const res = await r
      if (res.ok) await f(res.value)
      return res
    })
)

/** The dual signature of {@link tapErrAsync}: data-last `tapErrAsync(f)` for `pipe`, data-first `(r, f)`. */
export interface TapErrAsync {
  <E>(f: (error: E) => MaybePromise<void>): <T = never>(r: AsyncInput<T, E>) => AsyncResult<T, E>
  <T, E>(r: AsyncInput<T, E>, f: (error: E) => MaybePromise<void>): AsyncResult<T, E>
}

/**
 * Await an effect on the Err's error (log it, bump a counter, report to telemetry) and pass the
 * same Result through — the async twin of {@link tapErr} (RFC-0001 §4). Runs on the Err branch
 * only; a rejected callback is a defect (`Panic`), it does not change the failure.
 */
export const tapErrAsync: TapErrAsync = /*#__PURE__*/ dual(
  (r: AsyncInput<unknown, unknown>, f: (error: unknown) => unknown): Promise<Result<unknown, unknown>> =>
    callAsync(async () => {
      const res = await r
      if (!res.ok) await f(res.error)
      return res
    })
)

// ---------------------------------------------------------------------------
// Concurrency
// ---------------------------------------------------------------------------

/** The signature of {@link allAsync}: every thunk runs concurrently and receives `opts.signal`. */
export interface AllAsync {
  <T, E>(
    thunks: ReadonlyArray<(signal?: AbortSignal) => AsyncResult<T, E>>,
    opts?: SignalOptions
  ): AsyncResult<Array<T>, E>
}

/**
 * Run every thunk concurrently (each receives `opts.signal`); select the first `Err` in INPUT
 * order. Defects reject immediately; an already-aborted signal is a defect (`Panic`). Use it
 * when you already have the thunks and want all of them in flight at once; use
 * {@link mapConcurrent} to map over plain inputs under a concurrency limit — both pick the
 * first Err by input position, not by which settles first.
 *
 * @example
 * ```ts
 * import { type AsyncResult, err, ok } from "@friday-friday/core"
 * import { allAsync } from "@friday-friday/core/async"
 *
 * const r = await allAsync([
 *   async () => ok(1),
 *   async (): AsyncResult<number, string> => err("second failed")
 * ])
 * r // => Err("second failed") — the first Err in INPUT order, even if it settles last
 * ```
 */
export const allAsync: AllAsync = /*#__PURE__*/ async <T, E>(
  thunks: ReadonlyArray<(signal?: AbortSignal) => AsyncResult<T, E>>,
  opts?: SignalOptions
): Promise<Result<Array<T>, E>> => {
  if (opts?.signal?.aborted) throw toPanic(opts.signal.reason ?? "aborted")
  const settled = await Promise.all(thunks.map((thunk) => callAsync(() => thunk(opts?.signal))))
  const values: Array<T> = []
  for (const r of settled) {
    if (!r.ok) return r
    values.push(r.value)
  }
  return ok(values)
}

/**
 * Options for {@link mapConcurrent}: at most `limit` mapper invocations in flight, each
 * receiving `signal`. Any `limit` below 1 (or non-finite) falls back to 1, so the run stays
 * sequential rather than unbounded.
 */
export interface MapConcurrentOptions {
  /** Maximum concurrently in-flight mapper invocations; non-finite values fall back to 1. */
  readonly limit: number
  readonly signal?: AbortSignal
}

/** The signature of {@link mapConcurrent} — an `allAsync` with a concurrency limit over plain inputs. */
export interface MapConcurrent {
  <T, U, E>(
    inputs: ReadonlyArray<T>,
    mapper: (input: T, index: number, signal?: AbortSignal) => AsyncResult<U, E>,
    opts: MapConcurrentOptions
  ): AsyncResult<Array<U>, E>
}

/**
 * Map `mapper` over `inputs` with at most `opts.limit` in flight; select the first `Err` in
 * INPUT order. Runs to completion (an early `Err` does not abort in-flight work) — documented
 * choice for v1. A defect is different: after the first `Panic` (a mapper throws or rejects, or
 * the signal aborts before a launch) no new mapper is launched; mappers already in flight run out
 * and the returned promise rejects with that `Panic`. `opts.signal` is forwarded to the mapper
 * (3rd arg); an already-aborted signal, or aborting before a launch, is a defect
 * (`Panic(abort reason)`).
 *
 * @example
 * ```ts
 * import { err, ok, type Result } from "@friday-friday/core"
 * import { mapConcurrent } from "@friday-friday/core/async"
 *
 * const r = await mapConcurrent(
 *   [1, 2, 3, 4],
 *   (n: number) => new Promise<Result<number, string>>((resolve) => setTimeout(() => resolve(ok(n * 2)), 5)),
 *   { limit: 2 }
 * )
 * r // => { ok: true, value: [2, 4, 6, 8] } — results keep input order under the limit
 *
 * const e = await mapConcurrent(
 *   [1, 2, 3],
 *   async (n: number) => (n === 2 ? err("second failed") : ok(n)),
 *   { limit: 3 }
 * )
 * e // => { ok: false, error: "second failed" } — the first Err in INPUT order
 * ```
 */
export const mapConcurrent: MapConcurrent = /*#__PURE__*/ async <T, U, E>(
  inputs: ReadonlyArray<T>,
  mapper: (input: T, index: number, signal?: AbortSignal) => AsyncResult<U, E>,
  opts: MapConcurrentOptions
): Promise<Result<Array<U>, E>> => {
  if (opts.signal?.aborted) throw toPanic(opts.signal.reason ?? "aborted")
  const floored = Math.floor(opts.limit)
  const limit = Number.isFinite(floored) ? Math.max(1, floored) : 1
  const results: Array<Result<U, E>> = new Array(inputs.length)
  let next = 0
  const worker = async (): Promise<void> => {
    try {
      while (next < inputs.length) {
        if (opts.signal?.aborted) throw toPanic(opts.signal.reason ?? "aborted")
        const index = next++
        results[index] = await callAsync(() => mapper(inputs[index]!, index, opts.signal))
      }
    } catch (panic) {
      // A defect stops the run (#60): exhaust the shared cursor so no worker launches a new mapper.
      next = inputs.length
      throw panic
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, inputs.length) }, worker))
  const values: Array<U> = []
  for (const r of results) {
    if (!r.ok) return r
    values.push(r.value)
  }
  return ok(values)
}

// ---------------------------------------------------------------------------
// Retry / timeout — cancellation and resource safety (Design Report §3.6)
// ---------------------------------------------------------------------------

/**
 * Options for {@link retry}. Watch the count: `times` is the number of RETRIES after the first
 * attempt, so `{ times: 3 }` makes up to 4 calls. Aborting mid-retry returns the LAST `Err`
 * instead of defecting — the one place a user abort is not a `Panic` (see the `signal` field).
 */
export interface RetryOptions<E> {
  /** Number of RETRIES after the first attempt (total attempts = times + 1). */
  readonly times: number
  /** Fixed ms between attempts, or `"exponential"` for 250ms * 2^attempt backoff. */
  readonly delay?: number | "exponential"
  /** Keep retrying only while this returns true for the latest `Err`. */
  readonly while?: (e: E) => boolean
  /** Aborting mid-retry returns the LAST `Err` (see module doc); checked before each delay/attempt. */
  readonly signal?: AbortSignal
}

/** The signature of {@link retry}: retries on `Err` values only — a defect (`Panic`) is never retried. */
export interface Retry {
  <T, E>(fn: (signal?: AbortSignal) => AsyncResult<T, E>, opts: RetryOptions<E>): AsyncResult<T, E>
}

/**
 * Retry on `Err` VALUES only — a defect (`Panic`) propagates immediately, never retried.
 * `opts.signal` is forwarded to `fn`; `delay: "exponential"` = 250ms * 2^attempt.
 * Abort semantics: see `RetryOptions.signal`.
 *
 * @example
 * ```ts
 * import { err, ok } from "@friday-friday/core"
 * import { retry } from "@friday-friday/core/async"
 *
 * let attempts = 0
 * const r = await retry(async () => {
 *   attempts++
 *   return attempts < 3 ? err("flaky") : ok("data")
 * }, { times: 5, delay: 10 })
 * r // => { ok: true, value: "data" } — 3 calls total; `times: 5` would allow 6
 * ```
 */
export const retry: Retry = /*#__PURE__*/ async <T, E>(
  fn: (signal?: AbortSignal) => AsyncResult<T, E>,
  opts: RetryOptions<E>
): Promise<Result<T, E>> => {
  // Defects (any throw or rejection) are wrapped as Panic and NEVER retried; an existing Panic
  // passes through untouched (no double-wrap). The wrapper throws through the loop, out of `retry`.
  const attempt = (): Promise<Result<T, E>> => callAsync(() => fn(opts.signal))
  // Abort before anything settled: there is no last Err to return, so this is a defect.
  if (opts.signal?.aborted) throw toPanic(opts.signal.reason ?? "aborted")
  let result = await attempt()
  for (let attemptNo = 0; !result.ok && attemptNo < opts.times; attemptNo++) {
    if (opts.while && !call(opts.while, result.error)) break
    if (opts.signal?.aborted) return result
    if (opts.delay !== undefined) {
      const ms = opts.delay === "exponential" ? 250 * 2 ** attemptNo : opts.delay
      try {
        await sleep(ms, opts.signal)
      } catch {
        return result
      }
      if (opts.signal?.aborted) return result
    }
    try {
      result = await fn(opts.signal)
    } catch (cause) {
      // A signal-honouring fn rejects with the abort when aborted mid-attempt: that is the abort,
      // not a new defect, so the last Err (the domain error that got us here) wins, per the
      // module doc. Any OTHER throw, even after the abort, is a real defect and surfaces.
      if (opts.signal?.aborted && isAbortOf(cause, opts.signal)) return result
      throw toPanic(cause)
    }
  }
  return result
}

/**
 * Is `cause` the abort of `signal` itself: its `reason` (what `fetch` and `reject(signal.reason)`
 * reject with), or an `AbortError` (what libraries that mint their own abort error reject with)?
 * Total: a hostile `cause` (revoked Proxy, throwing `name` getter) is not an abort.
 */
const isAbortOf = (cause: unknown, signal: AbortSignal): boolean => {
  try {
    return cause === signal.reason || (cause instanceof Error && cause.name === "AbortError")
  } catch {
    return false
  }
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(toPanic(signal?.reason ?? "aborted"))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })

/**
 * Options for {@link timeout}: the user `signal` is combined with the timeout signal via
 * `AbortSignal.any`, and the COMBINED signal is the one forwarded into the thunk.
 */
export interface TimeoutOptions {
  readonly signal?: AbortSignal
}

/** The signature of `timeout()`. Its `Timeout` is core root's (ADR-0005); `/async` does not export it (#92). */
export interface TimeoutFn {
  <T, E>(
    thunk: (signal?: AbortSignal) => AsyncResult<T, E>,
    ms: number,
    opts?: TimeoutOptions
  ): AsyncResult<T, E | Timeout>
}

/**
 * Bound a thunk by `ms` via `AbortSignal.timeout`, composed with an optional user signal via
 * `AbortSignal.any`. The COMBINED signal is forwarded into the thunk so underlying work can
 * observe cancellation. Timing out yields `Err(Timeout({ ms }))`; a USER signal abort is a
 * defect (`Panic(abort reason)`), and an already-aborted one short-circuits without running the
 * thunk; an invalid `ms` is a `Panic`; thunk defects propagate as `Panic`.
 *
 * @example
 * ```ts
 * import { ok, type Result } from "@friday-friday/core"
 * import { timeout } from "@friday-friday/core/async"
 *
 * const slow = async (): Promise<Result<string, never>> => {
 *   await new Promise((resolve) => setTimeout(resolve, 100))
 *   return ok("done")
 * }
 *
 * const r = await timeout(slow, 20)
 * r // => Err(Timeout({ ms: 20 }))
 * ```
 */
export const timeout: TimeoutFn = /*#__PURE__*/ async <T, E>(
  thunk: (signal?: AbortSignal) => AsyncResult<T, E>,
  ms: number,
  opts?: TimeoutOptions
): Promise<Result<T, E | Timeout>> => {
  const signal = opts?.signal
  // Already aborted: short-circuit like allAsync/retry, never running the thunk.
  if (signal?.aborted) throw toPanic(signal.reason ?? "aborted")
  // An invalid `ms` (e.g. negative or NaN) is a caller bug: the platform's own validation error
  // from `AbortSignal.timeout` becomes the Panic's cause.
  const timeoutSignal = call((delay: number) => AbortSignal.timeout(delay), ms)
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  let settled = false
  const abortPromise = new Promise<never>((_, reject) => {
    combined.addEventListener(
      "abort",
      () => {
        if (!settled) reject(toPanic(combined.reason ?? "aborted"))
      },
      { once: true }
    )
  })
  abortPromise.catch(() => {}) // never an unhandled rejection when the thunk wins the race
  try {
    const result = await Promise.race([Promise.resolve(thunk(combined)), abortPromise])
    settled = true
    return result
  } catch (cause) {
    settled = true
    if (timeoutSignal.aborted && !signal?.aborted) return err(Timeout({ ms }))
    throw toPanic(cause)
  }
}

// ---------------------------------------------------------------------------
// Boundary triage (async half, RFC-0001 §3)
// ---------------------------------------------------------------------------

/** The signature of {@link tryAsync} — the async half of boundary triage (RFC-0001 §3, Design Report §3.3). */
export interface TryAsync {
  <T, E>(fn: (signal?: AbortSignal) => Promise<T>, opts: TryOptions<E>): AsyncResult<T, E>
}

/**
 * Run `fn` (a raw promise from a vendor client or `fetch`) and triage every rejection at the
 * boundary (RFC-0001 §3, Design Report §3.3): `opts.rethrow` runs FIRST so framework sentinels
 * (Next.js `redirect()`/`notFound()`) propagate untouched — they are control flow, not errors;
 * then `opts.catch` maps the cause to a domain error, and returning `undefined` means "defect",
 * rethrown as `Panic`. `opts.signal` is forwarded into `fn` so underlying work can observe
 * cancellation. A fulfilled `fn` is `Ok`; only `catch` can produce an `Err`.
 *
 * @example
 * ```ts
 * import { NetworkError } from "@friday-friday/core"
 * import { tryAsync } from "@friday-friday/core/async"
 *
 * const r = await tryAsync(async () => {
 *   throw new Error("ECONNREFUSED")
 * }, {
 *   catch: (cause) =>
 *     cause instanceof Error && cause.message.startsWith("ECONN")
 *       ? NetworkError({ reason: cause.message })
 *       : undefined // anything else is a defect: rethrown as Panic
 * })
 * r // => Err(NetworkError({ reason: "ECONNREFUSED" }))
 * ```
 */
export const tryAsync: TryAsync = async <T, E>(
  fn: (signal?: AbortSignal) => Promise<T>,
  opts: TryOptions<E>
): Promise<Result<T, E>> => {
  try {
    return ok(await fn(opts.signal))
  } catch (cause) {
    opts.rethrow?.(cause)
    const mapped = call(opts.catch, cause)
    if (mapped === undefined) throw toPanic(cause)
    return err(mapped)
  }
}
