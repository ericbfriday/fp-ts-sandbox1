# 2026-12-14 — zod answers a throwing check with a promise, and `parse` drops the rejection

**Status: proposed (awaiting Eric) at the time; decided 2026-12-15, implemented — see below.**
When this was written nothing in the tree changed: the register's fix was prototyped in a scratch
copy only, and this note was the decision first, as the plan row asks.

**Decision (2026-12-15).** Eric delegated the call; the agent took option 1, with the longer
message. In `parse` (`packages/schema/src/index.ts`), when the result is a thenable, before
throwing: `if (result instanceof Promise && Object.getPrototypeOf(result).then ===
Promise.prototype.then) result.catch(() => {})`. The second guard is needed because `catch` is
`then(undefined, onRejected)` with the promise as receiver, so `instanceof Promise` alone would
run a SUBCLASS's `then` override — reproduced in review: an overriding subclass received the
call, and with the guard reduced to `instanceof` only the pinning test fails (`vendorThenCalled`
true). The rule restated truthfully wherever the repo carries it: `parse` never invokes a
vendor's own `then`; the one thing it does to a result it refuses is to silence the rejection of
a native Promise (same realm, `instanceof Promise`) whose `then` is `Promise.prototype.then` — a
plain `extends Promise` inherits that `then` and still gets silenced; a `Promise` subclass that
overrides `then`, like a cross-realm Promise, is left alone and its rejection stays unhandled
(stated, not fixed; a Proxy wrapping a native Promise passes both checks, its `get` traps
observing the read, and its rejection still surfaces unhandled). So a vendor that answers a throwing check with a plain promise (zod 4.6.7
does) cannot crash the process — the error itself is available through `parseAsync`, which
rejects with `Panic` whose `cause` is the original error. The message ships as `async schema;
use parseAsync (a vendor may answer a throwing check with a promise)`; both pre-existing tests
match by `/parseAsync/` and pass unchanged. Restated in the source comment in `parse` (and its
TSDoc), the schema README's trap bullet, `parse` API bullet and Errors section, and env README's
Errors section (`parseEnv` inherits the lane; the plan register row is the orchestrator's to
update). Measured at the landed tip on the real tree: `pnpm run size` for `@friday-friday/schema`
829 B → 879 B with the first fix, 896 B with the subclass guard (limit 2 kB; the guard cost
+17 B, inside review's +20-30 B estimate); `parseEnv` re-run against the change (env's defect
lane gained the zod throwing-transform pin — the Panic propagates as `parseEnv`'s sync throw, no
unhandled rejection), and a fresh-`node` test pins the clean exit that used to be exit code 1.

## What was found (re-run 2026-12-12's observation, 2026-12-14)

Everything in this section was run at commit 35b66c0 on Node 24.18.0, Vitest 5.1.0, TypeScript
7.0.2, with the vendors read from the installed packages: zod 4.6.7 and valibot 1.5.0 (both under
`packages/schema/node_modules`).

A zod schema whose transform throws (`z.object({ A: z.string().transform(() => { throw boom }) })`)
through `@friday-friday/schema`'s `parse`:

- `~standard.validate` returns a **native Promise** (`instanceof Promise: true`), not a sync result;
- `parse` throws `Panic` with message `"async schema; use parseAsync"`; its `cause` is that same
  text (`Panic`'s one argument is the cause, and `parse` hands it the message), so the thrown
  transform error is nowhere on it;
- the promise is dropped: `parse` attaches no handler to a thenable it refuses. The register row
  words that as the review-of-#45 contract. `packages/schema/README.md`'s "Traps absorbed" and
  the source comment at `packages/schema/src/index.ts:167` record the review's rule rather than
  that wording — any thenable, cross-realm included, throws `Panic` naming `parseAsync` — so
  the transform's error surfaces later as an unhandled rejection. Each `validate` call drops its own: one `parse` call drops exactly one;
  in plain Node with the default mode the process exits 1 printing `Error: zod transform exploded`
  (measured: exit code 1, no handler attached); under Vitest the run fails with
  `Errors 1 error` — the register's quoted observation, reproduced;
- `parseAsync` on the same schema **rejects** with `Panic` whose `cause` is the original
  transform error (message `"zod transform exploded"`): the async lane answers the defect
  question the sync lane hides.

The valibot contrast, same probe shape (a `v.transform` that throws, inside `v.pipe`): valibot
1.5.0 lets the error out of `validate` **synchronously** (`validate` itself throws, the error is
the original), `parse` catches it and throws `Panic` with `cause === boom`, and **zero** unhandled
rejections occur. That is the behavior the schema/env READMEs describe — and it means the same
user mistake (a throwing transform) crashes one vendor's caller and not the other's, depending
only on how the vendor answers.

## Why zod does this (read from the installed source)

`packages/schema/node_modules/zod` 4.6.7, `v4/core/schemas.js`, `standardProps`: `validate` runs
the parse with `{ async: false }` inside a `try`, and on ANY sync throw falls through to
`validateAsync` — an `async function`, so "a synchronously throwing check rejects instead of
escaping validate" (the vendored comment, verbatim). The re-run also executes the schema a second
time, so a throwing transform's side effects run twice per `validate` call. Through zod's own APIs
the same schema behaves differently (probed): sync `Schema.parse` and `Schema.safeParse` both throw
the transform's error synchronously, and `safeParseAsync` rejects with it — no dropped rejections.
The drop is specific to `~standard.validate`'s answer.

## What the spec says

The Standard Schema spec (README, opened 2026-12-14:
https://github.com/standard-schema/standard-schema) types `validate` as returning
`Result<Output> | Promise<Result<Output>>` — the Promise arm is unconditional, and a rejecting
promise is not excluded. So a vendor may legally answer a sync-looking schema with a promise that
rejects, and `parse`'s refusal ("any thenable is async") is our stricter contract on top. The spec
does not promise a sync throw the way valibot gives; nothing in it obliges zod to answer
differently.

## The prototype (scratch copy; never in the tree)

In `parse`, when the result is a thenable, before throwing:

```ts
if (result instanceof Promise) result.catch(() => {})
throw new Panic("async schema; use parseAsync (a vendor may answer a throwing check with a promise)")
```

Measured with the prototype built the way the package builds (`tsdown`, the package's config,
scratch dist):

- the unhandled rejection is gone: plain Node reports `unhandled rejections: []`, and the Vitest
  probe passes with no reported error (both with a capture handler in place to prove absence);
- `parse` throws the same `Panic` class, now with the extended message — which still matches
  `/parseAsync/`, so the existing schema test (`schema.test.ts:88`) and the env defect-lane test
  (`env.test.ts:283`) keep passing unchanged; nothing else in the repo matches the exact message
  text (grep over `packages/`, `examples/`, `docs/`);
- every existing defect-lane assertion was re-pointed at the prototype and passed (7/7 in one
  scratch file): the genuinely-async Panic lane, a throwing `validate` → `Panic(cause)`, a
  non-native thenable → Panic with **`then` never called** (the prototype must not attach a
  handler there — `instanceof` guards it), a contract-breaking `null` result → Panic, and the
  `parseAsync` rejection/pass-through lanes. `parseEnv` inherits all of it: it calls schema's
  `parse` and has no `try`/`catch` of its own (`packages/env/test/env.test.ts` says so, line
  231);
- nothing else in the repo depends on the exact message: the only matches outside the source are
  the plan row (which quotes it as today's text) and the two tests, which match by `/parseAsync/`
  (grep over the worktree, `node_modules` excluded);
- size: **829 B → 879 B** (size-limit, minified + gzipped, `@friday-friday/core` ignored, limit
  2 kB), i.e. +50 B; a second and a third run got the same pair. The raw tsdown output grows by
  about 115 B (6829 to 6839 B against 6718 B — the number moves a little with how the prototype
  is written). Roughly a third of the delta is the longer message string.

## Options, with their true cost

1. **The register's suggestion (the prototype above).** The process can no longer be killed by a
   rejection `parse` itself created, and the Panic tells the user the likely cause. Cost: +50 B of
   the 2 kB budget; and one honest nuance — the review of #45 decided `parse` "touches no thenable
   it refuses" (the register row's words), and `.catch` IS a touch (it is `then(undefined, fn)`).
   The touch never calls the vendor's `then` for a non-native thenable (verified above) and never
   reads a value, but strictly it is a change to a shipped export's behavior against the recorded
   wording — that is Eric's line to draw, not a drive-by. A cross-realm native-shaped Promise
   fails `instanceof Promise` and stays unhandled (the register's own wording accepts this; the
   gap is stated, not fixed).
2. **Change nothing; document.** A paragraph in the schema README's "Errors" section and on
   `parse`: a throwing zod check/transform reads as "async schema", the real error surfaces as an
   unhandled rejection that can kill the process, and the remedies are `parseAsync` (the error
   arrives as `Panic(cause)`) or not throwing from checks at all. Cost: zero bytes, zero behavior
   change — and the hazard stays: `parseEnv` runs at import time, so a throwing transform in an
   env schema does not fail startup with a readable Panic but kills the process later. Also
   undocumented today in either README (the register says so; still true on this branch).
3. **Message-only change** (no `.catch`): the Panic text gains the vendor-may-answer hint at a
   few bytes, but the dropped rejection — the part that kills the process — remains. Included
   only because it decouples the two halves of option 1 if Eric wants the text without the touch.
4. **Attach a handler on every thenable, not just native Promises:** rejected — calling `.catch`
   on an arbitrary thenable invokes its `then`, which the #45 review explicitly refused (the
   existing test pins `then` is never called, `schema.test.ts:69-90`) and which can run vendor
   side effects. The native-only guard is what keeps that test green.

## Decided (was: for Eric to decide)

- Option 1, 2, or 3 (or 1 with the old message kept). — **Option 1, with the longer message**
  (delegated to the agent, 2026-12-15): the native-Promise `.catch(() => {})` and the Panic text
  naming the vendor-may-answer possibility shipped together.
- Whether `.catch(() => {})` on a refused **native** Promise is compatible with the review-of-#45
  wording as recorded, or needs that wording amended where it is written, the register row, and
  the rule restated where the README and the source comment carry it. — **Amended**: the recorded
  wording does not hold as written (the `.catch` is a touch), so the rule is restated precisely in
  the source comment in `parse` and its TSDoc, the schema README's trap bullet, `parse` API bullet
  and Errors section, and env README's Errors section. The plan's register row
  (`docs/plan/IMPLEMENTATION_PLAN.md`) quotes the old wording and message; this slice's brief
  forbids editing that file, so its update is left to the orchestrator.
- Whether the longer Panic message may ship (the tests match by regex, so nothing else breaks). —
  **It ships.** Both existing tests (`schema.test.ts`, `env.test.ts`) match by `/parseAsync/` and
  pass unchanged; a grep over the tree found no other matcher of the exact text.

## Not verified (U)

- zod versions other than 4.6.7 (the mechanism was read from 4.6.7's vendored source; earlier 4.x
  lines may differ), and valibot versions other than 1.5.0; arktype is installed as a fixture but
  was not probed.
- Bun / Deno / browser unhandled-rejection semantics for the dropped promise (measured on Node
  24.18.0 only); whether each runtime's crash text matches Node's.
