# @friday-friday/better-auth

Better Auth throws `APIError` from `auth.api.*` on the server and hands back `{ data, error }`
tuples on the client; this adapter triages both lanes into one `AuthError` union of plain
tagged errors, so core's fixed-vocabulary guards (`Unauthenticated.is`, `Forbidden.is`)
recognize every auth failure your handler or hook receives (ADR-0005).

<!-- llms - `@friday-friday/better-auth` — Better Auth: `authCall` (server lane, structural `isAPIError`), `fromAuthTuple` (client lane), `requireSession`/`requireRole`, `beforeDbHook`. One `AuthError` vocabulary: `Unauthenticated{code?} | Forbidden{required?, code?} | AuthApiError{status, code?}`; `Unauthenticated`/`Forbidden` extend core's fixed tags with an optional `code`, so core's `is()` guards recognise them (ADR-0005). -->

## Try it

```ts
import { authCall, Forbidden, fromAuthTuple, requireRole, Unauthenticated } from "@friday-friday/better-auth"
import { APIError } from "better-auth/api"

// Server lane: auth.api.* THROWS APIError (from whichever better-call copy loaded, where
// instanceof fails) — authCall triages the throw into the AuthError union.
const r = await authCall(async () => {
  throw new APIError("UNAUTHORIZED", { message: "expired", code: "SESSION_EXPIRED" })
})
if (!r.ok) {
  // r.error: AuthError — here { _tag: "Unauthenticated", code: "SESSION_EXPIRED" };
  // core's Unauthenticated.is(r.error) is true — either guard works, the factories share
  // core's tag (ADR-0005: one fixed tag, one owner)
}

// Client lane: better-auth's client returns { data, error } tuples — there is nothing to catch.
const me = fromAuthTuple<{ id: string }>({ data: { id: "u1" }, error: null }) // Ok({ id: "u1" })
const banned = fromAuthTuple<{ id: string }>({ data: null, error: { status: 403, code: "USER_BANNED" } })
// -> Err({ _tag: "Forbidden", code: "USER_BANNED" })

// Role gate over a session in hand (better-auth stores user.role comma-separated; arrays work too):
const gate = requireRole("admin")({ session: {}, user: { id: "u1", role: "editor" } })
if (!gate.ok) gate.error.required // "admin" — Forbidden names the missing role
```

## Install

```sh
pnpm add @friday-friday/better-auth better-auth @friday-friday/core
```

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                  | range         | floor tested by CI                                                                                               |
| --------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------- |
| `better-auth`         | `^1.6`        | 1.6.0 (peer-floor matrix; devDep `^1.7.25`, the version the `databaseHooks` contract below was verified against) |
| `@friday-friday/core` | `workspace:^` | workspace                                                                                                        |

## Errors

One vocabulary for both lanes (RFC-0001 §2); the status mapping is shared by `authCall`,
`fromAuthTuple` and `requireSession`: 401 -> `Unauthenticated`, 403 -> `Forbidden`, anything
else -> `AuthApiError` keeping its `status`.

| tag               | props                        | `/wire` status                                                                                                                     | owner                                                                                             |
| ----------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `Unauthenticated` | `code?`                      | 401 (RFC-0001 §6 default)                                                                                                          | core's fixed tag; this package's factory adds optional `code` (ADR-0005)                          |
| `Forbidden`       | `required?`, `code?`         | 403 (RFC-0001 §6 default)                                                                                                          | core's fixed tag; `required` names the role `requireRole` wants, a Better Auth 403 carries `code` |
| `AuthApiError`    | `status` (required), `code?` | none of its own: unmapped at a `/wire` edge it is a 500 `InternalDefect` (RFC-0001 §6), so route adapters should map it explicitly | this package (adapter tag)                                                                        |

`code` is Better Auth's machine-readable code, kept when present (`exactOptionalPropertyTypes`:
only then). A thrown value that neither `isAPIError` nor this package's `Unauthenticated.is`
recognizes is a defect: rethrown as `Panic` via core's triage, never an `Err`. A client tuple
of `{ data: null, error: null }` is `Err(Unauthenticated({}))`.

## API

- `authCall(f)` — server lane: wraps an `auth.api.*` call; a thrown `APIError` (recognized via
  better-auth/api's structural `isAPIError`, not `instanceof`) maps through the 401/403 rule
  above; defects rethrow as `Panic`.
- `fromAuthTuple(tuple)` — client lane: `{ data, error }` in, `Result<T, AuthError>` out, same
  mapping; `data: null` with no error is `Unauthenticated`.
- `requireSession(auth, headers)` — calls `auth.api.getSession` and checks the shape: missing
  or malformed session -> `Err(Unauthenticated)`; an `APIError` maps as above; returns
  `AsyncResult<SessionLike, AuthError>`.
- `requireRole(role)` — sync gate over an existing session: reads `user.role` (comma-separated
  string or array); `Err(Forbidden({ required }))` names the missing role.
- `beforeDbHook(validate, opts?)` — adapts an AsyncResult validator into a
  `databaseHooks.*.before` hook: `Ok` -> `{ data }` (replace), `Err` -> `false` (abort) by
  default; `throwOnReject: true` throws a real vendor `APIError` (400 `BAD_REQUEST`,
  `code` = the error's `_tag`) instead.
- `Unauthenticated` / `Forbidden` / `AuthApiError` (+ the `AuthError` union type) — factories
  with structural `.is()`; the two fixed-tag factories share core's tags, so core's guards and
  this package's agree in both directions.

## When not to use this

- Configuring Better Auth (plugins, email/password, database adapters) is the vendor's job;
  `authCall` forwards whatever your callback does, cookies included — a server API call outside
  a request handler still needs `returnHeaders: true` at your call site (Design Report §5.6).
- Turning `Err(Unauthenticated)` into an HTTP 401 belongs to the route adapter
  (`@friday-friday/hono`'s `respond` with an explicit status, `@friday-friday/next`'s
  `orRedirect`), not to this package.
- `requireSession` takes the `Headers` you already have (`await headers()` in next,
  `c.req.raw.headers` in hono); it does not read framework request objects itself.

## Traps absorbed

- `instanceof APIError` fails across duplicate `better-call` copies; recognition is structural
  — better-auth/api's `isAPIError` (which falls back to `name === "APIError"`), and
  `status`/`statusCode`/`body.code` are read off the better-call 1.4.5 shape, verified against
  `dist/error.mjs` (Design Report §5.6; `packages/better-auth/src/index.ts` header).
- The client returns `{ data, error }` tuples with `error.status`/`message` (`code` since
  Better Auth 1.5) instead of throwing (Design Report §5.6).
- `databaseHooks` before-hooks signal only `false` (abort) or `{ data }` (replace) — the
  vendored runner checks `=== false` and `"data" in result`, there is no `abort` field;
  verified in better-auth 1.7.25 sources (Design Report §5.6).
- With `throwOnReject`, the hook must throw a real `APIError`: on sign-up (better-auth 1.7.25 —
  read from its `dist/api/routes/sign-up.mjs`, not run) any other throw collapses into the
  generic 422 `FAILED_TO_CREATE_USER` and
  the tag is lost; where no route-level catch exists, better-call's router answers a
  non-`APIError` throw with a bare 500 (U: read from better-call 1.4.5 source, not run) — hence
  the fixed 400 rather than a tag-derived status (Design Report §5.6, item 4).
- `Unauthenticated`/`Forbidden` extend core's fixed tags with optional props only and keep
  core's prop types, so core's `is()` guards recognize this package's errors and vice versa
  (ADR-0005, #89).

## Further

GLOSSARY.md (`lane`, `adapter tag`) · docs/spec/rfc-0001-core.md §2 (fixed vocabulary) ·
docs/adr/0005-core-owns-the-fixed-vocabulary.md · docs/decisions/2026-11-19-peer-floors.md ·
docs/plan/IMPLEMENTATION_PLAN.md (Phase 2) ·
siblings: `packages/next` (`orRedirect`/`orForbidden` loaders), `packages/hono` (`respond`
statuses), `packages/db` (`beforeDbHook` sits in front of it)
