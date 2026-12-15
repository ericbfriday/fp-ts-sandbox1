# @friday-friday/otel

OpenTelemetry spans around Result-returning functions: an `Err` marks the span `ERROR` and names
its tag on an attribute without recording anything, so expected failures and bugs stay separable
in your dashboards.

<!-- llms - `@friday-friday/otel` — OpenTelemetry spans: `traced`/`tracedSync` mark Err as ERROR + `friday_friday.error.tag` attribute WITHOUT recording exceptions (expected errors vs bugs separate in dashboards); defects recorded as exceptions. -->

## Try it

```ts
import { err, isPanic, NotFound, ok, Panic, type Result } from "@friday-friday/core"
import { traced } from "@friday-friday/otel"

type User = { readonly id: string; readonly name: string }
const users = new Map<string, User>([["u1", { id: "u1", name: "Ada" }]])

const findUser = (id: string): Promise<Result<User, NotFound>> => {
  const user = users.get(id)
  return Promise.resolve(user === undefined ? err(NotFound({ resource: "user", id })) : ok(user))
}

// Ok -> the span ends UNSET and the Result passes through untouched.
const found = await traced("users.find", () => findUser("u1"))
// ok({ id: "u1", name: "Ada" }) — found: Result<User, NotFound>

// Err -> span status ERROR + attribute friday_friday.error.tag = "NotFound", and NOTHING
// recorded via recordException: an expected failure must not read as a bug in dashboards.
const missing = await traced("users.find", () => findUser("ghost"))
// err(NotFound { resource: "user", id: "ghost" })

// A thrown defect (here core's Panic) IS a bug: recorded via recordException, status ERROR,
// rethrown as-is so your triage still sees it. The span ends on every path. Catch the rejection
// like any other — here only so the example can go on.
const bug = await traced("users.find", () => Promise.reject(new Panic(new Error("boom")))).catch(
  (rejected: unknown) => rejected
)
if (isPanic(bug)) {
  // bug is that same Panic (recognise it with isPanic, never instanceof — ADR-0006); the span
  // carries an exception event with message "boom"
}
```

## Install

```sh
pnpm add @friday-friday/otel @opentelemetry/api @friday-friday/core
```

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                  | range         | floor tested by CI        |
| --------------------- | ------------- | ------------------------- |
| `@opentelemetry/api`  | `^1.1`        | 1.1.0 (peer-floor matrix) |
| `@friday-friday/core` | `workspace:^` | workspace (ADR-0006)      |

With no SDK registered, `@opentelemetry/api` hands out no-op spans — the helper runs (edge
included) and adds zero observability until a provider exists. To see real spans, register an
OpenTelemetry SDK before the first call (for example `@opentelemetry/sdk-node`'s `NodeSDK`), or
pass your own `tracer` in `opts`; this package does neither for you. CI's floor job typechecks
and runs the package against api 1.1.0.

## Errors

| tag                                                | props           | `/wire` status                                   | owner |
| -------------------------------------------------- | --------------- | ------------------------------------------------ | ----- |
| any tagged error (`E extends TaggedError<string>`) | per RFC-0001 §2 | n/a — never serialized; `_tag` lands on the span | —     |
| thrown `Panic` (a defect)                          | `cause`         | n/a — rethrown, never appears in `E`             | core  |

The package produces no tags of its own and forwards your error union untouched; the only
observable it adds is `friday_friday.error.tag = e._tag` on the span.

## API

- `traced<T, E extends TaggedError<string>>(name, fn: (span: Span) => Promise<Result<T, E>>, opts?):
  AsyncResult<T, E>` —
  runs `fn` in an active span: `Ok` → UNSET, `Err(e)` → ERROR + the tag attribute (no recorded
  exception), a throw → exception event + ERROR + rethrow; returns your Result unchanged.
- `tracedSync<T, E extends TaggedError<string>>(name, fn: (span: Span) => Result<T, E>, opts?):
  Result<T, E>` — the same semantics for synchronous spans.
- `ERROR_TAG_ATTR: "friday_friday.error.tag"` — the attribute key (the `friday_friday` namespace
  of RFC-0001 §7, not the report's `fl.` placeholder; renamed in #59).
- `TracedOptions { attributes?: Attributes; tracer?: Tracer }` — start attributes
  (e.g. `{ "http.route": "/users/:id" }`) and tracer injection (the tests drive spans through a
  fake `tracer`); the default is the global tracer named `@friday-friday`.
- Type re-exports: `Span`, `Tracer`, `Attributes`.

## When not to use this

- It wraps spans; it is not a metrics, logging, or auto-instrumentation SDK, and code that does
  not return a `Result` is not traced.
- If you want every failure in your exception feed, this package deliberately refuses that — an
  `Err` carries the tag attribute instead, and only defects are recorded. That split is the
  product, not a limitation.
- With no provider registered nothing is exported anywhere (no-op spans); it never configures a
  pipeline for you.

## Traps absorbed

- Expected failures recorded as exceptions flood bug dashboards — `Err` sets `ERROR` plus the
  tag attribute and never records; defects are the only recorded exceptions (Design Report §3.6).
- Observability crashing an edge runtime that has no SDK — without a provider the global tracer
  is a no-op, so the helper is safe everywhere (Design Report §3.6; the dist smoke runs it bare).
- Report placeholder names leaking into telemetry — the attribute is `friday_friday.error.tag`
  per RFC-0001 §7 (renamed from `fl.error.tag` in issue #59).
- A span wrapper swallowing or masking a defect — throws are recorded and rethrown as-is, and
  the span always ends (tests assert the rethrow identity and `ended` on the defect path).

## Further

GLOSSARY: [defect](../../GLOSSARY.md), [Panic](../../GLOSSARY.md), [tagged error](../../GLOSSARY.md) ·
Spec: [RFC-0001 §3](../../docs/spec/rfc-0001-core.md) (defects), [§7](../../docs/spec/rfc-0001-core.md)
(naming) · [ADR-0006](../../docs/adr/0006-suite-packages-are-peer-dependencies.md) (peers, the Panic
brand) · Sibling: [`@friday-friday/core`](../core)
