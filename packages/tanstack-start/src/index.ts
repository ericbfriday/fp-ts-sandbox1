/**
 * `@friday-friday/tanstack-start` - TanStack Start/Router adapter (Design Report 5.5).
 *
 * Traps absorbed:
 * - **#6428 workaround (re-checked 2026-12-12: still OPEN).** Start validator failures lose
 *   issue structure during serialization (issues array becomes a JSON string inside
 *   error.message). resultHandler validates INSIDE the handler with @friday-friday/schema:
 *   a failure is returned as Err(ValidationFailure) DATA with structured issues; domain
 *   errors are also data; only defects throw.
 * - **Sentinels must not be wrapped.** loaderResult rejects with Router notFound() / redirect()
 *   sentinels for mapped tags, and resultHandler rethrows any sentinel its handler throws
 *   (detected with router-core's own isRedirect / isNotFound) BEFORE defect conversion -
 *   they are control flow, not errors (IDEA 4.3, RFC-0001 3; same rule as next's action()).
 * - **Form:** pass Standard Schemas straight to validators; map a server
 *   Err(ValidationFailure) into form.setErrorMap with toFormErrors. Check _tag
 *   structurally - never instanceof ServerValidateError. (Track Form v2 alpha's
 *   validator-array change before adapter 1.0.)
 * - **Store:** use useSelector - useStore is deprecated as of Store 0.11.
 *
 * Composition (the vendor surface stays in user code; the adapter is vendor-light):
 *   export const createPost = createServerFn({ method: "POST" })
 *     .validator((d: unknown) => d)   // pass-through; real validation below
 *     .handler(({ data }) => resultHandler(PostSchema, (input) => posts.create(data, input)))
 * Direct server-fn calls skip validators (router #7507) - resultHandler validating inside
 * means unit tests exercise validation too.
 */
import { type AsyncResult, err, type Result, type TaggedError, toPanic } from "@friday-friday/core"
import { parseAsync, type StandardSchemaV1, type ValidationFailure } from "@friday-friday/schema"
import { isNotFound, isRedirect, notFound, redirect } from "@tanstack/router-core"

/** Re-exported so server fns and forms share one vocabulary. */
export { toFormErrors } from "@friday-friday/schema"
export type { ValidationFailure } from "@friday-friday/schema"

/** The validated output of a Standard Schema V1. */
export type StandardSchemaInfer<S extends StandardSchemaV1> = StandardSchemaV1.InferOutput<S>

/**
 * Server-fn handler wrapper (the #6428 workaround): validates data INSIDE the handler.
 * - validation failure -> Err(ValidationFailure) with structured issues (DATA, not thrown)
 * - handler Ok -> Ok(value) as data; handler Err(e) -> Err(e) as data
 * - Router sentinels (redirect() / notFound()) thrown by the handler propagate as the SAME value
 * - any other throw rejects as Panic via core's toPanic (an existing Panic is not re-wrapped)
 *
 * @example
 * ```ts
 * import { Conflict, err, ok, type Result } from "@friday-friday/core"
 * import { resultHandler } from "@friday-friday/tanstack-start"
 * import { z } from "zod" // any Standard Schema vendor
 *
 * const Post = z.object({ title: z.string() })
 * const taken = new Set(["hi"]) // stand-in for your uniqueness check
 *
 * // inside createServerFn({ method: "POST" }).handler(({ data }) => createPost({ data }))
 * export const createPost = resultHandler(Post, async (input): Promise<Result<string, Conflict>> =>
 *   taken.has(input.title) ? err(Conflict({ field: "title" })) : ok(`created:${input.title}`)
 * )
 * // invalid data -> Err(ValidationFailure) DATA with structured issues (#6428: never thrown)
 * // Ok / Err(Conflict) -> data; router sentinels rethrow; any other throw -> rejecting Panic
 * ```
 */
export function resultHandler<S extends StandardSchemaV1, T, E extends TaggedError<string>>(
  schema: S,
  handler: (input: StandardSchemaInfer<S>) => AsyncResult<T, E>
): (args: { readonly data: unknown }) => AsyncResult<T, E | ValidationFailure> {
  return async ({ data }) => {
    const r = await parseAsync(schema, data)
    if (!r.ok) return err(r.error)
    try {
      return await handler(r.value)
    } catch (cause) {
      // Router control flow first, then the one defect conversion (core's toPanic).
      throw isRouterSentinel(cause) ? cause : toPanic(cause)
    }
  }
}

/** router-core's own guards, made total: a value whose property read throws is no sentinel. */
const isRouterSentinel = (u: unknown): boolean => {
  try {
    return isRedirect(u) || isNotFound(u)
  } catch {
    return false
  }
}

/**
 * Options for {@link loaderResult}: which `_tag` becomes Router's notFound() sentinel and which
 * becomes redirect() (with its destination). The defaults keep core's fixed vocabulary —
 * `NotFound`, `Unauthenticated`, `/login` — so plain `loaderResult(r)` needs no options
 * (Design Report §5.5).
 */
export interface LoaderResultOptions {
  /** Tag mapped to Router notFound() sentinel. Default: "NotFound". */
  readonly notFoundTag?: string
  /** Tag mapped to Router redirect() sentinel. Default: "Unauthenticated". */
  readonly redirectTag?: string
  /** Where redirect() sends the user. Default: "/login". */
  readonly redirectTo?: string
}

/**
 * Loader bridge: unwrap a Result for a TanStack Router loader. Always returns a promise and
 * never throws synchronously - every Err arm is a rejection.
 * - Ok(v) -> resolves to v (the loader data)
 * - mapped tags -> rejects with Router sentinels (notFound() / redirect({ to })) - these are
 *   Router control flow and must not be wrapped in user try/catch
 * - other Err(e) -> rejects with Panic whose cause carries the tagged error, so
 *   errorComponent can decode it losslessly (Panic.cause is plain data); the message reads
 *   `Tag` or `Tag: message`.
 */
export async function loaderResult<T, E extends TaggedError<string>>(
  r: Result<T, E>,
  opts?: LoaderResultOptions
): Promise<T> {
  if (r.ok) return r.value
  const notFoundTag = opts?.notFoundTag ?? "NotFound"
  const redirectTag = opts?.redirectTag ?? "Unauthenticated"
  const to = opts?.redirectTo ?? "/login"
  if (r.error._tag === notFoundTag) throw notFound()
  if (r.error._tag === redirectTag) throw redirect({ to })
  throw toPanic(r.error)
}
