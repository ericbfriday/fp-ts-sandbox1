/**
 * `@friday-friday/query` type tests against the REAL `@tanstack/react-query` hooks (#58).
 * `resultQueryOptions` must accept `queryFn: skipToken` exactly where TanStack's own
 * `queryOptions` does (conditional queries), and must not leak `SkipToken` into options built
 * without it, or `useSuspenseQuery` (which rejects `skipToken`) would stop compiling.
 *
 * The `Register` augmentation below is TanStack's own global-error hook ("Registering a global
 * Error" in its TypeScript guide). It is program-wide, which is what makes the last describe
 * honest: the same augmentation that types a hand-written `useQuery` must leave options built
 * by `resultQueryOptions` alone.
 */
import { type Forbidden, type NotFound, ok, type Result } from "@friday-friday/core"
import { resultQueryOptions } from "@friday-friday/query"
import { QueryClient } from "@tanstack/query-core"
import { skipToken, useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query"
import { describe, expectTypeOf, it } from "vitest"

type NotFoundE = ReturnType<typeof NotFound>
type ForbiddenE = ReturnType<typeof Forbidden>

// Design Report §5.4 ("Global error typing"): TanStack's `Register { defaultError }`, as its docs
// show it. Checked against those docs and against the types at 5.62.0 (the peer floor) and
// 5.107.1.
declare module "@tanstack/react-query" {
  interface Register {
    defaultError: NotFoundE
  }
}

const fetchUser = (_signal: AbortSignal): Promise<Result<{ id: string }, NotFoundE>> => Promise.resolve(ok({ id: "1" }))
declare const userId: string | undefined

describe("resultQueryOptions + skipToken (real useQuery)", () => {
  it("accepts queryFn: skipToken on its own", () => {
    const opts = resultQueryOptions({ queryKey: ["user"], queryFn: skipToken })
    expectTypeOf(useQuery(opts).data).toEqualTypeOf<unknown>()
  })

  it("accepts a conditional fetcher-or-skipToken and still infers data and E", () => {
    const opts = resultQueryOptions({ queryKey: ["user", userId] as const, queryFn: userId ? fetchUser : skipToken })
    expectTypeOf(useQuery(opts).data).toEqualTypeOf<{ id: string } | undefined>()
    expectTypeOf(useQuery(opts).error).toEqualTypeOf<NotFoundE | null>()
  })

  it("keeps useSuspenseQuery working when skipToken is not used", () => {
    const opts = resultQueryOptions({ queryKey: ["user"], queryFn: fetchUser })
    expectTypeOf(useSuspenseQuery(opts).data).toEqualTypeOf<{ id: string }>()
  })

  it("rejects skipToken options in useSuspenseQuery, as TanStack does", () => {
    const opts = resultQueryOptions({ queryKey: ["user"], queryFn: userId ? fetchUser : skipToken })
    // @ts-expect-error - Suspense hooks cannot render a disabled query, so skipToken is refused
    useSuspenseQuery(opts)
  })
})

// A registered default applies wherever no error type is given. `resultQueryOptions` gives
// `E` explicitly (and tags the key with it), so the registration cannot reach it.
describe("a registered defaultError (TanStack's Register)", () => {
  it("is live: a hand-written useQuery and useMutation read error as the registered type", () => {
    expectTypeOf(useQuery({ queryKey: ["plain"], queryFn: () => Promise.resolve(1) }).error).toEqualTypeOf<
      NotFoundE | null
    >()
    expectTypeOf(
      useMutation({
        mutationFn: async () => {
          throw new Error("boom")
        }
      }).error
    ).toEqualTypeOf<NotFoundE | null>()
  })

  it("does not reach resultQueryOptions: error stays the fetcher's E, not the registered default", () => {
    const opts = resultQueryOptions({
      queryKey: ["user"],
      queryFn: (): Promise<Result<{ id: string }, ForbiddenE>> => Promise.resolve(ok({ id: "1" }))
    })
    expectTypeOf(useQuery(opts).error).toEqualTypeOf<ForbiddenE | null>()
    expectTypeOf(new QueryClient().getQueryState(opts.queryKey)?.error).toEqualTypeOf<
      ForbiddenE | null | undefined
    >()
  })
})
