/**
 * `@friday-friday/hono` - Hono adapter (Design Report 5.2).
 *
 * Hono glue only. The wire rules (JSON-safe sanitize, the RFC 9457 body, tag -> status, the
 * `InternalDefect` envelope) live in `@friday-friday/core/wire` (RFC-0001 §5-§6, IDEA §4.2-§4.3,
 * decision note 2026-11-17-core-wire-subpath.md); validation issues are projected by
 * `@friday-friday/schema` (`parseAsync` -> `toValidationFailure`). This module keeps the
 * status-literal typing, `c.json`, the `onError` hook and HTTPException passthrough (#37).
 *
 * Traps absorbed:
 * - The `hc` client infers responses only from chained routes and literal status codes;
 *   returning `c.json(x, status as number)` collapses the union. `respond` maps each tagged
 *   error to its LITERAL status via the `StatusMap` so `res.status` stays a narrow union and
 *   `await res.json()` narrows per status.
 * - At runtime a tag missing from the map (a widened `E`, a cast) is a 500 `InternalDefect`,
 *   never a 2xx (core `toProblem` with `strict`, RFC-0001 §6 "everything else -> 500").
 * - Every problem goes out as `application/problem+json` (RFC 9457 §3); core `fromWire` rebuilds
 *   the tagged error on the client, so Hono <-> client round-trips are lossless.
 * - `sv(target, schema)` answers validation failures with a 422 `ValidationFailure` problem whose
 *   issues are exactly `{ message, path }` (root = `[]`, vendor extras such as `input` dropped).
 *   A vendor `validate` that throws is a defect (`Panic`), handled by `onErrorHandler`.
 * - For the `json` target `sv` reads the body itself (decision note
 *   2026-12-15-hono-sv-unread-body.md): hono's validator hands `{}` over whenever the request's
 *   `Content-Type` does not name JSON — a `fetch` whose body is a JSON string sends
 *   `text/plain;charset=UTF-8`, and a missing header does the same — which let a schema that
 *   accepts `{}` run the handler without the client's body. hono caches the body's text, so the
 *   read is a no-op where hono already read it; a body that cannot be read or parsed reaches the
 *   schema as `undefined`, so the schema's own 422 answers. `form` still validates hono's `{}` (the README
 *   documents the trap).
 * - `onErrorHandler` maps `HTTPException` to its own response (status AND headers preserved -
 *   the report marks header loss in onError as U, so it is a test case; verified on 4.13.x AND
 *   5.0.1, 2026-12-12) and every other throw to core's `InternalDefect` problem (fixed message);
 *   the original goes to `report`.
 *
 * TS2589 guidance (report): split routes into sub-apps and export per-slice hc<typeof users>
 * clients; avoid one monolithic AppType.
 *
 * Peer range: `^4.10` — floor 4.10.0, the version CI's peer-floor matrix tests
 * (docs/decisions/2026-11-19-peer-floors.md; the `^5.0.0-0` arm was dropped there as untested).
 * The devDependency pin is hono 4.13.27 (newest 4.13.x, verified 2026-12-15). The old "4.13.19
 * violates minimumReleaseAge" claim was obsolete when it was written — the repo then set no
 * `minimumReleaseAge` — and the window has been a gate since later that day: `pnpm-workspace.yaml`
 * sets `minimumReleaseAge: 1440`, so `pnpm add` refuses a version younger than a day
 * (DEVELOPER.md "Supply-chain policy", measured 2026-12-15).
 *
 * hono 5 (5.0.1, stable since 2026-12-08) was verified live on 2026-12-12: the full suite
 * (runtime + type tests) and `pnpm run check` pass against it; HTTPException passthrough keeps
 * status AND headers; `respond`'s Ok(undefined) is absorbed so a void route stays "200, empty
 * body" on both majors (see the respond doc comment). NOT verified / NOT absorbed on 5.x:
 * for a non-Error throw `report` receives hono 5's wrapper Error, not the raw value — the
 * wrapper has no marker and cannot be unwrapped reliably (see onErrorHandler doc comment).
 * hono 5 is outside the peer range by decision (2026-12-15, docs/decisions/2026-12-12-hono-5.md).
 * Moving to it is the maintainer's call: when hono 4's security fixes end (April 2027, per the
 * v5.0.0 release notes) or when the maintainer's own apps move to v5.
 */
import type { Result, TaggedError } from "@friday-friday/core"
import { type Problem, PROBLEM_CONTENT_TYPE, toDefect, toProblem } from "@friday-friday/core/wire"
import { parseAsync, type StandardSchemaV1 } from "@friday-friday/schema"
import type { Context, Env, ErrorHandler, MiddlewareHandler, TypedResponse, ValidationTargets } from "hono"
import { HTTPException } from "hono/http-exception"
import type { ContentfulStatusCode } from "hono/utils/http-status"
// NOTE: the report names hono sValidator, but NO hono version ships it (verified 4.13.19 +
// 5.0.0-rc.1 exports maps: only ./validator) - sv is built directly on hono validator.
import { validator as honoValidator } from "hono/validator"

/** Map each tagged-error `_tag` to its literal status code - literals keep hc inference narrow. */
export type StatusMap<E extends TaggedError<string>> = { readonly [K in E["_tag"]]: ContentfulStatusCode }

/** `c.json` with the RFC 9457 content type; `body.status` is always an error status (core invariant). */
const send = (c: Context, body: Problem): Response =>
  // oxlint-disable-next-line no-unsafe-type-assertion -- core's toProblem only emits integer statuses 400-599
  c.json(body, body.status as ContentfulStatusCode, { "Content-Type": PROBLEM_CONTENT_TYPE })

/**
 * RFC 9457 problem body for a tagged error at `status`: core `toProblem(e, status)` (RFC-0001 §6).
 * Props are JSON-safe projected (`cause`, bigint, functions dropped), `message` becomes `detail`,
 * reserved-member collisions go into `shadowed`. A non-error `status` falls back to core's tag
 * default, and a tag with none is masked as `InternalDefect`.
 */
export function problem(e: TaggedError<string>, status: number): Problem {
  return toProblem(e, status)
}

/**
 * Return a handler response from a Result, preserving status-literal unions:
 * Ok(v) -> c.json(v, 200); Err(e) -> core's problem body at `statuses[e._tag]`, sent as
 * `application/problem+json`. A tag missing from `statuses` at runtime is a 500 `InternalDefect`.
 *
 * `Ok(undefined)` (`T = void | undefined`: a route that means "200, empty body") answers with a
 * 200, an EMPTY body and `content-type: application/json` — byte-identical to hono 4's
 * `c.json(undefined, 200)` (measured 2026-12-12). hono 5 made `c.json(undefined)` throw a
 * `TypeError` ("Value is not JSON serializable", like `Response.json()`) inside the handler,
 * which without this branch would turn the SUCCESS into a 500 defect
 * (https://hono.dev/docs/guides/migrating-to-v5; Design Report §5.2 trap 4). Only `undefined`
 * is special-cased: that guide section adds "The same applies to a function or a symbol", so an
 * `Ok` value that is a function still throws on hono 5 (and was an empty 200 on hono 4). Note
 * the wire shape: there is nothing to `res.json()` — a client of a void route must not read the
 * body.
 * KNOWN LIMIT (hono types, both majors, pre-existing #118): for a route whose ONLY response is
 * `TypedResponse<_, 200, "json">` with `T = undefined` or `E = never`, hono's `hc` degrades the
 * client's `res.status` to hono's full `StatusCode` union instead of the literal 200
 * (verified on 4.13.18 and 5.0.1, 2026-12-12; a `c.body` route with the same wire response DOES
 * infer 200). Multi-tag routes (real `T`, real `E`) keep the literal union — see hono.test-d.ts.
 */
export function respond<T, E extends TaggedError<string>, const M extends StatusMap<E>>(
  c: Context,
  r: Result<T, E>,
  statuses: M
): Response & TypedResponse<T, 200, "json"> | Response & TypedResponse<Problem, M[E["_tag"]], "json"> {
  if (r.ok) {
    if (r.value === undefined) {
      // hono 5 trap (see above): c.json(undefined) throws on v5. c.body(null, 200, ...) reproduces
      // v4's observable response exactly on BOTH majors (verified 4.13.18 / 4.13.24 / 5.0.1).
      // oxlint-disable-next-line no-unsafe-type-assertion -- same hono TypedResponse brand boundary as below
      return c.body(null, 200, { "Content-Type": "application/json" }) as never
    }
    // oxlint-disable-next-line no-unsafe-type-assertion -- hono's c.json TypedResponse brand is structurally unsound to express; the return type above carries it
    return c.json(r.value, 200) as never
  }
  // oxlint-disable-next-line no-unsafe-type-assertion -- same hono TypedResponse brand boundary as above
  return send(c, toProblem(r.error, statuses, { strict: true })) as never
}

/**
 * sv return type carries hono's in/out middleware metadata (the @hono/zod-validator
 * pattern) so handler inference keeps working - a bare MiddlewareHandler would make
 * valid() keys never. The fourth parameter is the failure response, as for hono's own
 * `validator`: without it the 422 that sv sends is not in the route's types, and an
 * `hc<typeof app>` client cannot narrow on it.
 */
export type SvMiddleware<Target extends keyof ValidationTargets, Out> = MiddlewareHandler<
  Env,
  string,
  {
    in: { [K in Target]: ValidationTargets[Target] }
    out: { [K in Target]: Out }
  },
  TypedResponse<Problem, 422, "json">
>

/**
 * sv(target, schema) validates a target with Standard Schema via schema's `parseAsync`; failures
 * answer with a 422 `ValidationFailure` problem instead of hono's default plain-text 400, and that
 * 422 is part of the route's types: an `hc<typeof app>` client's status for a validated route is the
 * handler's statuses plus 422. Passing values return the parsed output so c.req.valid(target) works. A throwing vendor rejects with
 * `Panic` and reaches `onErrorHandler` as a defect.
 *
 * For the `json` target `sv` reads the body itself before validating: `c.req.json()`, whatever the
 * request's `Content-Type` says (option D of docs/decisions/2026-12-15-hono-sv-unread-body.md,
 * decided 2026-12-15). hono's validator reads a body only when the header names JSON and hands `{}`
 * over otherwise, so without this read a schema that accepts `{}` let the handler run with `{}` in
 * place of the body. hono caches the body's text (`#cachedBody`; the JSON is parsed again on each
 * call), so the call is a no-op on the stream where hono already read it and a handler's later
 * `c.req.json()` still returns the real body. A body that cannot be read or parsed — none, not
 * JSON, or a read that fails mid-stream — reaches the schema as `undefined`, so the schema's own
 * 422 answers when the schema rejects `undefined`. hono's own answers still come first where hono
 * gives them: under a JSON `Content-Type` an unparsable body is hono's 400 `Malformed JSON in
 * request body` text, thrown by hono's validator before this callback runs. For `form` nothing is
 * read: hono hands `{}` over for a header that does not name a form format, and that `{}` is what
 * the schema validates — a documented trap (hono's `parseBody()` has a media-type rule of its own,
 * a different one on 4.10.0, and a browser always sends a form body with a form `Content-Type`).
 */
export function sv<Target extends keyof ValidationTargets, Schema extends StandardSchemaV1>(
  target: Target,
  schema: Schema
): SvMiddleware<Target, StandardSchemaV1.InferOutput<Schema>> {
  // oxlint-disable-next-line no-unsafe-type-assertion -- hono validator's generic shape cannot express the in/out metadata directly (zValidator uses the same boundary cast)
  return honoValidator(target as never, async (value: unknown, c) => {
    if (target === "json") value = await c.req.json().catch(() => undefined)
    const r = await parseAsync(schema, value)
    // oxlint-disable-next-line no-unsafe-type-assertion -- validated output is InferOutput<Schema> by the Standard Schema contract
    return r.ok ? r.value as never : send(c, toProblem(r.error, 422))
  }) as SvMiddleware<Target, StandardSchemaV1.InferOutput<Schema>>
}

/**
 * Options for {@link onErrorHandler}: `report` receives every non-HTTPException throw — the
 * original defect — for observability (on hono 5 a non-Error throw arrives as hono's wrapper
 * `Error`, not the raw value — see {@link onErrorHandler}'s doc). Its return value is ignored,
 * and a throwing reporter is swallowed: a reporting bug must never turn the sanitized 500 into
 * an unsanitized crash (core `toDefect`).
 */
export interface OnErrorOptions {
  /** Receives the original throw (non-HTTPException) for observability; return value is ignored. */
  readonly report?: (cause: unknown) => void
}

/** Structural HTTPException check: survives duplicate hono copies (no instanceof reliance). */
const asHttpException = (e: unknown): HTTPException | null => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- structural probe: fields verified immediately below
  const candidate = e as { status?: unknown; getResponse?: unknown } | null
  if (
    candidate !== null &&
    typeof candidate === "object" &&
    typeof candidate.status === "number" &&
    typeof candidate.getResponse === "function"
  ) {
    // oxlint-disable-next-line no-unsafe-type-assertion -- structural shape verified field-by-field above
    return e as HTTPException
  }
  if (e instanceof HTTPException) return e
  return null
}

/**
 * onErrorHandler({ report }) - HTTPException responses pass through with their own
 * status AND headers (verified on hono 4.13.18/4.13.24 AND 5.0.1; the test suite
 * exercises it); every other throw becomes core's `InternalDefect` problem (500, fixed
 * message, nothing from the cause) and the original goes to `report` (IDEA §4.3).
 *
 * hono 5 note: hono 4 only calls onError for `Error` throws (a non-Error value is re-thrown
 * OUT of app.fetch, so this handler never runs); hono 5 wraps a non-Error value in a plain
 * `Error` (`message` = the thrown string or "", `cause` = the original) and calls onError
 * with the wrapper. Whenever a response is produced, the client sees the same fixed
 * `InternalDefect` 500 on both majors — but for a non-Error throw hono 4 produces no response
 * at all (the throw escapes `app.fetch()`), while hono 5 answers the 500; on v5 `report`
 * receives hono's wrapper instead of the raw value. The wrapper carries no distinguishing
 * marker (verified in hono 4.13.18 and 5.0.1
 * compose.js, 2026-12-12), so unwrapping it would also misfire on user-thrown
 * `new Error(msg, { cause })` — left as-is, documented in docs/decisions/2026-12-12-hono-5.md.
 */
export function onErrorHandler(opts?: OnErrorOptions): ErrorHandler {
  return (thrown, c) => {
    const httpEx = asHttpException(thrown)
    if (httpEx !== null) return httpEx.getResponse()
    return send(c, toProblem(toDefect(thrown, opts?.report), 500))
  }
}
