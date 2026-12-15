# @friday-friday/trpc

tRPC v11 dual channel: your procedures return Results, an `Err` rides the error channel as typed
data — `resultMiddleware` throws the `TRPCError` your tag map names (cause preserved),
`errorFormatter()` writes the sanitized tagged error into `data.friday_friday`, and `fromTRPC`
rebuilds it on the client — so retry, `throwOnError` and Error Boundaries keep working. A plain
procedure without the middleware is the data channel: the Result itself is its output;
`resultResolver` serves `.output()` procedures the same error channel.

<!-- llms - `@friday-friday/trpc` — tRPC v11 dual channel: `resultMiddleware` (Err -> TRPCError with mapped code, cause preserved), `resultResolver(map, handler)` (same mapping inside the resolver, for procedures with `.output(schema)`: the schema validates the Ok value and the client infers T; `.use(resultMiddleware).output()` fails every call as InternalDefect), `errorFormatter({ report, safeProps }?)` (`data.friday_friday` = core `/wire` sanitized tagged error; `ValidationFailure` issues projected to `{ message, path }`, defects masked as the fixed-text `InternalDefect` on `data.friday_friday` — outside dev, in tRPC's own `error.message` too; for an infrastructure tag — `NetworkError`, `DbUnavailable`, `Timeout` — `error.message` is core `toProblem`'s stand-in unless `safeProps` names `message`, so pair it with `resultMiddleware`: tRPC's default shape forwards the raw message), data channel = a plain procedure without `resultMiddleware`, `fromTRPC<T, E>` client reconstruction. -->

## Try it

```ts
import { DbUnavailable, err, NotFound, ok } from "@friday-friday/core"
import { errorFormatter, fromTRPC, resultMiddleware, resultResolver } from "@friday-friday/trpc"
import { initTRPC } from "@trpc/server"
import { z } from "zod"

const t = initTRPC.create({ isDev: false, errorFormatter: errorFormatter() })
const domain = t.procedure.use(resultMiddleware({ NotFound: "NOT_FOUND", DbUnavailable: "SERVICE_UNAVAILABLE" }))
const users: Record<string, { id: string; name: string }> = { u1: { id: "u1", name: "Ada" } }
const router = t.router({
  getUser: domain.input(z.object({ id: z.string() })).query(({ input }) =>
    users[input.id] === undefined
      ? err(NotFound({ resource: "user", id: input.id, message: "no such user" }))
      : ok(users[input.id])
  ),
  db: domain.query(() => err(DbUnavailable({ message: "connect ECONNREFUSED 10.0.0.5:5432" })))
})

const call = t.createCallerFactory(router)({})
await call.getUser({ id: "u1" }) // Ok -> { id: "u1", name: "Ada" }

const callerBoom: unknown = await call.getUser({ id: "u2" }).catch((e: unknown) => e)
// Err -> TRPCError{ code: "NOT_FOUND", message: "no such user" (tRPC copies cause.message) };
// the tagged error rides on callerBoom.cause (`callerBoom.cause._tag` === "NotFound")
```

## The wire

```ts
import { createTRPCClient, httpBatchLink } from "@trpc/client"
import { fetchRequestHandler } from "@trpc/server/adapters/fetch"

const client = createTRPCClient<typeof router>({
  links: [httpBatchLink({
    url: "http://localhost/trpc",
    fetch: (input, init) =>
      fetchRequestHandler({
        endpoint: "/trpc",
        router,
        createContext: () => ({}),
        req: new Request(input as string, init as RequestInit)
      })
  })]
})

const clientBoom: unknown = await client.getUser.query({ id: "u2" }).catch((e: unknown) => e)
// a domain tag crosses whole — the real response body reads:
// [{"error":{"message":"no such user","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404,
//   "path":"getUser","friday_friday":{"_tag":"NotFound","resource":"user","id":"u2","message":"no such user"}}}}]

const r = await fromTRPC<{ id: string; name: string }, ReturnType<typeof NotFound>>(
  client.getUser.query({ id: "u2" })
)
// r: Result<{ id: string; name: string }, NotFound | TRPCTransportError> — E is declared, not inferred
r // { ok: false, error: { _tag: "NotFound", resource: "user", id: "u2", message: "no such user" } }

const down: unknown = await client.db.query().catch((e: unknown) => e)
// DbUnavailable is an infrastructure tag: tag + status only, and error.message is the stand-in
// "Db Unavailable" ("Network Error", "Timeout" likewise) — never the ECONNREFUSED text:
// [{"error":{"message":"Db Unavailable","code":-32603,"data":{"code":"SERVICE_UNAVAILABLE",
//   "httpStatus":503,"path":"db","friday_friday":{"_tag":"DbUnavailable"}}}}]
```

## Output schemas and the data channel

```ts
const Output = z.object({ id: z.string(), name: z.string() })
const rename = t.procedure.input(z.object({ id: z.string() })).output(Output).mutation(
  resultResolver({ NotFound: "NOT_FOUND" }, ({ input }) =>
    input.id === "missing" ?
      err(NotFound({ id: input.id, message: "no such user" }))
      : ok({ id: input.id, name: "ada" }))
)
// with .output(), use resultResolver instead of resultMiddleware: Ok resolves to its value
// ({ id: "1", name: "ada" }) — the client infers { id: string; name: string }; an Err takes the same
// channel (code NOT_FOUND, friday_friday { _tag: "NotFound", id: "missing", message: "no such user" });
// an Ok failing the schema is a defect (InternalDefect); `.use(resultMiddleware).output(...)` fails EVERY call.

const formFlow = t.procedure.input(z.object({ name: z.string() })).mutation(({ input }) =>
  input.name.length < 2 ? err(NotFound({ id: input.name })) : ok({ renamed: input.name })
)
// the data channel: no resultMiddleware, so the Result itself is the output (useActionState-like
// flows where a rejection is a legitimate resolution): formFlow({ name: "x" }) ->
// { ok: false, error: { _tag: "NotFound", id: "x" } }; formFlow({ name: "widget" }) -> { ok: true, value: { renamed: "widget" } }
```

## Install

```
pnpm add @friday-friday/trpc @trpc/server @friday-friday/core @friday-friday/schema
```

Core is a peer of every adapter, and schema is a peer of this one too (ADR-0006). Not on npm yet — 0.x, unpublished.
Calling over HTTP? Add `@trpc/client`.

## Compatibility

| peer                                            | range         | floor tested by CI                                |
| ----------------------------------------------- | ------------- | ------------------------------------------------- |
| `@trpc/server`                                  | `^11`         | 11.0.0 (peer-floor matrix; devDep pin `^11.28.3`) |
| `@friday-friday/core` / `@friday-friday/schema` | `workspace:^` | workspace                                         |

The CI `peer-floor` row pins `@trpc/client@11.0.0` too: the tests drive a real `httpBatchLink` over the fetch adapter.

## Errors

| tag                                                       | props                                                    | `/wire` default status                                                                   | owner                   |
| --------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------- |
| whatever `E` your map names                               | per RFC-0001 §2                                          | your map's tRPC code sets the `httpStatus`; an unmapped tag is masked                    | your app                |
| `NotFound` / `Conflict` / `Forbidden` / `Unauthenticated` | `resource? id?` / `field? constraint?` / `required?` / — | 404 / 409 / 403 / 401 (core `/wire` defaults)                                            | core                    |
| `NetworkError` / `DbUnavailable` / `Timeout`              | `reason?` / — / `ms?`                                    | 502 / 503 / 504 (core `/wire` defaults; tag + status only unless `safeProps` names them) | core                    |
| `ValidationFailure`                                       | `issues`                                                 | 422 (input validation reaches the client as `BAD_REQUEST`)                               | `@friday-friday/schema` |
| `InternalDefect`                                          | —                                                        | 500 — an unmapped tag or a defect; fixed message, never the cause                        | core `/wire`            |
| `TRPCTransportError`                                      | `code?`, `message`                                       | — (client-side transport tag, never on the wire as a problem body)                       | `@friday-friday/trpc`   |

What the client receives with `resultMiddleware` + `errorFormatter()`:

| what the procedure produces                          | client `error.message`                                                                                           | client `data.friday_friday`                                                                              |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `Err` of a domain or app tag in the map              | the tag's own message                                                                                            | core `sanitize(e)`: `{ _tag, ...JSON-safe props }`                                                       |
| `Err` of an infrastructure tag in the map            | the stand-in core `toProblem` uses for the same error ("Db Unavailable") unless `safeProps` names `message`      | `{ _tag }` — props cross only when the allowlist names them                                              |
| `Err` of a tag the map does not name                 | fixed "Internal server error" (production; tRPC's own in dev)                                                    | `{ _tag: "InternalDefect", message: "Internal server error" }` — a defect; the original goes to `report` |
| a raw throw or `Panic`                               | fixed text in production; tRPC's own in dev                                                                      | the same `InternalDefect` envelope                                                                       |
| failed input validation (any Standard Schema vendor) | the validation cause's own text, passed through raw (a JSON issue list for zod); `data.code` stays `BAD_REQUEST` | `{ _tag: "ValidationFailure", issues: [{ message, path }] }`                                             |
| a deliberate `TRPCError` you threw                   | its own message                                                                                                  | `null`                                                                                                   |

The infrastructure tags are the three whose `/wire` default status is above 500 — `NetworkError`,
`DbUnavailable`, `Timeout` (ADR-0005; RFC-0001 §6). Two rules to keep: `resultMiddleware` WITHOUT
`errorFormatter()` falls back to tRPC's default error shape, which forwards `cause.message` raw —
pair them; and in development tRPC's own `data.stack` still embeds the message line (dev is a
trusted channel; documented limit). The `shape.message` rule is the 2026-12-12 change recorded in
docs/decisions/2026-12-12-trpc-shape-message.md, awaiting the maintainer's review.

## API

- `resultMiddleware(map)` — the error channel's middleware (Design Report §5.3): a handler output
  that is a core `Result` (checked with `isResult`) has `Ok` unwrapped to its value and `Err(e)`
  thrown as `TRPCError({ code: map[e._tag] ?? "INTERNAL_SERVER_ERROR", cause: e })`. Only the map's
  OWN keys count (a tag named `constructor` stays unmapped); non-Result outputs pass through.
- `resultResolver(map, handler)` — the same mapping inside the resolver, for `.output()` procedures
  (#108, #44 decision 4); `ctx`/`input` infer from the procedure. Combining it with
  `resultMiddleware` is harmless but redundant.
- `errorFormatter({ report?, safeProps? })` — the formatter that writes `data.friday_friday`
  (RFC-0001 §7's `friday_friday` namespace; the report's `data.fl` was a placeholder). `report`
  gets every defect's original throw before it is masked (a throwing reporter is swallowed);
  `safeProps` is the RFC-0001 §6 allowlist (#122).
- `fromTRPC<T, E>(promise)` — a client call promise (through tRPC's links) resolved as
  `AsyncResult<T, E | TRPCTransportError>`: a rejection carrying `data.friday_friday` is rebuilt by
  core's `fromWire`; everything else — the `InternalDefect` envelope never in `E`, a dropped
  socket — becomes `Err(TRPCTransportError)` with tRPC's code and message. `E` is DECLARED, not
  inferred (tRPC types the formatter shape globally — Design Report §5.3's documented limit); a
  raw `createCallerFactory` call never runs the formatter.
- `sanitize(e)` — core `/wire`'s projection re-exported: `_tag`, a string `message` and JSON-safe
  props survive; `cause`, bigint and functions are dropped; never throws.
- `TRPCTransportError` — the adapter tag for anything the bridge could not rebuild; `{ code?, message }`.

## When not to use this

- REST and plain HTTP: `@friday-friday/hono`'s `respond` and `@friday-friday/next`'s `toResponse`
  answer RFC 9457 problem+json bodies; tRPC's channel is its JSON-RPC error envelope.
- Per-procedure client-side error inference is declared here, not inferred; if that is the product,
  oRPC v2's `.errors()` is the fit (docs/recipes/orpc.md).

## Traps absorbed

- `TRPCError`'s constructor copies `cause.message` into its own message, and a non-`Error` cause is
  wrapped in `UnknownCauseError` (whose `message` is non-enumerable); tRPC's default error shape
  forwards `error.message` raw, so before the 2026-12-12 closure a mapped infrastructure tag's DSN
  crossed `error.message` — the formatter reads the message back explicitly and rewrites
  `shape.message` for infrastructure tags (verified against `@trpc/server` 11.28.3; §5.3, RFC-0001 §6).
- Input formatting is STRUCTURAL — Standard Schema issues, never `instanceof ZodError` — so Valibot
  and ArkType format alike (Design Report §5.3; not exercised here — the tests cover Valibot and zod).
- tRPC infers the formatter shape globally, so the client-side error type is declared
  (`fromTRPC<T, E>`), not inferred (Design Report §5.3).
- Types come only from the stable `@trpc/server` root — never `unstable-core-do-not-import` — so a
  tRPC minor release cannot break consumers' builds (#57; `test/smoke.mjs` pins it).

## Further

GLOSSARY.md (`lane`, `wire envelope`, `defect`) · RFC-0001 §5–§6 (`docs/spec/rfc-0001-core.md`) ·
docs/decisions/2026-12-12-trpc-shape-message.md · docs/decisions/2026-11-19-peer-floors.md ·
docs/recipes/orpc.md · siblings: `@friday-friday/query` (`retryUnless` for the TanStack Query
options tRPC's links feed), `@friday-friday/core/wire` (the sanitize/parse-back rules both
channels share)
