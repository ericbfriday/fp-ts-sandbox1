# @friday-friday/example-next-app

The live proof of issue #9: one feature — a profile update form — end-to-end on Result in a real
Next.js 16 app, where the failure path is data all the way from the browser to the store and back.

<!-- llms - `examples/next-app` — profile update form end-to-end on Result (issue #9). Uses core's `NotFound`/`Conflict`; its `Forbidden{action?}` and `Unauthenticated{where?}` are optional-only extensions (ADR-0005, #91). -->

## What it proves

Look for these four behaviors, each visible in a file you can read in one sitting:

1. **ValidationFailure field errors arrive as data.**
   `src/app/profile/actions.ts` hands `action()` a zod schema from
   `src/app/profile/action-contract.ts`; invalid FormData answers
   `Err(ValidationFailure)` instead of throwing. `src/app/profile/form-errors.ts` turns the issues
   into per-field messages with schema's `toFieldErrors` (no hand-rolled flattener), and
   `src/app/profile/profile-form.tsx` renders them from `useActionState`.
2. **The `redirect()` sentinel survives the triage.** The action throws Next's real redirect
   sentinel INSIDE the handler, after a valid save
   (`src/app/profile/actions.ts` — `redirect(...)` inside `mapAsync`, which wraps throws in
   `Panic`). `action()`'s triage rethrows it untouched — control flow wins over form state.
   `test/feature.test.ts` asserts the sentinel's real `NEXT_REDIRECT` digest URL; this was the
   issue #9 exit criterion.
3. **Loaders send a missing profile to `notFound()`, not into your `E`.**
   `src/app/profile/page.tsx` guards the session, loads, and hands the Result to `orNotFound` —
   which raises Next's `notFound()` sentinel for `_tag: "NotFound"` and removes it from `E`, so
   the following `matchTag` needs only an `ok` arm.
4. **Route handlers speak RFC 9457 with literal statuses.** `src/app/api/profile/route.ts` maps
   the same store through `toResponse(r, { NotFound: 404 })`: 200 JSON on `Ok`,
   `application/problem+json` on `Err`. The test parses the problem body and rebuilds the
   server's exact tagged error from it — the round-trip `@friday-friday/http`'s `reconstruct`
   consumes.

Also worth reading: `Forbidden{action?}` (`src/app/profile/action-contract.ts`) and
`Unauthenticated{where?}` (`src/lib/session.ts`) extend core's fixed tags with optional props
only, per ADR-0005 / #91, so core's `is()` guards narrow them soundly. And the defect path: a
throw that is not a sentinel never reaches the browser — `action()` returns the fixed-text
`Err(InternalDefect)`, the original goes only to `opts.onDefect`
(`src/app/profile/actions.ts`), and `form-errors.ts` shows its own wording for it.

And one rule of Next's, learned in the browser: `actions.ts` exports the action and nothing
else. A `"use server"` file may export async functions only; that is Next's documented rule.
Next registers every export as a server action, and its runtime check refuses to load the module
when an export is not a function — when the browser submits, rather than at build time. The
schema and the `Forbidden` tag sit in `action-contract.ts` for that reason, and
`test/server-actions.test.ts` loads each such file and checks every export. Until 2026-12-12
they were exported from `actions.ts`, and every submit of this form answered 500 while the
build and every test stayed green.

## Run it

```sh
pnpm run build           # every package's dist — the app resolves package dist, not src
pnpm run build:examples  # next build of the app (CI runs both, in this order)
cd examples/next-app && pnpm exec next start  # the built app (it defines no start or dev script)
cd examples/next-app && pnpm exec next dev    # or the development server
```

(Both serving lines were run locally on 2026-12-12 and the flow below was driven in a browser
against each, and again on 2026-12-15 for the first bullet; CI runs the two build commands and,
non-blocking since #119, a gate that starts the built app itself — see below. The app has
shipped an icon since 2026-12-15 — `src/app/icon.svg`. Before it, a browser run under
`next start` showed one console error, a 404 for `/favicon.ico`; after it, Chrome 159.0.0.0 fetches
`/icon.svg` and asks for no `/favicon.ico`.)

**What CI checks about the running app** (`pnpm run smoke:example`,
`tooling/gates/src/example-smoke.ts`, non-blocking job `example app (Node)`): it starts the built
app on a free loopback port and checks over plain HTTP the same behaviors the flow below drives in
a browser — the pages and routes by status (pages also by content markers; content types are
asserted only on the two `/api/profile` responses), and the form's server action called
the way the browser calls it (`Next-Action` header, body encoded by next's own vendored
`encodeReply`): `Conflict` and `ValidationFailure` must come back as form state, a valid submit
must carry the redirect out as `x-action-redirect`, and the saved page must show the saved name.
It exists because on 2026-12-15 every submit answered 500 while `next build` and every other gate
stayed green. What it cannot see is browser-only: hydration and client errors, the typed value
kept after a rejected submit, the browser following the redirect, the pending button state.

Then open `http://localhost:3000/profile` and try the failure path (each line below was seen in
a browser on 2026-12-12, under `next start` and under `next dev`):

- Submit a one-character display name — the message "Display name needs at least 2 characters"
  appears under the field: the failure was returned, not thrown. What you typed stays in the
  fields. Until 2026-12-15 it did not: React resets a form's uncontrolled fields to their
  defaults when an action completes without throwing ("Returning a validation error instead of
  throwing also triggers this reset", says its `<form>` reference), so the field was back at
  "Ada Lovelace". The form now keeps what it submitted and hands it back as the `defaultValue`s,
  the reference's own remedy (`form-values.ts`; its pure part is tested, and the reset was seen
  gone in a browser under both serving lines).
- Type the second profile's display name (`charles babbage`, in any letter case) and submit —
  the form shows "That display name is already taken.": the `Conflict` path, below.
- Submit a valid change — the `redirect()` sentinel leaves the action and the browser lands on
  `/profile/saved?id=u_1`, which shows the saved profile
  (`src/app/profile/saved/page.tsx`). `test/redirect-targets.test.ts` checks that every literal
  redirect target in the app resolves to a route. `/profile` renders per request since
  2026-12-15 (`export const dynamic = "force-dynamic"`; `test/mutable-store-pages.test.ts` keeps
  every page that reads a mutable store out of prerendering), so a later visit shows the saved
  profile. Until then it was prerendered at build time and showed the fixture's original values
  after a save.
- `/profile/saved?id=ghost`, or with no id, shows Next's 404 page: the `notFound()` sentinel.
- `GET /api/profile?id=ghost` answers 404 `application/problem+json` with `"tag": "NotFound"`;
  `?id=u_1` answers 200 JSON.

The session guard's `Forbidden` cannot fire in the demo UI (the one session is always live). The
store's `Conflict` cannot fire in the default flow either — until you type the second profile's
display name: the fixture store holds a second profile (`u_2`, "Charles Babbage") next to `u_1`,
and a display name taken by ANOTHER profile (compared case-insensitively) is the conflict. The
tests drive both failing calls: `pnpm exec vitest run examples/next-app` (from the repo root)
answers a missing session with an `Err(Forbidden)` state and a duplicate display name with an
`Err(Conflict)` state, asserting the `field: "displayName"` prop, narrowing via `Conflict.is`,
and the sentence the form renders.

## How it uses the suite

The heart of the feature, simplified from `src/app/profile/actions.ts` (the real action composes
a session guard with `orElseAsync`/`andThenAsync`/`mapAsync`; the store here is inlined):

```ts
import { ok, type Result } from "@friday-friday/core"
import { action } from "@friday-friday/next"
import { redirect } from "next/navigation"
import { z } from "zod"

const ProfileInput = z.object({
  displayName: z.string().min(2, "Display name needs at least 2 characters"),
  bio: z.string().max(280, "Bio must be 280 characters or fewer")
})

// action() validates INSIDE its triage: invalid FormData -> Err(ValidationFailure) as data,
// the error coming back as form state rather than a throw; redirect()/notFound() sentinels
// are rethrown, also when a combinator wrapped them in Panic; any other throw returns the
// fixed-text Err(InternalDefect), the original only to opts.onDefect.
const updateProfile = action(ProfileInput, async (input): Promise<Result<{ id: string }, never>> => {
  const saved = { id: "u_1", displayName: input.displayName, bio: input.bio } // the store, inlined
  redirect(`/profile/saved?id=${saved.id}`) // the sentinel is THROWN out of the action
  return ok(saved) // unreachable while the sentinel fires
})
```

The other faces of the same feature are one-liners: `orNotFound(loaded)` in the page loader, and
in the route handler `toResponse(await getProfile(id), statuses)` with the literal map
`const statuses = { NotFound: 404 } as const` (`src/app/api/profile/route.ts`).

## Further

Packages used: [`@friday-friday/core`](../../packages/core),
[`@friday-friday/next`](../../packages/next), [`@friday-friday/schema`](../../packages/schema) ·
Issue: [#9](https://github.com/ericbfriday/fp-ts-sandbox1/issues/9) · Living plan:
[docs/plan/IMPLEMENTATION_PLAN.md](../../docs/plan/IMPLEMENTATION_PLAN.md) (Phase 1, item 6) ·
Glossary: [GLOSSARY.md](../../GLOSSARY.md)
