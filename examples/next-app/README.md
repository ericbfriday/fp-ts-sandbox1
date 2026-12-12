# @friday-friday/example-next-app

The live proof of issue #9: one feature — a profile update form — end-to-end on Result in a real
Next.js 16 app, where the failure path is data all the way from the browser to the store and back.

## What it proves

Look for these four behaviors, each visible in a file you can read in one sitting:

1. **ValidationFailure field errors arrive as data.**
   `src/app/profile/actions.ts` hands `action()` a zod schema; invalid FormData answers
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

Also worth reading: `Forbidden{action?}` (`src/app/profile/actions.ts`) and
`Unauthenticated{where?}` (`src/lib/session.ts`) extend core's fixed tags with optional props
only, per ADR-0005 / #91, so core's `is()` guards narrow them soundly. And the defect path: a
throw that is not a sentinel never reaches the browser — `action()` returns the fixed-text
`Err(InternalDefect)`, the original goes only to `opts.onDefect`
(`src/app/profile/actions.ts`), and `form-errors.ts` shows its own wording for it.

## Run it

```sh
pnpm run build           # every package's dist — the app resolves package dist, not src
pnpm run build:examples  # next build of the app (CI runs both, in this order)
cd examples/next-app && pnpm exec next dev   # the app defines no dev script
```

(U: the `next dev` line is the standard route and was not CI-verified; the two build commands
above it are exactly what CI runs.)

Then open `http://localhost:3000/profile` and try the failure path:

- Submit a one-character display name — the message "Display name needs at least 2 characters"
  appears under the field: the failure was returned, not thrown. (The inputs are uncontrolled,
  so what you typed should still be there — React's behavior, which no test exercises: U.)
- Submit a valid change — the `redirect()` sentinel leaves the action and the browser lands on
  `/profile/saved?id=u_1`, which shows the saved profile
  (`src/app/profile/saved/page.tsx`). `test/redirect-targets.test.ts` checks that every literal
  redirect target in the app resolves to a route.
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

// action() validates INSIDE its triage: invalid FormData -> Err(ValidationFailure) as data
// (the form state survives); redirect()/notFound() sentinels are rethrown, also when a
// combinator wrapped them in Panic; any other throw returns the fixed-text
// Err(InternalDefect), the original only to opts.onDefect.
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
