# @friday-friday/http

`fetch` as data: `fetchResult` runs a request and answers `AsyncResult<T, FetchError>` — transport failures, timeouts, non-2xx RFC 9457 problem bodies and schema mismatches each arrive as their own tagged error, and `reconstruct` rebuilds the error the server sent, losslessly, because the client parses with the same core `/wire` module every producer builds the body with.

<!-- llms - `@friday-friday/http` — HTTP client: `fetchResult(url, { schema, signal, timeoutMs, retries })` -> `HttpError{status, problem?} | NetworkError | Timeout | ValidationFailure`; `HttpError` is http's adapter tag, `NetworkError{reason?}` and `Timeout{ms?}` are core's fixed tags (import them from `@friday-friday/core`; http does not re-export them, ADR-0005); RFC 9457 parsing; `reconstruct()` rebuilds the tagged error the server sent (an infrastructure tag arrives as tag + status only, no `reason`/`ms`). -->

## Try it

```ts
import { fetchResult, reconstruct } from "@friday-friday/http"
import { z } from "zod"

const User = z.object({ id: z.string(), name: z.string() })

// the schema drives `T`: the call infers the schema's output (no type argument needed), and an
// explicit type argument disagreeing with the schema is a compile error (TS2322)
const r = await fetchResult("https://api.example.com/users/1", {
  schema: User,
  timeoutMs: 5_000,
  retries: 1
})
// r: Result<{ id: string; name: string }, HttpError | NetworkError | Timeout | ValidationFailure>
// 200 {"id":"1","name":"ada"}  -> Ok({ id: "1", name: "ada" })    (decoded through the schema)
// connection refused           -> Err(NetworkError({ reason }))   (a transport arm: `retries` re-attempts
//                                                                    NetworkError and Timeout)
// the 5 s timer fired first    -> Err(Timeout({ ms: 5000 }))
// 404 problem+json             -> Err(HttpError({ status: 404, problem }))

const miss = await fetchResult("https://api.example.com/users/missing")
if (!miss.ok && miss.error._tag === "HttpError") {
  reconstruct(miss.error.problem)
  // -> { _tag: "NotFound", id: "missing", message: "no such user" } — the server's tagged error,
  //    rebuilt through core `/wire` (`fromWire`); a body without `tag` falls back to the status
  //    inverse (404 -> NotFound); a body that cannot be attributed to a tag -> null
}
```

The rejected promise means a defect — in `fetchResult` that is a user abort, or a throw from your schema's vendor; every planned failure resolves as an `Err`. The failure arms are decided per attempt, so the union tells you what actually happened: `NetworkError` covers a refused connection and an invalid 2xx JSON body; `Timeout` fires only when the `timeoutMs` timer expires, never for an abort; `HttpError` is every non-2xx, with or without a parseable problem body. 204/205 carry no content and are `Ok(undefined)` with or without a schema; an empty 2xx body is `Ok(undefined)` without a schema, and with one the `undefined` is decoded like any other body. The outputs above are pinned by `test/http.test.ts`, which runs `fetchResult` against a local server serving core `toProblem` bodies.

## Install

```sh
pnpm add @friday-friday/http @friday-friday/schema @friday-friday/core zod
```

Schema and core are peers (ADR-0006: one copy per app); `fetch` itself is the global; `zod` here is whichever Standard Schema vendor you use.

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                    | range         | floor tested by CI |
| ----------------------- | ------------- | ------------------ |
| `@friday-friday/schema` | `workspace:^` | workspace          |
| `@friday-friday/core`   | `workspace:^` | workspace          |

No vendor peer: `fetchResult` calls the global `fetch` (Node >= 24 per `engines`; it should run wherever that global exists — browsers, workers — which nothing here tests: U). The CI peer-floor matrix has no row for this package because it has no vendor peer.

## Errors

| tag                 | props                | `/wire` status                                                                                              | owner                   |
| ------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------- |
| `HttpError`         | `status`, `problem?` | client-side adapter tag; unmapped tags become 500 `InternalDefect` if they ever cross `/wire` (RFC-0001 §6) | `@friday-friday/http`   |
| `NetworkError`      | `reason?`            | 502                                                                                                         | core                    |
| `Timeout`           | `ms?`                | 504                                                                                                         | core                    |
| `ValidationFailure` | `issues` (required)  | 422                                                                                                         | `@friday-friday/schema` |

Import `NetworkError`/`Timeout` from `@friday-friday/core` — http declares and re-exports neither, so `.is()` guards and types stay single-sourced (ADR-0005; #90, #64). Defects never appear in `E`: a user abort rejects `Panic(signal.reason)` wherever it lands (before the request, in flight, reading the body, during retry backoff) and is never retried.

## API

- `fetchResult<T>(url, opts?: FetchOptions<T>): AsyncResult<T, FetchError>` — one boundary map: transport failure → `Err(NetworkError{reason})`; the per-attempt `timeoutMs` timer → `Err(Timeout{ms})`; non-2xx → `Err(HttpError{status, problem?})` (the body kept as `problem` only when it reads as problem+json); 204/205 → `Ok(undefined)`; other 2xx → schema decode (`Err(ValidationFailure)` on mismatch), then `Ok(json)` — an empty body is `Ok(undefined)`, invalid 2xx JSON is `Err(NetworkError)`. `opts.schema`'s output drives `T`: the call infers it, and an explicit type argument disagreeing with the schema is TS2322; without a schema, `T` is the raw-JSON contract (`unknown` unless you write it). `retries` re-attempts transport arms only (backoff 50 ms · 2^attempt), never 4xx/5xx responses or aborts.
- `reconstruct(problem?: ProblemBody): WireError | null` — problem body → the server's tagged error via core `/wire` `fromWire`: `_tag` from `tag`, `message` from `detail`, safe props, and props that collided with reserved members (carried in `shadowed`); `null` when the body can't be attributed to a tag.
- Type `FetchError` — the union above, exactly the adapter tag plus core's and schema's types (type-tested).
- Type `HttpError` — the factory and the error type; `problem` holds the RFC 9457 body as received.
- Type `ProblemBody` — a problem+json body as received; `tag` is the suite's extension carrying the server error `_tag`.
- Type `FetchOptions<T = unknown>` — `schema?` (a Standard Schema whose output drives `T`), `signal?` (forwarded, combined with the timer via `AbortSignal.any`), `timeoutMs?`, `retries?`.

## When not to use this

- Anything beyond a bare GET with an `accept: application/json` header — method, request body, auth headers: `fetchResult` sends none of those. Keep your own `fetch` and hand the failure body to `reconstruct`.
- The server side of the same contract: `hono`'s `respond`/`problem` and `next`'s `toResponse` produce the problem bodies this client consumes; don't use http there.
- Cache- and signal-aware query lifecycle: wrap `fetchResult` in `@friday-friday/query`'s `resultQueryOptions`/`toQueryFn` instead of driving TanStack Query by hand.
- Tuning the retry policy or backoff: the schedule is fixed (50 ms · 2^attempt, transport arms only). Anything richer is your fetch, or `@friday-friday/query`'s `retryUnless` at the query layer.

## Traps absorbed

- Lossless problem+json round-trip by construction: the client rebuilds with the same core `/wire` module (`fromWire`) that `next` `toResponse` and `hono` `problem` build with — proven against core's golden bodies served by a real Node server (Design Report §5.9; #30, #33, #40).
- `detail` used to be deleted on parse, losing the server's message; `message` is now restored from `detail`, and props that collided with reserved members survive via `shadowed` (#40; RFC-0001 §6).
- Retries must not mask real failures: only transport-shaped errors (`NetworkError`/`Timeout`) are re-attempted, never 4xx/5xx responses (#20).
- A user abort must not surface as a `Timeout` or be retried: the aborting signal wins over the `timeoutMs` timer, backoff is cut short, and the promise rejects `Panic(reason)` (IDEA §4.3; #40).
- Which signal fired decides the tag: user abort → defect, `timeoutMs` timer → `Timeout{ms}` — even when it expires while the body is being read (decision 2026-11-16-async-signal-handling).
- Infrastructure tags cross the wire as tag + status only, so a `NetworkError` rebuilt from a server's problem body has no `reason` — the driver text stays server-side (ADR-0005; RFC-0001 §6; #90).
- `fetchResult` always fills `reason` on a transport failure and `ms` on a timeout, but the rebuilt server-side twins carry neither — the asymmetry is the contract, not a bug (module header; tested).
- 204 and 205 carry no content per RFC 9110 §15.3.5/§15.3.6, so there is nothing to decode — they answer `Ok(undefined)` before any schema runs (tested). A call
  that passes a schema is typed as the schema's output there (the runtime value is still
  `Ok(undefined)`), and `fetchResult<void>(url, { schema })` no longer compiles: with a schema,
  leave the type argument out.

## Further

[../../GLOSSARY.md](../../GLOSSARY.md) · [RFC-0001](../../docs/spec/rfc-0001-core.md) §5–§6 (wire envelope, problem mapping) · [ADR-0005](../../docs/adr/0005-core-owns-the-fixed-vocabulary.md) · [ADR-0006](../../docs/adr/0006-suite-packages-are-peer-dependencies.md) · [decision: core `/wire` subpath](../../docs/decisions/2026-11-17-core-wire-subpath.md) · [decision: async signal handling](../../docs/decisions/2026-11-16-async-signal-handling.md) · siblings: [`@friday-friday/hono`](../hono), [`@friday-friday/next`](../next) (the producers), [`@friday-friday/query`](../query) (the lifecycle) · end-to-end usage: [`../../examples/next-app`](../../examples/next-app)
