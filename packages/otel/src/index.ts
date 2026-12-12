/**
 * `@friday-friday/otel` — OpenTelemetry span helpers for Results
 * (Design Report §3.6 observability, §4 package table).
 *
 * `traced(name, fn)` runs `fn` inside a span. On `Err` the span status is set to
 * `ERROR` with attribute `friday_friday.error.tag = <_tag>` and NO exception is recorded:
 * expected errors and bugs separate cleanly in dashboards. Defects (thrown, e.g.
 * `Panic`) are recorded as exceptions and rethrown.
 *
 * With no SDK registered the global tracer is a no-op, so the helper is safe on
 * every runtime (edge included) — observability is additive.
 */
import type { AsyncResult, Result, TaggedError } from "@friday-friday/core"
import { type Attributes, type Span, type SpanOptions, SpanStatusCode, trace, type Tracer } from "@opentelemetry/api"

/**
 * Attribute key carrying the tagged-error `_tag` of an `Err` result.
 * Scoped to `friday_friday` per RFC-0001 §7 (the Design Report §3.6 wrote the `fl.` placeholder).
 * OTel naming: dot-delimited namespaces, snake_case words, custom keys prefixed by the app name.
 */
export const ERROR_TAG_ATTR = "friday_friday.error.tag"

/**
 * Options for {@link traced}/{@link tracedSync}: `attributes` are applied at span start;
 * `tracer` overrides the global tracer (a no-op unless an SDK is registered, so the helpers are
 * safe on every runtime — observability is additive).
 */
export interface TracedOptions {
  /** Span attributes applied at start (e.g. `{"http.route": "/users/:id"}`). */
  readonly attributes?: Attributes
  /** Explicit tracer; defaults to the global tracer for `@friday-friday`. */
  readonly tracer?: Tracer
}

/** Shared span semantics: Err marks (NO exception record), defects record + rethrow, span always ends. */
const settle = <T, E extends TaggedError<string>>(span: Span, r: Result<T, E>): Result<T, E> => {
  if (!r.ok) {
    // Expected failure: tag the span, do NOT record an exception — expected
    // errors and bugs must stay separable in dashboards.
    span.setStatus({ code: SpanStatusCode.ERROR })
    span.setAttribute(ERROR_TAG_ATTR, r.error._tag)
  }
  return r
}

/** Defect: record the exception (event) + mark ERROR; caller rethrows unchanged. */
const recordDefect = (span: Span, cause: unknown): void => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- OTel's Exception is structurally {name?, message?, stack?}; defects may be plain data
  span.recordException(cause as Error)
  span.setStatus({ code: SpanStatusCode.ERROR })
}

/**
 * Run an AsyncResult-producing function inside a span named `name` (Design Report §3.6
 * observability).
 * - `Ok(v)` → span ends `UNSET`, value returned.
 * - `Err(e)` → span status `ERROR`, attribute `friday_friday.error.tag = e._tag` — and NO
 *   exception record, so expected errors and bugs stay separable in dashboards.
 * - a thrown defect → recorded as an exception event, status `ERROR`, rethrown as-is.
 * The span always ends. With no SDK registered the global tracer is a no-op, so this is safe on
 * every runtime (edge included).
 *
 * @example
 * ```ts
 * import { err, NotFound, ok, type Result } from "@friday-friday/core"
 * import { traced } from "@friday-friday/otel"
 *
 * const loadUser = (id: string): Promise<Result<{ id: string }, NotFound>> =>
 *   id === "u1" ? Promise.resolve(ok({ id: "u1" })) : Promise.resolve(err(NotFound({ id: "u1" })))
 *
 * const r = await traced("users.load", async (span) => {
 *   span.setAttribute("user.id", "u1")
 *   return loadUser("u1")
 * })
 * if (r.ok) r.value.id // => "u1"; the span ends UNSET
 * else r.error._tag // => "NotFound"; span status ERROR + friday_friday.error.tag, no exception recorded
 * ```
 */
export function traced<T, E extends TaggedError<string>>(
  name: string,
  fn: (span: Span) => Promise<Result<T, E>>,
  opts?: TracedOptions
): AsyncResult<T, E> {
  const tracer = opts?.tracer ?? trace.getTracer("@friday-friday")
  const spanOpts: SpanOptions = opts?.attributes === undefined ? {} : { attributes: opts.attributes }
  return tracer.startActiveSpan(name, spanOpts, async (span) => {
    try {
      return settle(span, await fn(span))
    } catch (cause) {
      recordDefect(span, cause)
      throw cause
    } finally {
      span.end()
    }
  })
}

/** Sync-Result variant for synchronous spans. */
export function tracedSync<T, E extends TaggedError<string>>(
  name: string,
  fn: (span: Span) => Result<T, E>,
  opts?: TracedOptions
): Result<T, E> {
  const tracer = opts?.tracer ?? trace.getTracer("@friday-friday")
  const spanOpts: SpanOptions = opts?.attributes === undefined ? {} : { attributes: opts.attributes }
  return tracer.startActiveSpan(name, spanOpts, (span) => {
    try {
      return settle(span, fn(span))
    } catch (cause) {
      recordDefect(span, cause)
      throw cause
    } finally {
      span.end()
    }
  })
}

export type { Attributes, Span, Tracer }
