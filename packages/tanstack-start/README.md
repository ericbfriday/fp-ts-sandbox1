# @friday-friday/tanstack-start

TanStack Start flattens server-function validation failures into a string, and Router turns
loader errors into control flow: this adapter validates INSIDE the handler so failures arrive
as `Err(ValidationFailure)` data with structured issues (the TanStack/router#6428 workaround),
and maps loader `Err` tags onto Router's own `notFound()`/`redirect()` sentinels — unwrapped,
because they are control flow, not errors.

<!-- llms - `@friday-friday/tanstack-start` — Start/Router: `resultHandler` (validates INSIDE the handler — the #6428 workaround; ValidationFailure as structured data), rethrows Router redirect()/notFound() sentinels unwrapped, other throws become `Panic` via core `toPanic`; `loaderResult` (always a promise; rejects with Router's notFound()/redirect() sentinels unwrapped), `toFormErrors` re-exported from schema. -->

## Try it

```ts
import { type AsyncResult, Conflict, err, NotFound, ok, Unauthenticated } from "@friday-friday/core"
import { loaderResult, resultHandler } from "@friday-friday/tanstack-start"
import { z } from "zod"

const PostSchema = z.object({ title: z.string().min(2), body: z.string() })
const createPost = (title: string): AsyncResult<{ id: string; title: string }, Conflict> =>
  Promise.resolve(ok({ id: "p1", title }))

// The Start wiring (see Traps): createServerFn({ method: "POST" })
//   .validator((d: unknown) => d)                    // pass-through; validation happens below
//   .handler(({ data }) => handle({ data }))         // INSIDE the handler (#6428)
const handle = resultHandler(PostSchema, (input) => createPost(input.title))

const made = await handle({ data: { title: "Hello", body: "World" } })
if (made.ok) made.value // Ok -> { id: "p1", title: "Hello" }

const rejected = await handle({ data: { title: "x", body: "" } })
if (!rejected.ok && rejected.error._tag === "ValidationFailure") {
  rejected.error.issues // a structured issues array as DATA — not the JSON string a Start
  // validator serializes into error.message (TanStack/router#6428)
}

const gone: unknown = await loaderResult(err(NotFound({ id: "p9" }))).catch((e: unknown) => e)
// loaderResult rejects with Router's own notFound() sentinel (isNotFound(gone) === true)
await loaderResult(err(Unauthenticated({}))).catch((e: unknown) => e) // redirect({ to: "/login" }) sentinel
```

## Install

```sh
pnpm add @friday-friday/tanstack-start @tanstack/router-core @friday-friday/core @friday-friday/schema
```

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                                            | range         | floor tested by CI                                 |
| ----------------------------------------------- | ------------- | -------------------------------------------------- |
| `@tanstack/router-core`                         | `^1.169`      | 1.169.0 (peer-floor matrix; devDep exact 1.171.39) |
| `@friday-friday/core` / `@friday-friday/schema` | `workspace:^` | workspace                                          |

## Errors

| tag                            | props               | `/wire` status                                                                                                            | owner                   |
| ------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `ValidationFailure`            | `issues` (required) | returned as data by `resultHandler`; the RFC-0001 §6 default 422 applies only if you forward the Result to a `/wire` edge | `@friday-friday/schema` |
| `NotFound`                     | `resource?`, `id?`  | `loaderResult` rejects with Router `notFound()`; `resultHandler` returns it as data                                       | core                    |
| `Unauthenticated`              | none                | `loaderResult` rejects with Router `redirect({ to: "/login" })` (retarget via `notFoundTag`/`redirectTag`/`redirectTo`)   | core                    |
| (your handler's `E`)           | per RFC-0001 §2     | `resultHandler` returns it as data; `loaderResult` rejects it as `Panic` carrying the tagged error on `cause`             | your app                |
| `Panic` (thrown, never in `E`) | `cause`             | what `errorComponent` sees for unmapped tags; decode `cause` — it is plain data                                           | core                    |

## API

- `resultHandler(schema, handler)` — the #6428 workaround: validates INSIDE the handler with
  `@friday-friday/schema`; a validation failure is `Err(ValidationFailure)` data with
  structured issues, a domain `Err` is data too, Router sentinels thrown by the handler pass
  through as the same value, and any other throw rejects as `Panic` via core's `toPanic`.
  Takes `{ data }` — the shape a Start `.handler` receives.
- `loaderResult(r, opts?)` — the loader bridge: `Ok` resolves the loader data; `NotFound` ->
  rejects Router's `notFound()`, `Unauthenticated` -> rejects `redirect({ to: "/login" })`
  (both tags and the target configurable); every other `Err` rejects as `Panic` whose `cause`
  is the lossless tagged error, with a readable message (`Forbidden: admins only`). Always a
  promise — it never throws synchronously. It takes a settled `Result`, so in a route:
  `loader: async ({ params }) => loaderResult(await getPost(params.id))` — return its promise
  straight from the loader and do not wrap it in `try`/`catch`; the sentinels must reach Router.
- `toFormErrors(failure)` — re-exported from `@friday-friday/schema`: a `zod.flatten()`-style
  `Record<string, string[]>` with a root `"_errors"` bucket, for `form.setErrorMap`.
- `ValidationFailure` (type) — re-exported so server functions and forms share one vocabulary.

## When not to use this

- Fetching and caching in loaders: `@friday-friday/query` — the Design Report wires loaders as
  `ensureQueryData(resultQueryOptions(...))`; this package only unwraps the Result around them.
- Forms: hand Standard Schemas straight to TanStack Form's `validators` and check `_tag`
  structurally (never `instanceof ServerValidateError`); this package's form contribution is
  `toFormErrors` for the server `Err` side (Design Report §5.5).
- HTTP problem bodies and client-side reconstruction: `@friday-friday/hono` plus
  `@friday-friday/http`.

## Traps absorbed

- **TanStack/router#6428 (re-checked 2026-12-12 via the GitHub API: still OPEN).** Start
  validator failures lose issue structure during serialization — the issues array becomes a
  JSON string inside `error.message`. `resultHandler` validates INSIDE the handler, so a
  failure is `Err(ValidationFailure)` data with structured issues; domain errors are data too;
  only defects throw (Design Report §5.5).
- Direct server-fn calls skip validators (TanStack/router#7507, also still open 2026-12-12);
  validating inside the handler means unit tests exercise validation too (Design Report §5.5).
- Router `redirect()`/`notFound()` sentinels are control flow: `resultHandler` rethrows them —
  detected with router-core's own `isRedirect`/`isNotFound`, before defect conversion — and
  `loaderResult` throws them unwrapped, so Router handles them instead of your try/catch
  (RFC-0001 §3; IDEA §4.3; the same rule as next's `action()`).
- The vendor surface stays in user code: pass-through `.validator((d: unknown) => d)`;
  `.inputValidator()` is gone in current Start, pin `>=1.169` (Design Report §5.5).
- Form v2 alpha's validator-array change is tracked before this adapter's 1.0; and on the
  store side `useStore` is deprecated as of Store 0.11 — use `useSelector` (Design Report §5.5).

## Further

GLOSSARY.md (`sentinel`, `defect`) · docs/spec/rfc-0001-core.md §3 (triage: sentinels first) ·
docs/adr/0005-core-owns-the-fixed-vocabulary.md · docs/decisions/2026-11-19-peer-floors.md ·
docs/plan/IMPLEMENTATION_PLAN.md (Phase 4, the #6428 register) ·
siblings: `packages/query` (loader data via `ensureQueryData`), `packages/schema`
(`parseAsync`, `toFieldErrors`), `examples/next-app` (the same sentinel rule on next)
