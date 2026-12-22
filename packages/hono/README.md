# @friday-friday/hono

Hono server adapter: return Results from handlers with status-literal typing (the `hc` client
infers `res.status` as a narrow union), RFC 9457 problem bodies, Standard Schema validation, and
a defect-proof `onError`.

<!-- llms - `@friday-friday/hono` — Hono server adapter: `respond(c, result, statuses)` keeps status-literal unions (hc client infers `res.status` as `200 | 404 | ...`), `problem()` RFC 9457, `sv()` Standard Schema validation (422 Problem), `onErrorHandler` (HTTPException passthrough with headers; sanitized 500 for defects). -->

## Try it

```ts
import { err, NotFound, ok, type Result } from "@friday-friday/core"
import { respond } from "@friday-friday/hono"
import { Hono } from "hono"

type User = { id: string; name: string }

const getUser = (id: string): Promise<Result<User, NotFound>> =>
  id === "u1"
    ? Promise.resolve(ok({ id: "u1", name: "Ada" }))
    : Promise.resolve(err(NotFound({ resource: "user", id })))

const app = new Hono().get(
  "/users/:id",
  (c) => getUser(c.req.param("id")).then((r) => respond(c, r, { NotFound: 404 } as const))
)

// GET /users/u1 -> 200 application/json: {"id":"u1","name":"Ada"}
// GET /users/u2 -> 404 application/problem+json:
//   {"type":"https://friday-friday.dev/errors/not-found","title":"Not Found",
//    "status":404,"tag":"NotFound","resource":"user","id":"u2"}
// an hc<typeof app> client infers res.status as 200 | 404 — never number
```

## Install

```
pnpm add @friday-friday/hono hono @friday-friday/core @friday-friday/schema
```

Core is a peer of every adapter, and schema is a peer of this one (ADR-0006), so an app installs one copy of each.

## Compatibility

| peer                                            | range         | floor tested by CI                             |
| ----------------------------------------------- | ------------- | ---------------------------------------------- |
| `hono`                                          | `^4.10`       | 4.10.0 (peer-floor matrix; devDep pin 4.13.27) |
| `@friday-friday/core` / `@friday-friday/schema` | `workspace:^` | workspace                                      |

hono 5 (stable since 2026-12-08) sits outside the peer range for now. The suite was run against
5.0.1 on 2026-12-12 and 5.0.3 on 2026-12-15: everything passes, with one absorbed trap — `respond` keeps `Ok(undefined)` a
200 where hono 5's `c.json(undefined)` throws — and one documented difference: for a non-`Error`
throw, `onErrorHandler`'s `report` receives hono 5's wrapper `Error`, not the raw value. A
non-blocking CI job keeps that evidence current. `hc` has also been driven against a real hono 5
server, under Bun and under Deno. Widening the range is the maintainer's call
(docs/decisions/2026-12-12-hono-5.md; Design Report §5.2 trap 4).

## Errors

| tag                               | props           | `/wire` status                                                                                             | owner                   |
| --------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------- |
| whatever `E` your handlers return | per RFC-0001 §2 | `respond`: your `statuses` map only (an unmapped tag is masked); `problem`: RFC-0001 §6 defaults fill gaps | your app                |
| `ValidationFailure`               | `issues`        | 422 — what `sv` answers with                                                                               | `@friday-friday/schema` |
| `InternalDefect`                  | —               | 500 — an unmapped tag, a defect, or a non-`HTTPException` throw; fixed message, nothing from the cause     | core `/wire`            |

**A body hono would not read** (decided 2026-12-15; pinned in `test/sv-unread-body.test.ts`;
decision note: `docs/decisions/2026-12-15-hono-sv-unread-body.md`). hono's `validator` reads a
request body only when the request's `Content-Type` names the target's format — a `fetch` whose
body is a JSON string sends `text/plain;charset=UTF-8`, and a missing header does the same. For
`json`, `sv` therefore reads the body itself (`c.req.json()`), whatever the header says: without
that read hono would hand it `{}`, a schema that accepts `{}` would let the handler run without the
client's body, and one that rejects `{}` would answer a 422 about a field the client did send. hono
caches the body's text, so the read is a no-op where hono already read it and a handler's later
`c.req.json()` still gets the real body. A body that cannot be read or parsed — none, not JSON,
or a read that fails mid-stream — reaches the schema as `undefined`, so the schema's own 422 answers — its issue says the schema was given
`undefined`, not that a field was missing. Under a `Content-Type` naming JSON, an unparsable body
is still hono's own 400 `Malformed JSON in request body` text, thrown before `sv` runs. For `form`
the gap stays, documented: hono hands `{}` over for a header that does not name a form format and
`sv` validates that `{}` — hono's `parseBody()` has a media-type rule of its own (a different one
on 4.10.0), and a browser always sends a form body with a form `Content-Type`.

## Validate a body

```ts
import { onErrorHandler, sv } from "@friday-friday/hono"
import { z } from "zod"

const items = new Hono()
items.onError(onErrorHandler({ report: (cause) => console.error(cause) }))
items.post(
  "/items",
  sv("json", z.object({ name: z.string().min(2) })),
  (c) => c.json({ created: c.req.valid("json").name }, 201)
)

// sv("json", …) reads the body itself, Content-Type or not (see "A body hono would not read"
// under Errors); a body it cannot parse reaches the schema as undefined, so the schema answers:
// POST /items {"name":"x"}   -> 422 application/problem+json, tag "ValidationFailure",
//                               issues: [{ path: ["name"], message: "…" }] (vendor extras dropped)
// POST /items {"name":"ok!"} -> 201 {"created":"ok!"}   (c.req.valid sees the parsed output)
// an HTTPException thrown anywhere passes through with its own status AND headers;
// any other throw is the fixed 500 InternalDefect problem, original only to report
```

## API

- `respond(c, r, statuses)` — `Ok(v)` to `c.json(v, 200)`; `Err(e)` to the RFC 9457 body at the
  literal status `statuses[e._tag]` (a `StatusMap`: every tag of `E` mapped), sent as
  `application/problem+json`. The status-literal return type is what keeps `hc` inference narrow.
  Strict at runtime — a tag the map doesn't name (a widened `E`, a cast) is a 500 `InternalDefect`;
  the `Ok(undefined)` degenerate sends an empty 200 JSON body (JSON has no `undefined`).
- `problem(e, status)` — the RFC 9457 body for a tagged error. A status outside 400–599 falls back
  to the RFC-0001 §6 tag defaults; a tag with no default is masked `InternalDefect` 500.
- `sv(target, schema)` — Standard Schema validation middleware (built on hono's `validator`; no
  hono version ships `sValidator`). For `json`, `sv` reads the body itself (`c.req.json()`),
  whatever the request's `Content-Type` — hono caches the body's text, so the read is a no-op where
  hono already read it — and a body it cannot read or parse (none, not JSON, a read that fails
  mid-stream) reaches the schema as `undefined`, so the schema's own 422 answers. For `form`, hono still hands `{}` over for a header
  that does not name a form format, and `sv` validates that `{}` (the trap under Errors). Passing
  values return the parsed output, so `c.req.valid(target)` keeps its type. Failures answer 422
  `ValidationFailure` with issues exactly `{ message, path }` —
  vendor extras (`input`, …) are dropped — and that 422 is in the route's types, as it is for
  hono's own `validator`: an `hc<typeof app>` client's status for a validated route is the
  handler's statuses plus 422. A vendor `validate` that throws is a defect and reaches
  `onErrorHandler` when one is registered (as above); otherwise hono's default error handler
  answers.
- `onErrorHandler({ report? })` — an `HTTPException` (checked structurally, so duplicate hono
  copies are fine) passes through with its own status AND headers; every other throw becomes the
  fixed 500 `InternalDefect` problem, and the original goes to `report`, never to the client.

Need the `safeProps` allowlist on a body? `respond`/`problem` take no options (RFC-0001 §6, #122):
build the body with core's `toProblem(e, status, { safeProps })` and send it with hono's
`c.json(body, status, { "Content-Type": PROBLEM_CONTENT_TYPE })`.

## When not to use this

Client-side error-type inference is the tRPC adapter's data channel, not Hono's; Hono's wire
contract is problem+json + core's `fromWire`/`reconstruct` on the client (a body round-trips: `fromWire` rebuilds
the tagged error, so the `NotFound` above arrives as `{ _tag: "NotFound", resource: "user", id: "u2" }`).

## Traps absorbed

- `hc` infers only from chained routes and literal status codes; `c.json(x, status as number)`
  collapses the union. `respond` maps each tagged error to its LITERAL status (Design Report §5.2).
- Big monolithic `AppType`s hit TS2589. Split routes into per-slice sub-apps and export per-slice
  `hc<typeof users>` clients (Design Report §5.2; observed live in `test/hono.test.ts` — `respond`'s
  status-literal return types degrade generic inference for LATER declarations in the same file).
- A route whose handler only throws has the return type `never`, and hono types `hc<typeof app>`
  as `unknown` for that app, with no hint why — from hono 4.11.0 up and on 5 (measured on 4.11.0,
  4.12.0, 4.13.0, 4.13.24 and 5.0.1); at the peer floor, 4.10.0, the client is typed instead. Declare
  a return type (`(): Response =>`) or throw conditionally, and the client is typed on every
  version; mounted under a parent, the parent's client is typed and, where the limit holds, just
  omits the route.
- `HTTPException` header loss in `onError`, marked U in the report, is a test case here
  (`test/hono.test.ts`: custom status AND headers pass through).

## Further

`GLOSSARY.md` · RFC-0001 §5–§6 (`docs/spec/rfc-0001-core.md`) ·
`docs/decisions/2026-11-19-peer-floors.md` · `docs/recipes/orpc.md` ·
`packages/core/src/wire.ts` (the body/sanitize rules this package reuses)
