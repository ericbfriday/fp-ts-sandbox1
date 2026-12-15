/**
 * What an `sv` route answers about a body hono's `validator` would not read, and about a body that
 * cannot be parsed — pinned per hono version, for the decision note
 * docs/decisions/2026-12-15-hono-sv-unread-body.md (decided 2026-12-15: option D for `json`).
 *
 * For the body targets (`json`, `form`) hono's `validator` reads the request body only when the
 * request's `Content-Type` names that format; otherwise it skips the read and calls the validation
 * function with `{}`. A `fetch` whose body is a JSON string sends `text/plain;charset=UTF-8`, and a
 * missing header does the same, so a schema that accepted `{}` let the handler run with `{}` in
 * place of the body and one that rejected `{}` answered a 422 about a field the client did send.
 * Option D closes that for `json`: `sv` calls `c.req.json()` itself, unconditionally, before
 * validating — the header is not consulted, so there is one rule on every hono version in the peer
 * range. hono caches the parsed body (`#cachedBody`), so the call is a no-op where hono already
 * read the body, and a handler's later `c.req.json()` still returns the real body. A body that
 * cannot be parsed (empty, or not JSON) reaches the schema as `undefined`, so the schema's own 422
 * answers when the schema rejects `undefined`. hono's own answers still come first where hono gives
 * them: under a `Content-Type` naming JSON, an unparsable body is still hono's 400 `Malformed JSON
 * in request body` text — hono's validator reads and throws before `sv` runs. For `form` the pins
 * stand unchanged: hono hands `{}` over and `sv` validates that `{}` (the trap is documented in the
 * README; hono's `parseBody()` has a media-type rule of its own, a different one on 4.10.0, and a
 * browser always sends a form body with a form `Content-Type`).
 *
 * The expectations branch on the installed hono version only for a `Content-Type` naming more than
 * one media type: hono 4.13.27 and 5.0.3 (GHSA-j3r2-rrfw-mq2r) answer that themselves with an
 * `HTTPException(400)` before any validation function runs — through `onErrorHandler` that is
 * hono's text, not a Problem — while on 4.10.0 (the peer floor, where CI's peer-floor row runs this
 * file) and 4.13.24 the request is validated like any other: for `json` now with the real body
 * (`sv` does not look at the header), for `form` still as `{}`. Measured 2026-12-15 on 4.10.0,
 * 4.13.27 and 5.0.3.
 */
import { PROBLEM_CONTENT_TYPE } from "@friday-friday/core/wire"
import { onErrorHandler, sv } from "@friday-friday/hono"
import { Hono } from "hono"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

const honoManifest = readFileSync(join(import.meta.dirname, "..", "node_modules", "hono", "package.json"), "utf8")
// oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
const honoVersion = (JSON.parse(honoManifest) as { version: string }).version

const atLeast = (version: string, major: number, minor: number, patch: number): boolean => {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (parts === null) return false
  const [maj, min, pat] = [Number(parts[1]), Number(parts[2]), Number(parts[3])]
  return maj > major || (maj === major && (min > minor || (min === minor && pat >= patch)))
}

/**
 * True when this hono answers a `Content-Type` with more than one media type itself: 4.13.27 and
 * 5.0.3 carry the guard, each in its own major. A prerelease of one of them, a later minor and a
 * later major are assumed to keep it too (U: none of those versions exists yet); if one does not,
 * the branch that then runs fails, it does not pass silently.
 */
const rejectsTwoMediaTypes = (version: string): boolean => {
  const major = Number(/^(\d+)\./.exec(version)?.[1])
  if (major >= 6) return true
  if (major === 4) return atLeast(version, 4, 13, 27)
  return major === 5 && atLeast(version, 5, 0, 3)
}

const twoMediaTypesRejected = rejectsTwoMediaTypes(honoVersion)

type Target = "json" | "form"

/** The two header shapes used below: a record, or `Headers` (the only way to send one header twice). */
type RequestHeaders = Record<string, string> | Headers

/**
 * One `sv(target, schema)` route, recording what its handler saw, what a handler re-reading the body
 * got (`reread`), and what `onErrorHandler` reported.
 */
const routeWith = (
  target: Target,
  schema: z.ZodType<{ name?: string | undefined }> | z.ZodType<undefined>,
  opts: { reread?: boolean } = {}
) => {
  const seen: Array<unknown> = []
  const reread: Array<unknown> = []
  const reports: Array<unknown> = []
  const app = new Hono()
  app.onError(onErrorHandler({ report: (cause) => reports.push(cause) }))
  app.post("/x", sv(target, schema), async (c) => {
    seen.push(c.req.valid(target))
    if (opts.reread) reread.push(await c.req.json())
    return c.json({ ok: true }, 201)
  })
  return { app, reports, seen, reread }
}

type Route = ReturnType<typeof routeWith>

/** Rejects `{}` (and `undefined`): `name` is required. */
const requiredSchema = z.object({ name: z.string().min(2) })
/** Accepts `{}`: every field optional. Still rejects `undefined` — a zod object does. */
const optionalSchema = z.object({ name: z.string().min(2).optional() })
/** Accepts `undefined`: what a body that cannot be parsed reaches the schema as. */
const undefinedSchema = z.undefined()

/** Per body target: the media type hono reads, a body both schemas accept, and the two routes. */
const targets: Record<Target, { mediaType: string; body: string; rejecting: Route; accepting: Route }> = {
  json: {
    mediaType: "application/json",
    body: JSON.stringify({ name: "widget" }),
    rejecting: routeWith("json", requiredSchema),
    accepting: routeWith("json", optionalSchema)
  },
  form: {
    mediaType: "application/x-www-form-urlencoded",
    body: "name=widget",
    rejecting: routeWith("form", requiredSchema),
    accepting: routeWith("form", optionalSchema)
  }
}

/** The `json` route whose handler re-reads the body, and the one whose schema accepts `undefined`. */
const rereading = routeWith("json", requiredSchema, { reread: true })
const undefinedAccepting = routeWith("json", undefinedSchema)

const allRoutes: ReadonlyArray<Route> = [
  ...Object.values(targets).flatMap((t) => [t.rejecting, t.accepting]),
  rereading,
  undefinedAccepting
]

beforeEach(() => {
  for (const route of allRoutes) {
    route.seen.length = 0
    route.reread.length = 0
    route.reports.length = 0
  }
})

/** Sends a body both schemas accept unless told otherwise, so what an unread request loses is a valid body. */
const post = async (
  route: Route,
  target: Target,
  headers: RequestHeaders,
  // `null` sends NO body at all (an explicit `undefined` would pick the default up).
  body: string | null = targets[target].body
): Promise<Response> =>
  route.app.request("/x", body === null ? { method: "POST", headers } : { method: "POST", headers, body })

const sentTwice = (target: Target, second: string): Headers => {
  const headers = new Headers()
  headers.append("content-type", targets[target].mediaType)
  headers.append("content-type", second)
  return headers
}

/** The body reached the schema parsed and the schema accepted it. */
const expectRanWithBody = (route: Route, res: Response): void => {
  expect(res.status).toBe(201)
  expect(route.seen).toStrictEqual([{ name: "widget" }])
}

/** hono did not read the body: the schema ran on `{}`, and accepted it. (`form` only — `json` reads the body itself.) */
const expectRanWithEmpty = (route: Route, res: Response): void => {
  expect(res.status).toBe(201)
  // Strict: `toEqual` would also accept `{ name: undefined }`; hono handed over exactly `{}`.
  expect(route.seen).toStrictEqual([{}])
  expect(route.reports).toEqual([])
}

/** The schema rejected what it was given, about the `name` field: a 422 `ValidationFailure`. */
const expectNameIs422 = async (route: Route, res: Response): Promise<void> => {
  expect(res.status).toBe(422)
  expect(res.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE)
  expect(await res.json()).toMatchObject({
    tag: "ValidationFailure",
    status: 422,
    issues: [{ path: ["name"], message: expect.any(String) }]
  })
  expect(route.seen).toEqual([])
}

/**
 * The body could not be parsed: the schema was given `undefined` and rejected it — the schema's own
 * 422, whose issue reports what the schema was given (no `path`: hono's 400 text did not answer).
 */
const expectUndefinedIs422 = async (route: Route, res: Response): Promise<void> => {
  expect(res.status).toBe(422)
  expect(res.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE)
  expect(await res.json()).toMatchObject({
    tag: "ValidationFailure",
    status: 422,
    issues: [{ path: [], message: expect.stringMatching(/undefined/) }]
  })
  expect(route.seen).toEqual([])
}

/** The body could not be parsed and the schema accepts `undefined`: the handler ran with it. */
const expectRanWithUndefined = (route: Route, res: Response): void => {
  expect(res.status).toBe(201)
  expect(route.seen).toStrictEqual([undefined])
  expect(route.reports).toEqual([])
}

/** hono answered itself with its `HTTPException`, before the schema ran: hono's text through `onErrorHandler`. */
const expectHonoText = async (route: Route, res: Response, text: string): Promise<void> => {
  expect(res.status).toBe(400)
  expect(res.headers.get("content-type")).toMatch(/^text\/plain/)
  expect(await res.text()).toBe(text)
  expect(route.seen).toEqual([])
  // An HTTPException is a response, not a defect: nothing reaches report.
  expect(route.reports).toEqual([])
}

const bodyTargets = ["json", "form"] as const
const unread: ReadonlyArray<readonly [string, RequestHeaders]> = [
  ["no Content-Type header", {}],
  ["Content-Type: text/plain", { "content-type": "text/plain" }]
]
const twoSpellings = (target: Target): ReadonlyArray<readonly [string, RequestHeaders]> => [
  ["in one header", { "content-type": `${targets[target].mediaType}, text/plain` }],
  ["in the header sent twice", sentTwice(target, "text/plain")]
]

for (const target of bodyTargets) {
  const { rejecting, accepting } = targets[target]

  describe(`sv(${target}, schema) when hono reads the body (control)`, () => {
    it("the handler gets the parsed body, whichever schema", async () => {
      for (const route of [rejecting, accepting]) {
        expectRanWithBody(route, await post(route, target, { "content-type": targets[target].mediaType }))
      }
    })
  })
}

describe("sv(json, schema) when the Content-Type does not name JSON: sv reads the body itself (option D)", () => {
  for (const [how, headers] of unread) {
    it(`${how}: a JSON body reaches the schema parsed, whichever schema`, async () => {
      for (const route of [targets.json.rejecting, targets.json.accepting]) {
        expectRanWithBody(route, await post(route, "json", headers))
      }
    })
  }

  it("Content-Type: text/plain: a body that parses but fails the schema answers the schema's 422 about the real fields", async () => {
    // `{"name":"x"}` parses; min(2) rejects it. `{}` parses; the required field is missing from a
    // body that WAS read — not hono's unread `{}`.
    for (const body of ["{\"name\":\"x\"}", "{}"]) {
      await expectNameIs422(
        targets.json.rejecting,
        await post(targets.json.rejecting, "json", { "content-type": "text/plain" }, body)
      )
    }
  })

  it.each([
    ["an empty body", ""],
    ["a body that is not JSON", "{"]
  ])(
    "%s with Content-Type: text/plain: hono's 400 'Malformed JSON in request body' does not answer - the schema gets undefined and rejects it",
    async (_case, body) => {
      await expectUndefinedIs422(
        targets.json.rejecting,
        await post(targets.json.rejecting, "json", { "content-type": "text/plain" }, body)
      )
    }
  )

  it("no body at all and no Content-Type header: the schema gets undefined and rejects it (was: the handler ran with {})", async () => {
    await expectUndefinedIs422(targets.json.accepting, await post(targets.json.accepting, "json", {}, null))
  })

  it.each([
    ["an empty body", { "content-type": "text/plain" }, ""],
    ["no body at all", {}, null]
  ])("%s: a schema that accepts undefined lets the handler run with it", async (_case, headers, body) => {
    expectRanWithUndefined(undefinedAccepting, await post(undefinedAccepting, "json", headers, body))
  })

  it("a handler's later c.req.json() still returns the real body (hono caches what sv read)", async () => {
    expectRanWithBody(rereading, await post(rereading, "json", { "content-type": "text/plain" }))
    expect(rereading.reread).toStrictEqual([{ name: "widget" }])
  })
})

describe("sv(form, schema) when hono does not read the body: no Content-Type, or one that names another format (the documented trap)", () => {
  for (const [how, headers] of unread) {
    it(`${how}: pins the gap (decision note) - a schema that accepts {} lets the handler run with {}`, async () => {
      expectRanWithEmpty(targets.form.accepting, await post(targets.form.accepting, "form", headers))
    })

    it(`${how}: a schema that rejects {} answers the 422, about a body the client did send`, async () => {
      await expectNameIs422(targets.form.rejecting, await post(targets.form.rejecting, "form", headers))
    })
  }
})

describe("sv(json, schema) with a Content-Type naming two media types (GHSA-j3r2-rrfw-mq2r)", () => {
  for (const [how, headers] of twoSpellings("json")) {
    it.skipIf(twoMediaTypesRejected)(
      `${how}: before hono 4.13.27 / 5.0.3 - sv reads the body itself: the handler gets the parsed body, whichever schema`,
      async () => {
        for (const route of [targets.json.rejecting, targets.json.accepting]) {
          expectRanWithBody(route, await post(route, "json", headers))
        }
      }
    )

    it.skipIf(!twoMediaTypesRejected)(
      `${how}: hono 4.13.27 / 5.0.3 and later - hono's own 400 text through onErrorHandler, not a Problem; the schema never runs`,
      async () => {
        for (const route of [targets.json.rejecting, targets.json.accepting]) {
          await expectHonoText(route, await post(route, "json", headers), "Invalid Content-Type")
        }
      }
    )
  }
})

describe("sv(form, schema) with a Content-Type naming two media types (GHSA-j3r2-rrfw-mq2r)", () => {
  for (const [how, headers] of twoSpellings("form")) {
    it.skipIf(twoMediaTypesRejected)(
      `${how}: before hono 4.13.27 / 5.0.3 - as an unread body, a schema that accepts {} lets the handler run with {}`,
      async () => {
        expectRanWithEmpty(targets.form.accepting, await post(targets.form.accepting, "form", headers))
      }
    )

    it.skipIf(twoMediaTypesRejected)(
      `${how}: before hono 4.13.27 / 5.0.3 - as an unread body, a schema that rejects {} answers the 422`,
      async () => {
        await expectNameIs422(targets.form.rejecting, await post(targets.form.rejecting, "form", headers))
      }
    )

    it.skipIf(!twoMediaTypesRejected)(
      `${how}: hono 4.13.27 / 5.0.3 and later - hono's own 400 text through onErrorHandler, not a Problem; the schema never runs`,
      async () => {
        for (const route of [targets.form.rejecting, targets.form.accepting]) {
          await expectHonoText(route, await post(route, "form", headers), "Invalid Content-Type")
        }
      }
    )
  }
})

describe("sv(json, schema) when hono reads the body and cannot parse it", () => {
  it.each([
    ["an empty body", ""],
    ["a body that is not JSON", "{"]
  ])(
    "%s with Content-Type: application/json: hono's own 400 text through onErrorHandler, not a Problem; the schema never runs (hono's validator reads and throws before sv)",
    async (_case, body) => {
      for (const route of [targets.json.rejecting, targets.json.accepting]) {
        await expectHonoText(
          route,
          await post(route, "json", { "content-type": targets.json.mediaType }, body),
          "Malformed JSON in request body"
        )
      }
    }
  )
})

describe("the version switch", () => {
  it.each(
    [
      ["4.10.0", false],
      ["4.13.24", false],
      ["4.13.27", true],
      ["5.0.1", false],
      ["5.0.3", true]
    ] as const
  )("hono %s rejects two media types itself: %s", (version, expected) => {
    expect(rejectsTwoMediaTypes(version)).toBe(expected)
  })
})
