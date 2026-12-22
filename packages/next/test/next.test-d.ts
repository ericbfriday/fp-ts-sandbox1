/**
 * `@friday-friday/next` type tests (Design Report §5.1 / RFC-0001 §6).
 *
 * Pattern: every assertion wraps the call itself in `expectTypeOf(...)`. An annotated const
 * (`const r: X = f()`) only checks assignability, so it passes when `f` returns `any` (#61).
 */
import {
  type AsyncResult,
  Conflict,
  err,
  type Forbidden,
  matchTag,
  NotFound,
  ok,
  type Result,
  type TaggedError,
  taggedError
} from "@friday-friday/core"
import type { InternalDefect } from "@friday-friday/core/wire"
import {
  action,
  type ActionState,
  orForbidden,
  orNotFound,
  orRedirect,
  toResponse,
  tryAsync
} from "@friday-friday/next"
import type * as NextRoot from "@friday-friday/next"
import { type BoundaryProps, orThrow, resultBoundary } from "@friday-friday/next/client"
import type { ValidationFailure } from "@friday-friday/schema"
import type { ComponentType, ReactNode } from "react"
import { describe, expectTypeOf, test } from "vitest"
import { z } from "zod"

type NotFoundT = ReturnType<typeof NotFound>
type ConflictT = ReturnType<typeof Conflict>
type ForbiddenT = ReturnType<typeof Forbidden>
const Unauthenticated = taggedError("Unauthenticated")<{ where?: string }>()
type UnauthenticatedT = ReturnType<typeof Unauthenticated>

// Inputs are declared (not inferred from a literal) so E is the full union under test.
// Outputs are asserted on the call itself: no annotated const, so `any` or a widened E fails.
declare const loaded: Result<number, NotFoundT | ConflictT>
declare const authed: Result<number, NotFoundT | UnauthenticatedT>
declare const guarded: Result<number, NotFoundT | ForbiddenT | UnauthenticatedT | ConflictT>
declare const missing: Result<string, NotFoundT>

describe("next types", () => {
  test("tryAsync maps via the catch handler", () => {
    expectTypeOf(tryAsync(async () => 1, { catch: () => NotFound({ id: "1" }) })).toEqualTypeOf<
      AsyncResult<number, NotFoundT>
    >()
  })

  test("toResponse takes the status map and returns a Response", () => {
    expectTypeOf(toResponse(missing, { NotFound: 404 })).toEqualTypeOf<Response>()
  })

  test("orNotFound removes NotFound from E", () => {
    expectTypeOf(orNotFound(loaded)).toEqualTypeOf<Result<number, ConflictT>>()
  })

  test("orForbidden removes Forbidden from E", () => {
    expectTypeOf(orForbidden(guarded)).toEqualTypeOf<
      Result<number, NotFoundT | UnauthenticatedT | ConflictT>
    >()
  })

  test("orRedirect removes Unauthenticated from E", () => {
    expectTypeOf(orRedirect(guarded, "/login")).toEqualTypeOf<Result<number, NotFoundT | ForbiddenT | ConflictT>>()
  })

  test("loaders compose: each removes only its own tag", () => {
    expectTypeOf(orRedirect(orForbidden(orNotFound(guarded)), "/login")).toEqualTypeOf<Result<number, ConflictT>>()
  })

  test("a Result with no loader tag passes through with E unchanged", () => {
    expectTypeOf(orNotFound(ok("x"))).toEqualTypeOf<Result<string, never>>()
    expectTypeOf(orNotFound(err(Conflict({ field: "f" })))).toEqualTypeOf<Result<never, ConflictT>>()
  })

  test("a union argument (guard ? load : err) keeps every Err member in E", () => {
    const pick = (signedIn: boolean) => signedIn ? loaded : err(Unauthenticated({ where: "page" }))
    expectTypeOf(orNotFound(pick(true))).toEqualTypeOf<Result<number, ConflictT | UnauthenticatedT>>()
  })

  test("matchTag over the narrowed Result is exhaustive without the removed tag", () => {
    expectTypeOf(matchTag(orNotFound(loaded), { ok: (n) => n, Conflict: (e) => e.field ?? "" })).toEqualTypeOf<
      number | string
    >()
    // Once every loader tag is gone, `ok` alone is exhaustive.
    expectTypeOf(matchTag(orRedirect(orNotFound(authed), "/login"), { ok: (n) => n })).toEqualTypeOf<number>()
    // The remaining tag is still required.
    // @ts-expect-error: missing the Conflict handler
    matchTag(orNotFound(loaded), { ok: (n) => n })
  })

  test("action returns the ActionState union with ValidationFailure + InternalDefect", async () => {
    const Profile = z.object({ name: z.string() })
    const save = action(Profile, async (input) => ok(input.name))
    expectTypeOf(await save({ ok: null }, new FormData())).toEqualTypeOf<ActionState<string, never>>()
  })

  test("action's error lane is E | ValidationFailure | core/wire's fixed-text InternalDefect", () => {
    type ErrOf<S> = S extends { readonly ok: false; readonly error: infer X } ? X : never
    expectTypeOf<ErrOf<ActionState<string, ConflictT>>>().toEqualTypeOf<
      ConflictT | ValidationFailure | InternalDefect
    >()
    expectTypeOf<InternalDefect["message"]>().toEqualTypeOf<"Internal server error">()
  })

  test("toResponse takes an optional onDefect reporter", () => {
    expectTypeOf(toResponse(missing, undefined, { onDefect: (_c: unknown) => {} })).toEqualTypeOf<Response>()
  })

  test("toResponse's options take safeProps (opt-in allowlist, #122); onDefect still accepted", () => {
    expectTypeOf(toResponse(missing, undefined, { safeProps: ["id"] })).toEqualTypeOf<Response>()
    expectTypeOf(toResponse(missing, { NotFound: 404 }, { safeProps: ["id"], onDefect: (_c: unknown) => {} }))
      .toEqualTypeOf<Response>()
    // @ts-expect-error -- safeProps is a ReadonlyArray of prop names, not a string
    toResponse(missing, undefined, { safeProps: "id" })
  })
})

describe("/client (#53: client-thrown errors only)", () => {
  test("orThrow returns T and lives only on /client, not the react-server root", () => {
    const r: Result<number, NotFoundT | ConflictT> = ok(1)
    expectTypeOf(orThrow(r)).toEqualTypeOf<number>()
    expectTypeOf<typeof NextRoot>().not.toHaveProperty("orThrow")
  })

  test("resultBoundary's fallback gets an unknown error and an unnarrowed tagged error", () => {
    expectTypeOf<BoundaryProps["error"]>().toEqualTypeOf<unknown>()
    expectTypeOf<BoundaryProps["tagged"]>().toEqualTypeOf<TaggedError<string> | undefined>()
    const Boundary = resultBoundary(({ tagged }) => (NotFound.is(tagged) ? tagged.id : null))
    expectTypeOf(Boundary).toEqualTypeOf<ComponentType<{ children?: ReactNode }>>()
  })
})
