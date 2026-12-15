# 2026-12-15 — `sv`: a body hono does not read is validated as `{}`

**Status: decided (2026-12-15), implemented as option D for `json`.** Written while the behaviour
was unpinned: `src/` was unchanged then, the slice pinned the behaviour in
`packages/hono/test/sv-unread-body.test.ts`, measured on hono 4.10.0, 4.13.24, 4.13.27, 5.0.1 and
5.0.3, and records the ways to close it with their measured cost.

**Decision (2026-12-15).** Eric delegated the choice. Option D, for the `json` target: `sv` calls
`c.req.json()` itself, unconditionally, before validating — one rule on every hono version in the
peer range, and no `Content-Type` rule to mirror, which is what makes it the same on 4.10.0,
4.13.27 and 5.0.3. A body that cannot be read or parsed (none, not JSON, or a read that fails
mid-stream) reaches the schema as `undefined`, so the schema's own 422 answers when the schema
rejects `undefined`. `form` stays a
documented trap exactly as this note records it: hono's `parseBody()` has its own media-type rule
(a different one on 4.10.0), and a browser always sends a form body with a form `Content-Type`.
Measured on the landed change: 634 B gzipped against the hono package's 1 kB gate (599 B before),
the type budget unchanged at 165246, and in the package's suite exactly the `json` pins flipped
(5 failed / 46 passed / 8 skipped on 4.13.27; the four pre-4.13.27 two-media-types `json` pins,
skipped there, flipped with them on 4.10.0: 9 failed / 46 passed / 4 skipped) while every `form`
pin stood.

## What was found (2026-12-15)

For the body targets (`json`, `form`), hono's `validator` reads the request body only when the
request's `Content-Type` says to. Otherwise it skips the read and calls the validation function
with `{}`. `sv` is that function: it parses `{}`, not the request. Every request below carries a
valid body the schema accepts; "ran with `{}`" means the handler was called and `c.req.valid` was
`{}`. Measured for both targets.

| `Content-Type`                                    | schema       | hono 4.10.0, 4.13.24, 5.0.1                    | hono 4.13.27, 5.0.3                     |
| ------------------------------------------------- | ------------ | ----------------------------------------------- | --------------------------------------- |
| names the target's format (`application/json`)    | either       | body read and validated                         | same                                    |
| missing, or `text/plain`                          | accepts `{}` | 201, ran with `{}`: the client's body is lost    | same                                    |
| missing, or `text/plain`                          | rejects `{}` | 422 `ValidationFailure`, about a missing field   | same                                    |
| two media types (`application/json, text/plain`)  | accepts `{}` | 201, ran with `{}`                              | 400 `text/plain` `Invalid Content-Type` |
| two media types                                   | rejects `{}` | 422 `ValidationFailure`                         | 400 `text/plain` `Invalid Content-Type` |

Three things make it more than a documentation nit:

- **It is easy to hit.** A `fetch` whose body is a JSON string and that sets no header sends
  `Content-Type: text/plain;charset=UTF-8` (measured on `Request` in Node 24.18.0, and in Chrome
  159.0.0.0 on macOS for `POST`, `PUT` and `PATCH`). With a schema
  whose fields are all optional, the shape of a PATCH, such a request gets a 201 and nothing in
  its body is applied. A `POST` with no body at all gets the same 201. Nothing in this repo sends
  such a request: a search on 2026-12-15 found no `fetch` call with a body and no `hc` call in
  `examples/` or the docs (the example app submits a `<form action>`, a server action).
- **The 422 misleads.** For the same request and a schema with a required `name`, the client gets
  `expected string, received undefined` for a `name` it did send.
- **The raw body is still reachable.** A handler that calls `c.req.json()` itself gets the real
  body while `c.req.valid("json")` is `{}` (measured on 4.13.24 and 4.13.27). That is the shape of
  hono's own advisory below: fields the validator never saw, read by the handler.

The last two hono versions changed two rows. From 4.13.27 and 5.0.3 a `Content-Type` with more than
one media type is hono's own `HTTPException(400)`; `onErrorHandler` passes an `HTTPException`
through, so the client gets hono's `text/plain`, not a Problem, and `report` is not called.

A related answer, on every version: with the right `Content-Type` and a body that is empty or not
JSON, hono answers its own `400` `Malformed JSON in request body`, as text, before the schema runs
(measured for `json` on 4.10.0, 4.13.24, 4.13.27 and 5.0.3). For `form` (measured on 4.10.0,
4.13.27 and 5.0.3): a `multipart/form-data` request whose body is empty or not multipart, or
whose header names no boundary, is hono's own `400` `Malformed FormData request. Failed to parse
body as FormData.`; an empty `application/x-www-form-urlencoded` body is a valid empty form,
validated as `{}`; a bad percent-escape is kept as sent (`name=%zz` arrives as `{ name: "%zz" }`).
So an `sv` route has three answers that are not Problems, and its types know none of them:
`SvMiddleware` declares
`TypedResponse<Problem, 422, "json">`, and `hono.test-d.ts` pins a client's status as `201 | 422`.

### The peer floor is stricter still

Which spellings count as "names the target's format" is not the same on every version in the
range. hono changed the rule in 4.13.18, the version GHSA-92p4-j3wq-jmqx names as patched (read
from the published 4.13.18; measured here at 4.10.0, 4.13.24 and 5.0.3). With `sv("json", …)`, an
accepting schema and a valid body:

| `Content-Type`                                                                                        | 4.10.0        | 4.13.24 | 5.0.3    |
| ----------------------------------------------------------------------------------------------------- | ------------- | ------- | -------- |
| `application/json`, `application/json;charset=utf-8`, `application/json; charset=UTF-8`                | read          | read    | read     |
| `application/vnd.api+json`, `application/merge-patch+json; charset=utf-8`, `application/problem+json` | read          | read    | read     |
| `Application/JSON`, `APPLICATION/JSON`, `application/json ; charset=utf-8`                             | **not read**  | read    | read     |
| `text/json`, `application/x-json`                                                                     | not read      | not read | not read |

For `form`, measured the same day on three versions (4.10.0 again) with `sv("form", …)`, an
accepting schema and a valid body:

| `Content-Type`                                                   | 4.10.0        | 4.13.27 | 5.0.3 |
| ---------------------------------------------------------------- | ------------- | ------- | ----- |
| `multipart/form-data; boundary=…`, the boundary also quoted      | read          | read    | read  |
| `application/x-www-form-urlencoded`, with and without parameters | read          | read    | read  |
| `multipart/form-data; boundary=…; charset=UTF-8`                 | **not read**  | read    | read  |
| `Multipart/Form-Data`, `MULTIPART/FORM-DATA`                     | **not read**  | read    | read  |
| `Application/X-WWW-Form-Urlencoded`                              | **not read**  | read    | read  |
| two media types                                                  | not read      | 400     | 400   |

## Why it happens (read from hono's published source)

`sv` returns hono's `validator` with its own validation function (`packages/hono/src/index.ts`).
In `dist/validator/validator.js`:

- 4.13.24: `let value = {};`, then for `json` `if (!jsonRegex.test(mediaType)) break;`, and after
  the switch `const res = await validationFunc(value, c);`. A missing header gives `mediaType`
  `""`, which fails `jsonRegex`.
- 4.13.27 adds one line before the switch:
  `if ((target === "json" || target === "form") && contentType?.replace(/"(?:[^"\\]|\\.)*"/g, "").includes(",")) throw new HTTPException(400, { message: "Invalid Content-Type" });`
- 5.0.1: `if (!jsonRegex.test(getMediaType(contentType))) return {};`. 5.0.3 adds the same comma
  check as 4.13.27.
- 4.10.0 tests the whole header with a case-sensitive regex,
  `var jsonRegex = /^application\/([a-z-\.]+\+)?json(;\s*[a-zA-Z0-9\-]+\=([^;]+))*$/;`, and breaks
  out on `!contentType || !jsonRegex.test(contentType)`.

The comma check is the fix for GHSA-j3r2-rrfw-mq2r (medium, published 2026-12-14; ranges
`< 4.13.27` and `>= 5.0.0, < 5.0.3`). Its text: "`validator('json')` and `validator('form')` did not
read the request body when the `Content-Type` header held more than one media type … The validation
callback then received an empty object, while `c.req.json()` and `c.req.formData()` in the handler
still read the body." and "An unauthenticated client can send JSON or form fields that the validator
never sees … This affects applications … whose validation callback accepts an empty object." The
missing and the single wrong media type produce the same effect for the same applications and are
not covered.

hono treats those as intended. Its validation guide says: "When you validate `json` or `form`, the
request _must_ contain a matching `content-type` header (e.g. `Content-Type: application/json` for
`json`). Otherwise, the request body will not be parsed and you will receive an empty object (`{}`)
as value in the callback." Its own tests pin it: "Should not validate if Content-Type is not set"
and "Should not validate if Content-Type is wrong" both expect the route to answer 200 (the
repository's `src/validator/validator.test.ts` at tags v4.10.0, v4.13.24 and v5.0.1).

## What the spec says

- Design Report §5.2: "`sv(target, schema)` wraps `sValidator` with a hook that returns a 422
  Problem built from Standard Schema issues." Nothing about a body hono does not read.
- RFC-0001 §6: `ValidationFailure` is 422, and the default table has no tag for 415. ADR-0005: core
  owns the fixed vocabulary, so a new tag is a decision, not an adapter's call.
- `2026-12-12-sv-422-in-types.md` (proposed): the 422 belongs to the route's types. A new status
  for `sv` would belong there too.

## Options, with their measured cost

Each option except A (no change) and E (a range change) was built as a prototype in a throwaway
clone and measured there on 2026-12-15 (size-limit, the `@friday-friday/hono` entry, budget 1 kB;
the unchanged adapter is 599 B).

**A. Document it, change nothing.** The README says to send the header; the pinning test keeps the
behaviour visible. Cost: none in the bundle. The 201-with-`{}` row stays.

**B. `sv` refuses a body it cannot read, with a 422 `ValidationFailure`.** `sv` wraps hono's
middleware: for a body target whose `Content-Type` hono would not read, it answers a Problem with
one root issue, `Expected a JSON body (Content-Type: application/json)`, before the schema runs.
Measured: 873 B gzipped; the hono fixture of the type budget stays at 165246 instantiations; no
type change, since 422 is already in the route's types; the package's existing 29 tests pass. The
handler never runs on `{}`, the two-media-types rows give the same Problem on every version
instead of hono's text on the new ones, and the comma advisory's spelling is answered by a Problem
too.

The mirror has to decide which spellings hono reads, and that rule differs by version:

- *Mirror hono's current rule* (the media type before `;`, case-insensitive): three legal spellings
  still reach the handler as `{}` on 4.10.0, because that version does not read them (measured with
  this prototype on 4.10.0 and 4.13.27).
- *Mirror the floor's rule* (4.10.0's regexes, the strictest in the range): no spelling reaches the
  handler as `{}` on either version (measured on 4.10.0 and 4.13.27: the spelling tables above and
  a multipart body). It is 905 B, so 95 B of the budget remain. It refuses spellings newer hono
  reads, `Application/JSON` among them, on every version, and it is a second copy of the vendor's
  rule that the floor and the tip have to keep true.

**C. Refuse with 415 and a new tag.** What Fastify and tRPC answer. Measured with a stand-in tag:
833 B. It needs a tag in core (ADR-0005), a row in RFC-0001 §6, `415` added to `SvMiddleware`'s
failure response, a wider status union on every validated route, and the type test updated.

**D. `sv` reads a `json` body itself.** One rule for every hono version, and the cheapest way to
close the `json` rows. hono already caches a parsed body per request (`dist/request.js`,
`#cachedBody`), so `sv` can call `c.req.json()` itself and the stream is still read once: where
hono's validator read the body, the call is answered from that cache. The prototype is one line
before `parseAsync`: `if (target === "json") value = await c.req.json().catch(() => undefined)`.
Measured on 4.10.0, 4.13.27 and 5.0.3, with the same result on all three:

- A valid body with no `Content-Type`, with `text/plain`, or with a spelling the floor does not
  read (`Application/JSON`, `application/json ; charset=utf-8`) reaches the handler parsed, and a
  later `c.req.json()` in the handler returns it. The header is not consulted, so there is no
  rule to mirror and no residual on 4.10.0.
- An empty, malformed or non-object body (`''`, `{`, `hello`, `null`) gets the schema's own 422
  `ValidationFailure`, because the schema was given `undefined`; so does a `POST` with no body.
- hono's own answers still come first where it gives them: its 400 `Malformed JSON in request
  body` for an empty or unparsable body under the right `Content-Type`, and from 4.13.27 and 5.0.3
  its comma 400. On 4.10.0, which has no comma guard, the two-media-types request now gets the
  real body instead of `{}`.
- `form` still validates `{}` for every request hono does not read, and there is no one-line D
  for it. hono's own `c.req.parseBody()` has a media-type rule of its own, and it differs by
  version. 4.13.27 and 5.0.3 take the media type before `;`, lowercased, and parse only
  `multipart/form-data` or `application/x-www-form-urlencoded`; anything else returns `{}`
  (`dist/utils/body.js`, the same rule in both). 4.10.0 matches the whole header by prefix,
  case-sensitively (`contentType?.startsWith(…)`). A prototype in which `sv` calls it
  unconditionally, measured on the three versions, changed nothing on 4.13.27 and 5.0.3 and two
  requests on 4.10.0: the two-media-types header, and `multipart/form-data; boundary=…;
  charset=UTF-8`, a spelling the floor's validator does not read — so a D for `form` through
  `parseBody()` would make a row of the spelling table depend on the hono version. A missing or
  `text/plain` header still validates as `{}` on every version. Reading a form body hono did not
  read would mean parsing the raw text on a guess. It also matters less in practice: a browser
  sends a form body with a form `Content-Type` (measured on 2026-12-15 in Chrome 159.0.0.0 on
  macOS; the `U` list below), so the `form` rows need a hand-rolled request.

634 B (+35 B). The hono fixture of the type budget stays at 165246, and in the package's suite
exactly the five `json` pins flip (5 failed, 46 passed, 8 skipped). Two variants cost more and
buy less: hono's own answer instead of the schema's (`HTTPException(400, "Malformed JSON in
request body")`, text, `report` not called) is 674 B; mirroring hono's media-type rule before
reading is 705 B with the schema's answer and 744 B with hono's, and keeps option B's floor
caveat (measured on 4.10.0: `Application/JSON` and `application/json ; charset=utf-8` still ran
with `{}`).

**E. Raise the peer floor** to 4.13.18 or later, so hono's current rule holds everywhere in the
range and option B with the current rule has no residual. A range change (`2026-11-19-peer-floors.md`,
the README table, the CI matrix), and on its own it closes nothing.

## What option B changes for a client

A request with no `Content-Type`, or one naming another format, that today gets a 201 with an
empty validated value would get a 422. That includes a `POST` with no body at all to a route whose
schema accepts `{}`.

Option D is the other reading of a missing header: read the body as the target's format, as
Effect Platform does. For `json` a route then stops looking at `Content-Type`. A `text/plain`
body that happens to be JSON is accepted; a body that is not JSON is a 422 whose issue reports
what the schema was given (`expected object, received undefined`), not why; and an empty body is
that 422, or hono's `Malformed JSON in request body` 400 in the 674 B variant.

## Prior art (read from published source on 2026-12-15)

| library                                                           | a body whose `Content-Type` does not match the target                                                                                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tRPC 11.28.3                                      | `UNSUPPORTED_MEDIA_TYPE`, HTTP 415, before the procedure runs; a missing header is `"Missing content-type header"`                                                                   |
| Fastify 5.12.9                                    | 415 `FST_ERR_CTP_INVALID_MEDIA_TYPE`, before the handler                                                                                                                                               |
| Express `body-parser` 2.4.0                       | skips the parser, `req.body = undefined`, and the rest of the chain runs                                                                                                                              |
| h3 2.1.1                                          | reads the body as text whatever the header and parses it (400 `Invalid JSON body` when it is not JSON); a multipart body is 415                                                          |
| Effect Platform `HttpApi` 0.97.2                  | a missing header is read as `application/json`; the schema decodes the payload and a mismatch is a 400 `HttpApiDecodeError` (read, not run)                                              |
| `@hono/zod-validator` 0.9.1, `@hono/standard-validator` 0.4.1 | wrappers over the same `validator`: the same `{}`                                                                                                                                             |

tRPC and Fastify answer 415 before any user code. h3 and Effect read the body as something, so a
mismatch fails through parsing or validation. Express and hono's validator family are the ones
that let the handler run without the request's data.

## Decided (was: For Eric to decide)

Answered by the decision of 2026-12-15 (above):

1. Close the gap in `sv` — yes, not document it (A).
2. Option D (634 B, `json` only, `Content-Type` ignored). B (873–905 B) and C (833 B) not taken.
3. Moot: B was not taken, so no media-type rule had to be mirrored and the floor stayed at 4.10.0
   (E not taken).
4. A missing `Content-Type` is read as the target's format, for `json` — that is D.

Still open, not part of this decision:

5. Should hono be told that the advisory's remaining spellings produce the same effect? Filing an
   issue is outward-facing and is not done.
6. Should hono's three text answers from an `sv` route (the comma case, the unparsable JSON body,
   the unparsable form body) become Problems too? None is in this note's prototypes.

The README states the new `json` behaviour and keeps the `form` trap with its reason, and
`sv-unread-body.test.ts` pins the new behaviour per hono version, with every `form` pin unchanged.

## Not verified (U)

- Reading a form body hono did not read — parsing the raw text as
  `application/x-www-form-urlencoded` when no header is sent, say — is not prototyped, and the
  decision keeps it that way: `form` stays documented, so this is the reason the trap stands, not
  an open question. hono's `parseBody()` does not do it (option D).
- Other browsers than Chrome 159.0.0.0 on macOS, where `fetch` was measured on 2026-12-15: a
  string body is sent as `text/plain;charset=UTF-8` for `POST`, `PUT` and `PATCH`; a `FormData`
  as `multipart/form-data; boundary=…`; `URLSearchParams` as
  `application/x-www-form-urlencoded;charset=UTF-8`; an untyped `Blob`, and a `POST` with no body,
  with no `Content-Type` at all. Firefox and Safari were not measured.
- Whether hono would change the missing and wrong media type cases: no upstream request was found,
  and none was filed.
- The test's version switch assumes that a prerelease of 4.13.27 or 5.0.3, and a later minor,
  carry the guard. A version that did not would fail the branch that then runs, not pass silently.
