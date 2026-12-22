/**
 * `@friday-friday/trpc` type tests — pins the DECLARED-error contract of `fromTRPC`
 * (tRPC types the formatter shape globally, not per procedure — report §5.3 design limit)
 * and the dual-channel procedure shapes.
 */
import { type Conflict, err, NotFound, ok, type Result } from "@friday-friday/core"
import type { WireError } from "@friday-friday/core/wire"
import {
  type ErrorFormatter,
  errorFormatter,
  fromTRPC,
  resultMiddleware,
  resultResolver,
  type TRPCTransportError
} from "@friday-friday/trpc"
import { type AnyTRPCMiddlewareFunction, initTRPC, type TRPCError } from "@trpc/server"
import { describe, expectTypeOf, it } from "vitest"
import { z } from "zod"

type NotFoundE = ReturnType<typeof NotFound>
type ConflictE = ReturnType<typeof Conflict>

describe("fromTRPC declared-error contract", () => {
  it("declared union survives the bridge (AsyncResult<T, E | TRPCTransportError>)", async () => {
    const r = fromTRPC<{ id: string; name: string }, NotFoundE | ConflictE>(
      Promise.resolve({ id: "1", name: "ada" })
    )
    const awaited = await r
    // The bridge resolves to exactly this Result (asserted on the value, not via an annotated const).
    expectTypeOf(awaited).toEqualTypeOf<
      Result<{ id: string; name: string }, NotFoundE | ConflictE | TRPCTransportError>
    >()
    if (!awaited.ok) {
      expectTypeOf(awaited.error._tag).toEqualTypeOf<"NotFound" | "Conflict" | "TRPCTransportError">()
    } else {
      expectTypeOf(awaited.value).toEqualTypeOf<{ id: string; name: string }>()
    }
  })

  it("default E is TRPCTransportError", async () => {
    const r = fromTRPC<string>(Promise.resolve("v"))
    const awaited = await r
    if (!awaited.ok) expectTypeOf(awaited.error._tag).toEqualTypeOf<"TRPCTransportError">()
  })

  it("accepts PromiseLike (tRPC's TRPCTaggedPromise)", async () => {
    // A real Promise IS a PromiseLike; the point is fromTRPC's parameter type.
    const tagged: PromiseLike<number> = Promise.resolve(1)
    const r = fromTRPC<number, NotFoundE>(tagged)
    const awaited = await r
    if (awaited.ok) expectTypeOf(awaited.value).toEqualTypeOf<number>()
    else expectTypeOf(awaited.error._tag).toEqualTypeOf<"NotFound" | "TRPCTransportError">()
  })
})

describe("errorFormatter shape (data.friday_friday, RFC-0001 §7 naming)", () => {
  it("adds friday_friday: WireError | null to tRPC's shape and keeps the shape's own members", () => {
    const format = errorFormatter({ report: () => undefined })
    type Shape = ReturnType<typeof format<{ message: string; code: number; data: { code: string } }>>
    expectTypeOf<Shape["data"]["friday_friday"]>().toEqualTypeOf<WireError | null>()
    expectTypeOf<Shape["data"]["code"]>().toEqualTypeOf<string>()
    expectTypeOf<Shape["code"]>().toEqualTypeOf<number>()
  })

  it("plugs into initTRPC.create", () => {
    const t = initTRPC.create({ errorFormatter: errorFormatter() })
    expectTypeOf(t.router({})).not.toBeAny()
  })

  it("options take safeProps (opt-in allowlist, #122) alongside report", () => {
    expectTypeOf(errorFormatter({ safeProps: ["id"] })).toEqualTypeOf<ErrorFormatter>()
    expectTypeOf(errorFormatter({ report: () => undefined, safeProps: ["id"] })).toEqualTypeOf<ErrorFormatter>()
    // @ts-expect-error -- safeProps is a ReadonlyArray of prop names, not a string
    errorFormatter({ safeProps: "id" })
  })
})

describe("resultMiddleware public type (#57: stable @trpc/server entry points only)", () => {
  it("is exactly tRPC's stable root AnyTRPCMiddlewareFunction (not any, not an unstable-core type)", () => {
    expectTypeOf(resultMiddleware({ NotFound: "NOT_FOUND" })).toEqualTypeOf<AnyTRPCMiddlewareFunction>()
  })

  it("map values are exactly TRPCError's code union (derived from the stable root class)", () => {
    expectTypeOf(resultMiddleware).parameter(0).toEqualTypeOf<{ readonly [tag: string]: TRPCError["code"] }>()
    // @ts-expect-error -- not a tRPC error code
    resultMiddleware({ NotFound: "NOPE" })
  })

  it("plugs into procedure.use()", () => {
    const t = initTRPC.create()
    const domain = t.procedure.use(resultMiddleware({ NotFound: "NOT_FOUND" }))
    const router = t.router({ ping: domain.query(() => "pong") })
    expectTypeOf(router.ping).not.toBeAny()
  })
})

describe("resultResolver (#108): .output() with the error channel, no casts", () => {
  const t = initTRPC.context<{ uid: string }>().create()
  const user = z.object({ id: z.string() })

  it("ctx and input are inferred from the procedure; the client output type is T, not the Result", () => {
    const router = t.router({
      me: t.procedure.input(z.string()).output(user).query(
        resultResolver({ NotFound: "NOT_FOUND" }, ({ ctx, input }) => {
          expectTypeOf(ctx.uid).toEqualTypeOf<string>()
          expectTypeOf(input).toEqualTypeOf<string>()
          return input === ctx.uid ? ok({ id: input }) : err(NotFound({ id: input }))
        })
      ),
      double: t.procedure.input(z.number()).mutation(resultResolver({}, async ({ input }) => ok(input * 2)))
    })
    expectTypeOf<typeof router.me._def.$types.output>().toEqualTypeOf<{ id: string }>()
    expectTypeOf<typeof router.double._def.$types.output>().toEqualTypeOf<number>()
  })

  it("an Ok value that doesn't match the output schema is a type error", () => {
    t.procedure.output(user).query(
      // @ts-expect-error -- `{ nope }` is not the output schema's type
      resultResolver({}, () => ok({ nope: 1 }))
    )
  })

  it("map values are exactly TRPCError's code union", () => {
    expectTypeOf(resultResolver).parameter(0).toEqualTypeOf<{ readonly [tag: string]: TRPCError["code"] }>()
  })
})
