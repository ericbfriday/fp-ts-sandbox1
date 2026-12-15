# @friday-friday/next

Next.js adapter: sentinel-safe triage (`unstable_rethrow` first), `useActionState` actions that
return errors as data, loaders that raise `notFound()`/`forbidden()`/`redirect()` from tags, and
RFC 9457 route-handler responses. Client-thrown errors live at `@friday-friday/next/client`.

<!-- llms - `@friday-friday/next` — Next.js adapter: sentinel-safe triage (`unstable_rethrow` first), `orNotFound`/`orRedirect`/`orForbidden` loaders (tags read from core's `NotFound`/`Unauthenticated`/`Forbidden` factories, ADR-0005), `toResponse(r, statuses?, { onDefect, safeProps }?)` (problem+json built by core `/wire` `toProblem`; an unmapped tag is a 500 `InternalDefect`), `action()` (useActionState; validates with `parseAsync` inside the triage, so async schemas return `Err(ValidationFailure)`; repeated FormData keys become arrays, single keys stay scalars; defects return core `/wire`'s fixed-text `InternalDefect`, the original only to `onDefect`; redirect/`notFound` sentinels survive the triage, also through `mapAsync`). `/client` (imports `client-only`, so it throws under `react-server`): `orThrow(r)` + `resultBoundary(Fallback)` for errors a CLIENT component throws; a server-thrown error reaches the browser as `{ digest }` only (dev: digest, name, message, stack, env and owner), never its tagged data, so server domain errors cross as returned Results. Core `toThrowable` puts no `cause` on the Error (React dev would serialize it). -->

## Try it

```ts
// app/profile/actions.ts
"use server"
import { type AsyncResult, Conflict, err, ok } from "@friday-friday/core"
import { action } from "@friday-friday/next"
import { z } from "zod"

const Profile = z.object({ displayName: z.string().min(2), bio: z.string().max(280) })

export const updateProfile = action(Profile, async (input): AsyncResult<string, Conflict> => {
  if (input.displayName === "ada") return err(Conflict({ field: "displayName" }))
  return ok(`saved: ${input.displayName}`)
})

// app/profile/form.tsx
// "use client"
// import { useActionState } from "react" // and updateProfile from "./actions"
// useActionState(updateProfile, { ok: null }) — the client reads state, never catches:
// { ok: true, value: "saved: eric" }                                 handler Ok
// { ok: false, error: { _tag: "Conflict", field: "displayName" } }   handler Err — form state survives
// { ok: false, error: { _tag: "ValidationFailure", issues: [...] } } invalid FormData (schema-validated)
// { ok: false, error: { _tag: "InternalDefect", message: "Internal server error" } } a defect (throw)
// redirect()/notFound() thrown inside the handler reach Next — control flow is rethrown, not returned
```

## Loaders

```ts
// app/profile/page.tsx — a Server Component
import { matchTag, NotFound, type Result, Unauthenticated } from "@friday-friday/core"
import { orNotFound, orRedirect } from "@friday-friday/next"

const getProfile = (id: string): Promise<Result<{ displayName: string }, NotFound | Unauthenticated>> =>
  Promise.resolve(id === "u1" ? ok({ displayName: "Ada" }) : err(NotFound({ resource: "profile", id })))

export default async function ProfilePage() {
  // Err(NotFound)? orNotFound raises Next's notFound() sentinel (digest NEXT_HTTP_ERROR_FALLBACK;404)
  // before this line — it is control flow, not an error to handle. The tag also leaves E, so once
  // orRedirect has raised redirect("/login") for Unauthenticated, only the Ok case remains:
  return matchTag(orRedirect(orNotFound(await getProfile("u1")), "/login"), { ok: (p) => p.displayName })
}
```

Other tags pass through unchanged (`orNotFound(err(Conflict(...)))` returns the same `Err`), and
`orForbidden(r)` raises `forbidden()` for `Forbidden` the same way.

## Install

```
pnpm add @friday-friday/next next react @friday-friday/core @friday-friday/schema
```

Core is a peer of every adapter, and schema is a peer of this one (ADR-0006), so an app installs one copy of each.

## Compatibility

| peer                                            | range         | floor tested by CI                            |
| ----------------------------------------------- | ------------- | --------------------------------------------- |
| `next`                                          | `>=16.3 <18`  | 16.3.0 (peer-floor matrix; devDep pin 16.4.6) |
| `react`                                         | `>=19.2`      | 19.2.0 (devDep 19.3.1)                        |
| `@friday-friday/core` / `@friday-friday/schema` | `workspace:^` | workspace                                     |

## Errors

| tag                                          | props                             | `/wire` status  | where it meets you                                                                                   | owner                   |
| -------------------------------------------- | --------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------- | ----------------------- |
| whatever `E` your handlers return            | per RFC-0001 §2                   | your map        | `action` returns it as data; `toResponse` maps it to a problem body                                  | your app                |
| `NotFound` / `Forbidden` / `Unauthenticated` | `resource? id?` / `required?` / — | 404 / 403 / 401 | the loaders raise `notFound()` / `forbidden()` / `redirect(to)` for them and remove the tag from `E` | core                    |
| `ValidationFailure`                          | `issues`                          | 422             | `action`'s invalid-FormData lane; `toResponse` default                                               | `@friday-friday/schema` |
| `InternalDefect`                             | —                                 | 500             | `action`'s defect lane; `toResponse` masking — fixed message, never the cause                        | core `/wire`            |

## API

- `tryAsync(fn, { catch })` / `trySync(fn, { catch })` — core's boundary triage with `nextRethrow`
  pre-bound; `catch` returning `undefined` means defect (rethrow).
- `nextRethrow(cause)` — `unstable_rethrow` over the `cause` chain (depth 5), so a sentinel rethrows
  before any mapping, even one wrapped by `mapAsync` (which would `Panic` it).
- `orNotFound(r)` / `orForbidden(r)` / `orRedirect(r, to)` — the loader table (see above;
  `forbidden()` is Next-experimental: it throws a plain `Error` unless `experimental.authInterrupts`
  is on).
- `toResponse(r, statuses?, opts?)` — the route-handler exit (see below).
- `action(schema, handler, opts?)` — the `useActionState` wrapper (see above). A repeated FormData
  key arrives as an array of its values, a single key as a scalar; a `__proto__` field stays an own
  data property.
- `@friday-friday/next/client` — `orThrow(r)` and `resultBoundary(Fallback)`, for errors a CLIENT
  component throws.

## Route handlers: toResponse

```ts
// app/api/profile/route.ts — the same feature, server-to-server
import { toResponse } from "@friday-friday/next"

const statuses = { NotFound: 404 } as const

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? "u1"
  return toResponse(await getProfile(id), statuses)
}
// GET /api/profile?id=u1 -> Ok: 200 Response.json({"displayName":"Ada"})
// GET /api/profile?id=u2 -> Err(NotFound): 404 application/problem+json
//   {"type":"https://friday-friday.dev/errors/not-found","title":"Not Found","status":404,
//    "tag":"NotFound","resource":"profile","id":"u2"}
// a tag with no map entry falls back to the RFC-0001 §6 defaults (Conflict 409, ValidationFailure
// 422, Timeout 504, …); one with no status anywhere is masked: a fixed 500 InternalDefect body,
// the original only to `opts.onDefect` — never the wire
```

A client reads the body back with core's `fromWire` (`@friday-friday/core/wire`): it rebuilds the
tagged error from a problem body or a sanitized error, and returns `undefined` for anything else.

Props cross JSON-safe: `cause` never does, and by default every JSON-safe prop does (the denylist).
Pass `opts.safeProps` (allowlist, RFC-0001 §6, #122) when an infrastructure tag's `message` or extra
props must be named to cross (`Timeout` ships tag + 504 only unless `safeProps` names `ms`/
`message`); a prop named like a reserved member (`status`, `type`, …) is carried in `shadowed` so it
can't overwrite the real one.

## When not to use this

- The root entry is server-only: the `react-server` condition gets the helpers, `default` gets a
  stub that throws — a client component importing `@friday-friday/next` crashes by design.
  `@friday-friday/next/client` covers client-thrown errors ONLY: a server-thrown error reaches the
  browser as a `{ digest }` in production (dev: name/message/stack), never its tagged data, so
  server domain errors travel as returned Results, not thrown ones
  (`docs/decisions/2026-11-19-next-client-thrown-only.md`, proven against the real Flight renderer
  in `test/flight.test.ts`).
- The helpers import `next/navigation`, and next@16.4 ships no `exports` map, so the package does
  not load under plain-Node ESM resolution — it targets the Next.js runtime (the repo's dist smoke
  stubs just `next/navigation` and `next/error`: `test/smoke.mjs`).
- Want client-side error-type inference? That's the tRPC adapter's data channel, not this package.

## Traps absorbed

- `redirect()`/`notFound()`/`forbidden()`/`unauthorized()` throw sentinels that any try/catch
  swallows, and `unstable_rethrow` is still marked unstable. `nextRethrow` runs it FIRST in every
  triage here, walking the `cause` chain to depth 5 (Design Report §5.1; tested against the REAL
  `next/navigation` sentinels, identified by digest — `test/next.test.ts`).
- Throwing from a Server Action destroys form state and redacts messages to a digest, so `action()`
  returns Results as data; only defects come back, as the fixed `InternalDefect` envelope with the
  original reported to `opts.onDefect` (Design Report §5.1).
- A try/catch YOU write around `redirect()` inside a handler swallows it before the adapter's triage
  ever sees it. The repo's `no-try-around-redirect` ESLint rule flags exactly that (`tooling/
  eslint-plugin`): call the sentinel outside the try, or start the catch with
  `unstable_rethrow(e)` / `nextRethrow(e)`.

## Further

`GLOSSARY.md` · RFC-0001 §5–§6 (`docs/spec/rfc-0001-core.md`) ·
`docs/decisions/2026-11-19-next-client-thrown-only.md` · `examples/next-app` (the profile form
end-to-end: action, `orNotFound` loader, `toResponse` route) · `packages/core/src/wire.ts`
