/**
 * `@friday-friday/trpc` — tRPC v11 adapter (Design Report §5.3).
 *
 * Dual-channel design:
 * - **Error channel (default):** handlers return a Result; `resultMiddleware(map)` turns
 *   `Err(e)` into `throw new TRPCError({ code: map[e._tag] ?? "INTERNAL_SERVER_ERROR", cause: e })`,
 *   and `errorFormatter()` writes the wire form into `data.friday_friday`. Errors flow through
 *   tRPC's links into TanStack Query's error state, so retry / `throwOnError` / Error Boundaries behave.
 * - **Data channel (opt-in):** a plain procedure WITHOUT `resultMiddleware` resolves the Result
 *   as its output (tagged errors are plain data and survive JSON) — useful for
 *   `useActionState`-like form flows where a rejection is a legitimate outcome. No helper is
 *   needed (#64 deleted the identity `resultProcedure`).
 * - **With `.output(schema)`:** use `resultResolver(map, handler)` instead of `resultMiddleware`
 *   (#108, #44 decision 4). The resolver unwraps the Result itself, so tRPC's output validator
 *   sees `T` and the client infers `T`. `.use(resultMiddleware(map)).output(schema)` fails every
 *   call, Ok and Err alike, as `InternalDefect`, because the validator sees the Result envelope.
 *
 * Result primitives (`ok`, `err`, `taggedError`, `TaggedError`) come from `@friday-friday/core`;
 * this package exports tRPC glue only (#44 decision 6, #64).
 *
 * tRPC glue only (#38, parent #30). The wire rules (JSON-safe sanitize, the `InternalDefect`
 * envelope, parse-back) live in `@friday-friday/core/wire` (RFC-0001 §5, IDEA §4.2–§4.3,
 * docs/decisions/2026-11-17-core-wire-subpath.md); validation issues are projected by
 * `@friday-friday/schema` `toValidationFailure` (message + path only, never the vendor's `input`).
 * Formatting is STRUCTURAL — never `instanceof ZodError` — so Valibot and ArkType format alike.
 *
 * Member name: `data.friday_friday`, the `friday_friday` namespace of RFC-0001 §7 (the one
 * otel's `friday_friday.error.tag` uses). The Design Report's `data.fl` was a placeholder.
 *
 * Documented design limit (report §5.3): tRPC infers the formatter shape GLOBALLY, not per
 * procedure, so the client-side error type is declared (via `fromTRPC<T, E>`), not inferred.
 * oRPC v2's per-procedure `.errors()` is genuinely better here.
 */
import {
  type AsyncResult,
  err,
  type ErrorFactory,
  type InferOk,
  isResult,
  ok,
  type Result,
  type TaggedError,
  taggedError
} from "@friday-friday/core"
import { fromWire, sanitize as project, toDefect, toProblem, type WireError } from "@friday-friday/core/wire"
import { type IssueLike, toValidationFailure } from "@friday-friday/schema"
// Stable root entry point only (#57): every tRPC type here comes from `@trpc/server` and exists
// there on the oldest peer (11.0.0). Never import `@trpc/server/unstable-core-do-not-import`:
// it lands in dist/index.d.ts and a tRPC minor release could break consumers' builds.
// `AnyTRPCMiddlewareFunction` is the root name since 11.0.0. The middleware marker is branded
// internally, so the boundary cast in `resultMiddleware` stays unavoidable outside tRPC's types.
import { type AnyTRPCMiddlewareFunction, TRPCError } from "@trpc/server"

/**
 * tRPC error code union, derived from the stable root `TRPCError` class. `TRPC_ERROR_CODE_KEY`
 * is only a root export in later 11.x releases (11.0.0 has it under unstable-core), so naming
 * it would break the `^11` peer floor (#57).
 */
type TRPCErrorCode = TRPCError["code"]

/**
 * The one tag this adapter owns: the failure {@link fromTRPC} returns when a call fails without
 * a `data.friday_friday` wire error to rebuild — the defect envelope (`InternalDefect`, which is
 * never part of `E`) or any other error (a dropped connection, an HTTP-level failure) — carrying
 * tRPC's `code` when the error has one, and its `message`. It is the default error type of
 * `fromTRPC<T, E>` (`AsyncResult<T, E | TRPCTransportError>`), so a client-side error union that
 * names nothing else ends with it.
 */
export const TRPCTransportError: ErrorFactory<
  "TRPCTransportError",
  { readonly code?: string; readonly message: string }
> = taggedError("TRPCTransportError")<{
  readonly code?: string
  readonly message: string
}>()
export type TRPCTransportError = ReturnType<typeof TRPCTransportError>

/** A string `_tag`, read without trusting the value (`null`, primitives and wrappers alike). */
const tagOf = (u: unknown): unknown =>
  // oxlint-disable-next-line no-unsafe-type-assertion -- structural probe; the caller checks the type
  (u as { _tag?: unknown } | null | undefined)?._tag

/**
 * The `data.friday_friday` projection of a tagged error: core `/wire` `sanitize` — `_tag`, a
 * string `message` and JSON-safe props survive; `cause`, bigint, functions and class instances
 * are dropped. Never throws.
 */
export function sanitize(e: TaggedError<string>): WireError {
  return project(e)
}

/** Options for `errorFormatter`. */
export interface ErrorFormatterOptions {
  /**
   * Receives the original throw of every defect (`INTERNAL_SERVER_ERROR`) before it is masked,
   * for logging / OpenTelemetry (IDEA §4.3). A throwing reporter is swallowed.
   */
  readonly report?: (cause: unknown) => void
  /**
   * Opt-in allowlist of prop names that may cross on `data.friday_friday` (RFC-0001 §6, #122),
   * applied where a tagged-error cause is sanitized: when given, only the named props survive
   * (`_tag` always; `message` too, except on an infrastructure tag — `NetworkError`,
   * `DbUnavailable`, `Timeout` — where it must be named as well). The defect envelope (fixed text,
   * no props) and schema's `ValidationFailure` projection (`message` + `path` only) keep their
   * fixed shapes. Omitted = the default denylist projection: every JSON-safe prop, `cause` never.
   * Scope note: this allowlist governs BOTH wire channels — `data.friday_friday` AND tRPC's own
   * `shape.message`. tRPC derives `shape.message` from the cause (its TRPCError copies
   * `cause.message`), so an infrastructure tag's message crosses either channel only when the
   * allowlist names `message`; otherwise `shape.message` becomes the same non-sensitive stand-in
   * the problem-body channel would carry (the tag in words, e.g. `Db Unavailable`). A domain or
   * app tag keeps its `message` on both channels either way. One exception, by tRPC's design: in
   * development mode its own `data.stack` still embeds the raw message line — dev is a trusted
   * channel (see the RFC-0001 §6 note and docs/decisions/2026-12-12-trpc-shape-message.md).
   */
  readonly safeProps?: ReadonlyArray<string>
}

/** The formatter `errorFormatter()` returns: tRPC's shape plus the `friday_friday` member. */
export type ErrorFormatter = <TShape extends { message: string; data: object }>(opts: {
  shape: TShape
  error: TRPCError
}) => TShape & { data: TShape["data"] & { friday_friday: WireError | null } }

/**
 * tRPC errorFormatter factory: `initTRPC.create({ errorFormatter: errorFormatter({ report }) })`.
 * `data.friday_friday` holds, by tRPC error code and cause:
 * - `INTERNAL_SERVER_ERROR` (a raw throw, a `Panic`, or an `Err` whose tag `resultMiddleware`
 *   had no code for): core's `InternalDefect` envelope with the fixed text, and the original
 *   goes to `report`. Outside tRPC's `isDev`, `shape.message` becomes the same fixed text. tRPC
 *   sets `data.stack` only in dev, so a shape without it counts as production (fail-safe);
 * - a tagged-error cause: core `sanitize(e)` — restricted to `options.safeProps` when the
 *   allowlist is given (opt-in, RFC-0001 §6, #122) — and `shape.message` follows the same rule:
 *   an infrastructure tag's message crosses only when the allowlist names `message`, else it is
 *   the problem-body stand-in (the tag in words); a domain or app tag keeps its message;
 * - Standard Schema issues (input validation, any vendor): schema's `ValidationFailure`, each
 *   issue reduced to `{ message, path }`;
 * - anything else (a deliberate `TRPCError`): `null`, message untouched.
 */
export function errorFormatter(options: ErrorFormatterOptions = {}): ErrorFormatter {
  return ({ shape, error }) => {
    const cause: unknown = error.cause
    // oxlint-disable-next-line no-unsafe-type-assertion -- structural probe: `issues` is checked with Array.isArray below
    const issues = (cause as { issues?: unknown } | undefined)?.issues
    let message = shape.message
    let wire: WireError | null = null
    if (error.code === "INTERNAL_SERVER_ERROR") {
      wire = toDefect(cause ?? error, options.report)
      if (!("stack" in shape.data)) message = wire.message ?? message
    } else if (typeof tagOf(cause) === "string") {
      // oxlint-disable-next-line no-unsafe-type-assertion -- `_tag` is a string (checked); sanitize re-projects the rest
      const e = cause as TaggedError<string>
      // tRPC wraps a plain-object cause in an Error (`UnknownCauseError`) whose own `message` is
      // non-enumerable, so it is copied back explicitly; an absent message stays absent.
      const { message: own } = e
      const clean = Object.hasOwn(e, "message") && typeof own === "string" ? { ...e, message: own } : e
      const wireOpts = options.safeProps === undefined ? undefined : { safeProps: options.safeProps }
      wire = project(clean, wireOpts)
      // `shape.message` is the same channel as `friday_friday`'s `message` (RFC-0001 §6): tRPC's
      // TRPCError copies `cause.message` into its own message and tRPC's default shape forwards
      // that to the client, so a mapped infrastructure tag's raw text (a DSN, a socket error)
      // crossed `shape.message` even under `safeProps: []`. Unconditional, like core /wire's
      // sanitize: the contract is not optional and the leak was on the default path. core
      // `toProblem` resolves its status from the same default table `sanitize` strips
      // infrastructure tags by, so `status > 500` is exactly ADR-0005's infrastructure predicate
      // (it cannot drift), and its `detail`/`title` are the text the problem-body channel carries
      // for the same error: the message when `safeProps` names it, else the tag in words
      // (`DbUnavailable` -> `Db Unavailable`), so both channels agree. A domain or app tag
      // (`status <= 500`) keeps tRPC's derived message — unchanged behavior.
      const problem = toProblem(clean, undefined, wireOpts)
      if (problem.status > 500) message = problem.detail ?? problem.title
    } else if (Array.isArray(issues)) {
      // oxlint-disable-next-line no-unsafe-type-assertion -- vendor issues; the projection is total over arrays
      wire = project(toValidationFailure(issues as ReadonlyArray<IssueLike>))
    }
    return { ...shape, message, data: { ...shape.data, friday_friday: wire } }
  }
}

/** tRPC middleware result shape: OK results carry the "middleware" marker. */
export interface NextOkOut {
  ok: true
  marker: "middleware"
  data: unknown
}

/**
 * The other branch of {@link NextOut}: the call resolved as an error marker, carrying the
 * `TRPCError` thrown downstream — for a Result-returning handler, the one thrown for its `Err`.
 * `resultMiddleware` returns it untouched.
 */
export interface NextErrOut {
  ok: false
  error: TRPCError
}

/**
 * What `resultMiddleware` reads from `next()` and returns: the call's output — an `Ok` unwrapped
 * to its value, or an error marker — in tRPC's own `ok`/`marker` shape. It types the middleware's
 * signature; user code does not need to name it.
 */
export type NextOut = NextOkOut | NextErrOut

/**
 * The error channel's one step, shared by `resultMiddleware` and `resultResolver`: `Ok` → its
 * value; `Err(e)` → `throw new TRPCError({ code: map[e._tag] ?? "INTERNAL_SERVER_ERROR", cause: e })`.
 * Only the map's OWN keys count (a tag such as `constructor` is unmapped).
 */
const settle = <T>(r: Result<T, unknown>, map: { readonly [tag: string]: TRPCErrorCode }): T => {
  if (r.ok) return r.value
  const tag = tagOf(r.error)
  const code = typeof tag === "string" && Object.hasOwn(map, tag) ? map[tag] : undefined
  throw new TRPCError({ code: code ?? "INTERNAL_SERVER_ERROR", cause: r.error })
}

/**
 * Error-channel middleware: a handler returning a Result (core `isResult`) has `Err` thrown as
 * `TRPCError({ code: map[e._tag] ?? "INTERNAL_SERVER_ERROR", cause: e })` — the error channel
 * fires retry/boundaries correctly — and `Ok` unwrapped to the value. Only the map's OWN keys
 * count (a tag such as `constructor` is unmapped). An unmapped tag is a defect at the formatter.
 * Non-Result outputs pass through untouched.
 *
 * Pair it with this package's `errorFormatter()`: without it tRPC's default error shape forwards
 * `cause.message`, so a mapped tagged error's raw text — an infrastructure tag's DSN included —
 * crosses as `error.message`.
 *
 * NOTE: the returned middleware is asserted at the boundary - tRPC brands its middleware
 * marker (`"middlewareMarker" & { __brand }`) so the structural OK shape cannot be
 * expressed outside tRPC's own types. The runtime contract is proven in the wire tests;
 * output-type metadata stays the handler's declared return (the Result), which is the
 * report's documented "declared, not inferred" design limit anyway.
 */
export function resultMiddleware(map: { readonly [tag: string]: TRPCErrorCode }): AnyTRPCMiddlewareFunction {
  const mw = async ({ next }: { next: () => Promise<NextOut> }): Promise<NextOut> => {
    const out = await next()
    if (!out.ok || !isResult(out.data)) return out
    return { ok: true as const, marker: "middleware" as const, data: settle(out.data, map) }
  }
  // oxlint-disable-next-line no-unsafe-type-assertion -- tRPC brands the middleware marker; runtime contract proven in wire tests
  return mw as unknown as AnyTRPCMiddlewareFunction
}

/**
 * Error-channel RESOLVER, for procedures with an output schema (#108, #44 decision 4):
 * `t.procedure.input(i).output(o).query(resultResolver(map, ({ ctx, input }) => findUser(input)))`.
 * The handler returns a `Result`/`AsyncResult`; `Ok` resolves to its value, so tRPC's output
 * validator checks `T` and the client infers `T`. `Err(e)` throws exactly as `resultMiddleware`
 * (same map, same unmapped-tag defect). An `Ok` value that fails the output schema is tRPC's
 * output-validation error, which the formatter reports as a defect (`InternalDefect`).
 *
 * `ctx`/`input` are inferred from the procedure (the contextual type of `.query()`/`.mutation()`).
 * Don't combine it with `resultMiddleware` on the same procedure: the middleware would see a
 * plain value and pass it through, so it's harmless, but it's redundant.
 */
export function resultResolver<TOpts, R extends Result<unknown, unknown>>(
  map: { readonly [tag: string]: TRPCErrorCode },
  resolver: (opts: TOpts) => R | PromiseLike<R>
): (opts: TOpts) => Promise<InferOk<R>> {
  // The whole Result is inferred (not T and E separately), so a handler returning
  // `Ok<A> | Err<X> | Err<Y>` from several branches keeps every member.
  // oxlint-disable-next-line no-unsafe-type-assertion -- R's Ok member carries InferOk<R>
  return async (opts) => settle(await resolver(opts), map) as InferOk<R>
}

/**
 * Client-side bridge: a tRPC call promise resolved as a Result. A `TRPCClientError` whose
 * `data.friday_friday` holds a wire error is rebuilt by core `fromWire` (`_tag`, `message` and
 * props survive; a `ValidationFailure` keeps its `{ message, path }` issues). The defect
 * envelope (`InternalDefect`, never in `E`) and anything else become `Err(TRPCTransportError)`
 * carrying tRPC's code and message.
 *
 * The error type is DECLARED here, not inferred — tRPC types the formatter shape globally,
 * not per procedure (report §5.3 design limit, documented).
 */
export function fromTRPC<T, E extends TaggedError<string> = TRPCTransportError>(
  // tRPC client calls return a TRPCTaggedPromise (a PromiseLike); T is DECLARED by the
  // caller - tRPC types the formatter shape globally, not per procedure (report 5.3).
  promise: PromiseLike<unknown>
): AsyncResult<T, E | TRPCTransportError> {
  return (async () => {
    try {
      // oxlint-disable-next-line no-unsafe-type-assertion -- T is declared by the caller (report 5.3: declared, not inferred)
      return ok((await promise) as T)
    } catch (cause) {
      // oxlint-disable-next-line no-unsafe-type-assertion -- TRPCClientError fields are structurally accessed; fromWire re-projects untrusted input
      const { data, message } = Object(cause) as {
        data?: { friday_friday?: unknown; code?: unknown }
        message?: unknown
      }
      const wire = fromWire(data?.friday_friday)
      const code = data?.code
      // oxlint-disable-next-line no-unsafe-type-assertion -- rebuilt from our own errorFormatter's wire form; E is caller-declared (report 5.3)
      if (wire !== undefined && wire._tag !== "InternalDefect") return err(wire as unknown as E)
      const msg = typeof message === "string" ? message : "transport error"
      return err(
        typeof code === "string" ? TRPCTransportError({ code, message: msg }) : TRPCTransportError({ message: msg })
      )
    }
  })()
}
