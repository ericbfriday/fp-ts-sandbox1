/**
 * What an `sv` route does when hono's `validator` does not read the body - pinned per hono version,
 * for the decision note docs/decisions/2026-12-15-hono-sv-unread-body.md (proposed).
 *
 * For the body targets (`json`, `form`) hono's `validator` reads the body only when the request's
 * `Content-Type` names that format; otherwise it skips the read and calls the validation function
 * with `{}`. `sv` then parses `{}`, not the request. A schema that rejects `{}` answers the 422 with
 * issues about a body the client did send; one that accepts `{}` (every field optional, the shape of
 * a PATCH) lets the handler run with `{}` in place of the body. That is so on every version in the
 * peer range. hono 4.13.27 and 5.0.3 (GHSA-j3r2-rrfw-mq2r) changed one case, a `Content-Type`
 * naming more than one media type, to hono's own `HTTPException(400)`: through `onErrorHandler`
 * that is hono's text, not a Problem.
 *
 * The expectations branch on the installed hono version, so each case runs under the versions that
 * show it: the earlier behaviour under 4.10.0 (the peer floor, where CI's peer-floor row runs this
 * file) and 4.13.24, the later under 4.13.27 and 5.0.3. Measured 2026-12-15 on those and on 5.0.1.
 *
 * Two more hono answers that are not a Problem are pinned at the end: a body hono does read and
 * cannot parse is hono's 400 text, on every version. And "names that format" is stricter at the peer
 * floor: on 4.10.0 three spellings of a single JSON media type are not read either
 * (`Application/JSON` among them; the note has the table, measured 2026-12-15 on 4.10.0 and 4.13.24).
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

/** One `sv(target, schema)` route, recording what its handler saw and what `onErrorHandler` reported. */
const routeWith = (target: Target, schema: z.ZodType<{ name?: string | undefined }>) => {
  const seen: Array<unknown> = []
  const reports: Array<unknown> = []
  const app = new Hono()
  app.onError(onErrorHandler({ report: (cause) => reports.push(cause) }))
  app.post("/x", sv(target, schema), (c) => {
    seen.push(c.req.valid(target))
    return c.json({ ok: true }, 201)
  })
  return { app, reports, seen }
}

type Route = ReturnType<typeof routeWith>

/** Rejects `{}`: `name` is required. */
const requiredSchema = z.object({ name: z.string().min(2) })
/** Accepts `{}`: every field optional. */
const optionalSchema = z.object({ name: z.string().min(2).optional() })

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

const allRoutes: ReadonlyArray<Route> = Object.values(targets).flatMap((t) => [t.rejecting, t.accepting])

beforeEach(() => {
  for (const route of allRoutes) {
    route.seen.length = 0
    route.reports.length = 0
  }
})

/** Sends a body both schemas accept unless told otherwise, so what an unread request loses is a valid body. */
const post = async (
  route: Route,
  target: Target,
  headers: RequestHeaders,
  body: string | undefined = targets[target].body
): Promise<Response> => route.app.request("/x", { method: "POST", headers, body })

const sentTwice = (target: Target, second: string): Headers => {
  const headers = new Headers()
  headers.append("content-type", targets[target].mediaType)
  headers.append("content-type", second)
  return headers
}

/** hono read the body and the schema accepted it. */
const expectRanWithBody = (route: Route, res: Response): void => {
  expect(res.status).toBe(201)
  expect(route.seen).toStrictEqual([{ name: "widget" }])
}

/** hono did not read the body: the schema ran on `{}`, and accepted it. */
const expectRanWithEmpty = (route: Route, res: Response): void => {
  expect(res.status).toBe(201)
  // Strict: `toEqual` would also accept `{ name: undefined }`; hono handed over exactly `{}`.
  expect(route.seen).toStrictEqual([{}])
  expect(route.reports).toEqual([])
}

/** hono did not read the body: the schema ran on `{}`, and rejected it. */
const expectEmptyIs422 = async (route: Route, res: Response): Promise<void> => {
  expect(res.status).toBe(422)
  expect(res.headers.get("content-type")).toBe(PROBLEM_CONTENT_TYPE)
  expect(await res.json()).toMatchObject({
    tag: "ValidationFailure",
    status: 422,
    issues: [{ path: ["name"], message: expect.any(String) }]
  })
  expect(route.seen).toEqual([])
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

  describe(`sv(${target}, schema) when hono does not read the body: no Content-Type, or one that names another format`, () => {
    for (const [how, headers] of unread) {
      it(`${how}: pins the gap (decision note) - a schema that accepts {} lets the handler run with {}`, async () => {
        expectRanWithEmpty(accepting, await post(accepting, target, headers))
      })

      it(`${how}: a schema that rejects {} answers the 422, about a body the client did send`, async () => {
        await expectEmptyIs422(rejecting, await post(rejecting, target, headers))
      })
    }
  })

  describe(`sv(${target}, schema) with a Content-Type naming two media types (GHSA-j3r2-rrfw-mq2r)`, () => {
    for (const [how, headers] of twoSpellings(target)) {
      it.skipIf(twoMediaTypesRejected)(
        `${how}: before hono 4.13.27 / 5.0.3 - as an unread body, a schema that accepts {} lets the handler run with {}`,
        async () => {
          expectRanWithEmpty(accepting, await post(accepting, target, headers))
        }
      )

      it.skipIf(twoMediaTypesRejected)(
        `${how}: before hono 4.13.27 / 5.0.3 - as an unread body, a schema that rejects {} answers the 422`,
        async () => {
          await expectEmptyIs422(rejecting, await post(rejecting, target, headers))
        }
      )

      it.skipIf(!twoMediaTypesRejected)(
        `${how}: hono 4.13.27 / 5.0.3 and later - hono's own 400 text through onErrorHandler, not a Problem; the schema never runs`,
        async () => {
          for (const route of [rejecting, accepting]) {
            await expectHonoText(route, await post(route, target, headers), "Invalid Content-Type")
          }
        }
      )
    }
  })
}

describe("sv(json, schema) when hono reads the body and cannot parse it", () => {
  it.each([
    ["an empty body", ""],
    ["a body that is not JSON", "{"]
  ])(
    "%s with Content-Type: application/json: hono's own 400 text through onErrorHandler, not a Problem; the schema never runs",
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

  it("no body at all and no Content-Type header: pins the gap (decision note) - the handler runs with {}", async () => {
    expectRanWithEmpty(targets.json.accepting, await post(targets.json.accepting, "json", {}, undefined))
  })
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
