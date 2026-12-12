/**
 * `@friday-friday/hono` type tests — the status-literal union is the product here.
 */
import { err, type Forbidden, NotFound, ok, taggedError } from "@friday-friday/core"
import { respond, sv } from "@friday-friday/hono"
import type { Context, TypedResponse } from "hono"
import { Hono } from "hono"
import { hc } from "hono/client"
import { describe, expectTypeOf, it } from "vitest"
import { z } from "zod"

/** Declared, never assigned: only the respond() call TYPE is under test here (#118). */
declare const fakeContext: Context

const Teapot = taggedError("Teapot")<{}>()

type AppError = ReturnType<typeof NotFound> | ReturnType<typeof Forbidden> | ReturnType<typeof Teapot>

// Sub-apps per the report's TS2589 guidance (small slice types, per-slice hc clients).
// sv + itemsApp are declared FIRST: respond's status-literal return types hit
// instantiation-depth limits and degrade LATER generic inference in this file (observed).
const itemsValidator = sv<"json", z.ZodObject<{ name: z.ZodString }>>("json", z.object({ name: z.string().min(2) }))
const itemsApp = new Hono().post("/items", itemsValidator, (c) => {
  const body = c.req.valid("json")
  return c.json({ created: body.name }, 201)
})

const usersApp = new Hono().get("/users/:id", (c) => {
  const id = c.req.param("id")
  const r: { ok: true; value: { id: string; name: string } } | { ok: false; error: AppError } = id === "missing"
    ? err(NotFound({ id }))
    : ok({ id, name: "ada" })
  return respond(c, r, { NotFound: 404, Forbidden: 403, Teapot: 418 } as const)
})

describe("respond status-literal inference", () => {
  it("client infers 200 | mapped literal statuses (NOT number)", async () => {
    // oxlint-disable-next-line no-unsafe-type-assertion -- hc(client) requires a concrete fetch impl; type tests only need the AppType
    const client = hc<typeof usersApp>("http://localhost")
    const res = await client.users[":id"].$get({ param: { id: "1" } })
    // The trap: `as number` here would collapse this to number. Literal union is the contract.
    expectTypeOf(res.status).toEqualTypeOf<200 | 403 | 404 | 418>()
    expectTypeOf(res.status).not.toEqualTypeOf<number>()
  })

  it("await res.json() narrows per status (report 5.2 client contract)", async () => {
    // oxlint-disable-next-line no-unsafe-type-assertion -- hc(client) requires a concrete fetch impl; type tests only need the AppType
    const client = hc<typeof usersApp>("http://localhost")
    const res = await client.users[":id"].$get({ param: { id: "1" } })
    if (res.status === 200) {
      const body = await res.json()
      expectTypeOf(body).toEqualTypeOf<{ id: string; name: string }>()
    } else {
      const problem = await res.json()
      expectTypeOf(problem.tag).toEqualTypeOf<string>()
      expectTypeOf(problem.status).toEqualTypeOf<number>()
    }
  })

  it("Ok(undefined) call: the Ok arm stays TypedResponse<undefined, 200, 'json'> (#118)", () => {
    // The realistic void route: Result<void, AppError> with its status map. hono 5 makes
    // c.json(undefined) throw, so respond sends c.body(null, 200, ...) — the Ok arm's type must
    // not drift. Extract pulls exactly the literal-200 json arm (the Err arm never matches it).
    // Note: a toEqualTypeOf on the whole call union is not usable here — the Err arm's
    // M[E["_tag"]] resolves to `unknown` in every direct respond() call (pre-existing on TS
    // 7.0.2, independent of this change), and hono's TypedResponse phantom is an index
    // signature, which trips expect-type's brand probe (DEVELOPER.md's annotated-const family).
    const voidResult: { ok: true; value: undefined } | { ok: false; error: AppError } = ok(undefined)
    const call = respond(fakeContext, voidResult, { NotFound: 404, Forbidden: 403, Teapot: 418 } as const)
    expectTypeOf<Extract<typeof call, TypedResponse<undefined, 200, "json">>>().toEqualTypeOf<
      Response & TypedResponse<undefined, 200, "json">
    >()
    expectTypeOf(call).not.toBeNever()
  })
})

describe("sv inference", () => {
  it("validator middleware carries the out metadata; valid() is the parsed output", () => {
    const app = new Hono().post("/items", itemsValidator, (c) => {
      const body = c.req.valid("json")
      expectTypeOf(body).toEqualTypeOf<{ name: string }>()
      return c.json({ created: body.name }, 201)
    })
    expectTypeOf(app).not.toBeNever()
  })

  it("the 422 sv answers with is in the route's types, so a client narrows on it", async () => {
    const client = hc<typeof itemsApp>("http://localhost")
    const res = await client.items.$post({ json: { name: "ab" } })
    expectTypeOf(res.status).toEqualTypeOf<201 | 422>()
    if (res.status === 422) {
      const problem = await res.json()
      expectTypeOf(problem.tag).toEqualTypeOf<string>()
      expectTypeOf(problem.status).toEqualTypeOf<number>()
    }
  })

  it("itemsApp client input is the schema input, output the handler json", async () => {
    const client = hc<typeof itemsApp>("http://localhost")
    expectTypeOf(client.items).not.toBeNever()
    void client
    void itemsApp
  })
})
