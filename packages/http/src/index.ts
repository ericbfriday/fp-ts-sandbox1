/**
 * `@friday-friday/http` — HTTP client adapter (Design Report §5.9).
 *
 * `fetchResult(url, { schema, signal, timeoutMs, retries })` returns
 * `AsyncResult<T, HttpError | NetworkError | Timeout | ValidationFailure>`. With `opts.schema`,
 * the schema's Standard Schema output drives `T` (the call infers it, and a disagreeing explicit
 * type argument is TS2322 — decision note 2026-12-14-fetchresult-schema-typing); without one,
 * `T` is the caller's raw-JSON contract (`unknown` unless you write it).
 *
 * Round-trip contract: a non-2xx `application/problem+json` (RFC 9457) body is kept raw on
 * `HttpError.problem`, and `reconstruct()` rebuilds the server's tagged error from it through
 * core's wire parse-back (`@friday-friday/core/wire` `fromWire`, RFC-0001 §6), the same module
 * every producer builds the body with, so the round-trip is lossless by construction.
 *
 * Abort semantics follow core (IDEA §4.3, `/async` module doc): a user abort rejects with `Panic`
 * and is never retried; `Timeout` means the `timeoutMs` timer fired, nothing else.
 *
 * Vocabulary (ADR-0005, #90): `NetworkError{reason?}` and `Timeout{ms?}` are core's fixed
 * infrastructure tags; import them from `@friday-friday/core` (http re-exports neither, #64).
 * `fetchResult` always fills `reason` and `ms`, but a `NetworkError` rebuilt from a server's
 * problem body has neither: core `/wire` sends infrastructure tags as tag + status only.
 * `HttpError` is http's own adapter tag.
 */
import {
  type AsyncResult,
  err,
  type ErrorFactory,
  NetworkError,
  ok,
  type Result,
  taggedError,
  Timeout,
  toPanic
} from "@friday-friday/core"
import { fromWire, type WireError } from "@friday-friday/core/wire"
import { parseAsync, type StandardSchemaV1, type ValidationFailure } from "@friday-friday/schema"

/** RFC 9457 problem+json body, as received. `tag` is our extension carrying the server error `_tag`. */
export interface ProblemBody {
  readonly type?: string
  readonly title?: string
  readonly status?: number
  readonly detail?: string
  /** Our extension: the `_tag` of the error the server reduced to this problem. */
  readonly tag?: string
  readonly [key: string]: unknown
}

/**
 * Adapter tag for a completed response with a non-2xx status: `{ _tag, status, problem? }`.
 * `problem` is the parsed `application/problem+json` body when the server sent one (any JSON
 * object with a string `type`/`title`/`tag` member); pass it to {@link reconstruct} to rebuild
 * the server's tagged error (Design Report §5.9). 4xx/5xx are terminal: `retries` never re-fires.
 */
export const HttpError: ErrorFactory<"HttpError", { readonly status: number; readonly problem?: ProblemBody }> =
  taggedError(
    "HttpError"
  )<{ readonly status: number; readonly problem?: ProblemBody }>()
export type HttpError = ReturnType<typeof HttpError>

/** http's adapter tag plus core's infrastructure tags and schema's `ValidationFailure` (ADR-0005). */
export type FetchError = HttpError | NetworkError | Timeout | ValidationFailure

/**
 * Rebuild the server's tagged error from a problem+json body by delegating to core's wire
 * parse-back (`fromWire`, RFC-0001 §6; decision note 2026-11-17-core-wire-subpath), so the
 * round-trip with every producer (next `toResponse`, hono `problem`) is lossless: `_tag` from
 * `tag`, `message` from `detail`, safe props, and props that collided with reserved members
 * (carried in `shadowed`). A problem without `tag` falls back to core's status inverse
 * (`404 → NotFound`, …). Returns `null` when the body can't be attributed to a tag.
 */
export function reconstruct(problem: ProblemBody | undefined): WireError | null {
  return fromWire(problem) ?? null
}

/** Structural probe of an untrusted JSON body (no cast: `Reflect.get` reads any object). */
const isProblemBody = (body: unknown): body is ProblemBody =>
  typeof body === "object" && body !== null &&
  ["type", "title", "tag"].some((k) => typeof Reflect.get(body, k) === "string")

/**
 * Options for {@link fetchResult}: `schema` decodes the 2xx body with any Standard Schema and
 * drives `T` — a call with a schema infers the schema's output type, and an explicit type
 * argument that disagrees with it is TS2322 (decision note 2026-12-14-fetchresult-schema-typing);
 * `signal` aborts (a user abort rejects with `Panic` — a defect — and is never retried);
 * `timeoutMs` is a per-attempt timer whose firing alone is `Err(Timeout{ms})`; `retries` re-fires
 * only on transport failures (`NetworkError`/`Timeout`), never on 4xx/5xx or aborts.
 */
export interface FetchOptions<T = unknown> {
  /**
   * Standard Schema validated against a 2xx JSON body (via `@friday-friday/schema`). Its output
   * type drives `T`: the call infers it, and an explicit type argument disagreeing with the
   * schema is a compile error (TS2322) — the unchecked assertion this option used to be is gone.
   * A spec-legal vendor with no `types` property (validate-only) still compiles and infers the
   * default `T = unknown`. One documented gap: 204/205 carry no content (RFC 9110), so they
   * answer `Ok(undefined)` before any schema runs — a schema-bearing call to such a response is
   * typed as the schema's output while the runtime value is `Ok(undefined)`. The mismatch is
   * documented, not widened (the README's 204 note says the same). One call shape that used to
   * compile no longer does: `fetchResult<void>(url, { schema })` is TS2322, because `void`
   * disagrees with a schema's output — a call with a schema needs no type argument. A schema
   * whose type is a union of schemas does need one: `fetchResult<A | B>(url, { schema })`.
   */
  readonly schema?: StandardSchemaV1<unknown, T>
  /**
   * Forwarded to `fetch` (combined with `timeoutMs` via `AbortSignal.any`). A user abort is a
   * defect, as everywhere in core (`tryAsync`, `/async` `timeout`): the promise rejects with
   * `Panic(signal.reason)`, wherever the abort lands (before the request, in flight, while the
   * body is read, during a retry backoff), and it is never retried.
   */
  readonly signal?: AbortSignal
  /** Per-attempt budget; only when this timer fires is the failure `Err(Timeout{ms})` (core's convention). */
  readonly timeoutMs?: number
  /** Retry attempts for transport failures (NetworkError/Timeout); NOT for 4xx/5xx responses or aborts. */
  readonly retries?: number
}

/** Backoff; a user abort cuts it short with `Panic(abort reason)` (IDEA §4.3, core `/async`). */
const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => {
      clearTimeout(timer)
      reject(toPanic(signal.reason))
    }, { once: true })
  })

/**
 * `fetch` as an AsyncResult. Transport errors → `Err(NetworkError)`; the `timeoutMs` timer →
 * `Err(Timeout{ms})`; non-2xx → `Err(HttpError)` with the parsed problem body (if any; rebuild
 * the server's tagged error with `reconstruct`); 204/205 → `Ok(undefined)` (before any schema
 * runs); other 2xx → schema decode (`Err(ValidationFailure)` on mismatch) then `Ok(json)`, where
 * an empty body is `undefined`. `T` comes from `opts.schema`'s output when one is given (the
 * call infers it; a disagreeing explicit type argument is TS2322) and is the caller's raw-JSON
 * contract otherwise. A user abort rejects with `Panic` (see `FetchOptions.signal`).
 *
 * @example
 * ```ts
 * import { fetchResult, reconstruct } from "@friday-friday/http"
 * import { z } from "zod" // any Standard Schema vendor
 *
 * const User = z.object({ id: z.string() })
 *
 * const r = await fetchResult("https://api.example.com/user", {
 *   schema: User, // the schema drives T: `r` is Result<{ id: string }, FetchError>
 *   timeoutMs: 5_000,
 *   retries: 1 // transport failures only, never 4xx/5xx
 * })
 * if (r.ok) r.value.id // => the decoded 2xx JSON body
 * else if (r.error._tag === "HttpError") reconstruct(r.error.problem) // => the server's tagged error, or null
 * else r.error._tag // => "NetworkError" | "Timeout" | "ValidationFailure"
 * ```
 */
export function fetchResult<T>(url: string, opts?: FetchOptions<T>): AsyncResult<T, FetchError> {
  return (async () => {
    for (let attempt = 0;; attempt++) {
      const r = await attempt_<T>(url, opts)
      // Retry only transport-shaped failures; HTTP status failures are terminal, aborts throw.
      if (r.ok || (r.error._tag !== "NetworkError" && r.error._tag !== "Timeout") || attempt >= (opts?.retries ?? 0)) {
        return r
      }
      await sleep(50 * 2 ** attempt, opts?.signal)
    }
  })()
}

const reasonOf = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)

const attempt_ = async <T>(url: string, opts: FetchOptions<T> | undefined): Promise<Result<T, FetchError>> => {
  const user = opts?.signal
  const ms = opts?.timeoutMs
  const budget = ms === undefined ? undefined : AbortSignal.timeout(ms)
  const signal = budget === undefined ? user : user === undefined ? budget : AbortSignal.any([user, budget])
  // Which signal fired decides what a failed fetch/body read means: the user's → defect (thrown
  // first, so a user abort is never reported as Timeout); the timer's → Timeout; neither → undefined.
  // An already-aborted signal lands here too: `fetch` rejects before sending anything.
  const aborted = (): Result<never, Timeout> | undefined => {
    if (user?.aborted) throw toPanic(user.reason)
    return budget?.aborted === true && ms !== undefined ? err(Timeout({ ms })) : undefined
  }
  let res: Response
  try {
    res = await fetch(
      url,
      signal === undefined
        ? { headers: { accept: "application/json" } }
        : { signal, headers: { accept: "application/json" } }
    )
  } catch (cause) {
    return aborted() ?? err(NetworkError({ reason: reasonOf(cause) }))
  }
  // RFC 9110 §15.3.5/§15.3.6: 204 and 205 carry no content, so there is nothing to decode.
  // oxlint-disable-next-line no-unsafe-type-assertion -- no content: T is the caller's contract (e.g. `fetchResult<void>`)
  if (res.status === 204 || res.status === 205) return ok(undefined as T)
  let text: string
  try {
    text = await res.text()
  } catch (cause) {
    return aborted() ??
      (res.ok ? err(NetworkError({ reason: reasonOf(cause) })) : err(HttpError({ status: res.status })))
  }
  if (!res.ok) {
    let problem: ProblemBody | undefined
    try {
      const body: unknown = JSON.parse(text)
      if (isProblemBody(body)) problem = body
    } catch {
      // non-JSON body: HttpError without problem details
    }
    return problem === undefined
      ? err(HttpError({ status: res.status }))
      : err(HttpError({ status: res.status, problem }))
  }
  let json: unknown
  try {
    // An empty body is `undefined`: Ok as is, or decoded by the schema like any other body.
    json = text === "" ? undefined : JSON.parse(text)
  } catch (cause) {
    return err(NetworkError({ reason: `invalid JSON body: ${reasonOf(cause)}` }))
  }
  if (opts?.schema !== undefined) {
    const decoded = await parseAsync(opts.schema, json)
    if (!decoded.ok) return err(decoded.error)
    return ok(decoded.value)
  }
  // oxlint-disable-next-line no-unsafe-type-assertion -- no-schema mode: T is the caller's raw-JSON contract
  return ok(json as T)
}
