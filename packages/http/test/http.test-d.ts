/**
 * `@friday-friday/http` type tests: the transport arms of `FetchError` are core's own fixed
 * vocabulary (ADR-0005, #90), not local re-derivations (#64), and `fetchResult`'s `T` is driven
 * by `opts.schema` (decision note 2026-12-14-fetchresult-schema-typing). Vendor pinned on zod,
 * the package's devDependency; valibot is not installed here.
 */
import type { AsyncResult, NetworkError, Timeout } from "@friday-friday/core"
import { type FetchError, fetchResult, type HttpError } from "@friday-friday/http"
import type { StandardSchemaV1, ValidationFailure } from "@friday-friday/schema"
import { describe, expectTypeOf, test } from "vitest"
import { z } from "zod"

describe("http types", () => {
  test("FetchError's Timeout arm is core root's Timeout type", () => {
    expectTypeOf<Extract<FetchError, { readonly _tag: "Timeout" }>>().toEqualTypeOf<Timeout>()
  })

  test("FetchError's NetworkError arm is core's NetworkError, so `reason` is optional", () => {
    expectTypeOf<Extract<FetchError, { readonly _tag: "NetworkError" }>>().toEqualTypeOf<NetworkError>()
    expectTypeOf<Extract<FetchError, { readonly _tag: "NetworkError" }>["reason"]>().toEqualTypeOf<
      string | undefined
    >()
  })

  test("FetchError is exactly the adapter tag plus core's and schema's types", () => {
    expectTypeOf<FetchError>().toEqualTypeOf<HttpError | NetworkError | Timeout | ValidationFailure>()
  })
})

describe("fetchResult's schema drives T", () => {
  const User = z.object({ id: z.string(), name: z.string() })

  test("a call with a schema infers the schema's output type", () => {
    expectTypeOf(fetchResult("/users/1", { schema: User })).toEqualTypeOf<
      AsyncResult<{ id: string; name: string }, FetchError>
    >()
  })

  test("every pre-change call shape still compiles", () => {
    // explicit type argument with a schema (the README's old example shape, still valid)
    expectTypeOf(fetchResult<{ id: string; name: string }>("/users/1", { schema: User })).toEqualTypeOf<
      AsyncResult<{ id: string; name: string }, FetchError>
    >()
    // no schema, no type argument: raw JSON, `unknown`
    expectTypeOf(fetchResult("/users/1")).toEqualTypeOf<AsyncResult<unknown, FetchError>>()
    // no schema with a type argument: the caller's raw-JSON contract
    expectTypeOf(fetchResult<{ id: string }>("/users/1")).toEqualTypeOf<AsyncResult<{ id: string }, FetchError>>()
    // 204/205 mode: `void`
    expectTypeOf(fetchResult<void>("/users/1")).toEqualTypeOf<AsyncResult<void, FetchError>>()
  })

  test("an explicit type argument disagreeing with the schema's output is TS2322", () => {
    expectTypeOf(
      fetchResult<{ id: number }>("/users/1", {
        // @ts-expect-error TS2322: User is not assignable to StandardSchemaV1<unknown, { id: number }>
        schema: User
      })
    ).toEqualTypeOf<AsyncResult<{ id: number }, FetchError>>()
  })

  test("a schema-validated 204 call needs no type argument: fetchResult<void> with a schema is TS2322", () => {
    expectTypeOf(
      fetchResult<void>("/users/1", {
        // @ts-expect-error TS2322: void disagrees with User's output; this call compiled before the schema drove T
        schema: User
      })
    ).toEqualTypeOf<AsyncResult<void, FetchError>>()
  })

  test("a validate-only StandardSchemaV1 (no `types` property) still compiles and infers unknown", () => {
    const validateOnly: StandardSchemaV1 = {
      "~standard": {
        version: 1,
        vendor: "hand-rolled",
        validate: (value: unknown) => ({ value })
      }
    }
    expectTypeOf(fetchResult("/users/1", { schema: validateOnly })).toEqualTypeOf<AsyncResult<unknown, FetchError>>()
  })
})
