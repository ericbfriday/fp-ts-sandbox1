# @friday-friday/effect

Runs Effects as Results at the one seam where an Effect-based module meets Result-based code:
a failure comes back as `Err(e)`, a die comes back as a thrown `Panic` — defects stay defects
in both directions, and nothing else crosses.

<!-- llms - `@friday-friday/effect` — Effect bridge: `toEffect(result)` (a Result or a promise of one as an Effect; Err -> Fail), `fromExit(exit)` (Fail -> Err; Die and Interrupt -> `Panic`), `runResult(effect, { signal }?)` (failures as data: `AsyncResult<T, E>`; a defect rejects with `Panic`). -->

## Try it

```ts
import { isPanic, NotFound, ok, type Result } from "@friday-friday/core"
import { fromExit, runResult, toEffect } from "@friday-friday/effect"
import { Effect, Exit } from "effect"

const found = await runResult(Effect.succeed(42))
// ok(42) — found: Result<number, never>

const missing = await runResult(Effect.fail(NotFound({ id: "u9" })))
// err(NotFound { id: "u9" }) — missing: Result<never, NotFound>

// A die is a defect: rejects with a Panic whose cause is the original Error — never a typed Err.
const bug = await runResult(Effect.die(new Error("boom"))).catch((cause: unknown) => cause)
if (isPanic(bug)) {
  // bug.cause is the Error — recognise it with isPanic, never instanceof (ADR-0006)
}

// An Exit you already have maps the same way: Fail -> Err, Die/Interrupt -> thrown Panic.
fromExit(Exit.fail("nope")) // err("nope")

// The other direction: Ok lifts to succeed, Err to fail, a rejecting AsyncResult to die.
toEffect(ok(1)) // Effect<number, never>
```

## Install

```sh
pnpm add @friday-friday/effect effect @friday-friday/core
```

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                  | range         | floor tested by CI                                                                 |
| --------------------- | ------------- | ---------------------------------------------------------------------------------- |
| `effect`              | `^4.0.2`      | 4.0.2 (peer-floor matrix; the devDep pins 4.0.6 exact for the supply-chain window) |
| `@friday-friday/core` | `workspace:^` | workspace (ADR-0006)                                                               |

The floor is 4.0.2 because 4.0.0–4.0.1 lack `@stability stable` on the members the bridge uses
(#109). `test/stability.test.ts` reads the installed effect's JSDoc and fails CI if the bridge
ever touches a member that is not stable.

## Errors

| tag                               | props                                                      | `/wire` status                     | owner |
| --------------------------------- | ---------------------------------------------------------- | ---------------------------------- | ----- |
| (whatever your Effect fails with) | your `E`                                                   | n/a — becomes `Err(e)` data        | —     |
| thrown `Panic`                    | `cause` (a `Die` defect, an interrupt, or an abort reason) | n/a — thrown, never appears in `E` | core  |

The bridge produces no tags; `E` is whatever your Effects fail with, forwarded untouched.

## API

- `fromExit<A, E>(exit: Exit.Exit<A, E>): Result<A, E>` — `Fail` → `Err(e)`; `Die`/`Interrupt` →
  thrown `Panic` via core's idempotent `toPanic` (a `Die` carrying a `Panic` rethrows that same
  instance, never a Panic inside a Panic).
- `runResult<A, E>(effect, opts?): AsyncResult<A, E>` — runs the Effect; failures → `Err`, dies
  and interrupts → thrown `Panic`; `opts.signal` forwards into the fiber, and an abort (including
  an already-aborted signal) rejects with `Panic(signal.reason)`, matching core `/async`.
- `toEffect<T, E>(r: Result<T, E> | AsyncResult<T, E>): Effect.Effect<T, E>` — `Ok` → `succeed`,
  `Err` → `fail`; a rejecting AsyncResult (a defect) → `Effect.die(rejection)`, never a typed
  failure. Requirements stay `never`: the bridge introduces no Effect services.
- `RunResultOptions { signal?: AbortSignal }`.

One ordering note: a `Cause` can carry several reasons, and the bridge settles **Die, then
Interrupt, then Fail** — a bug anywhere means the bug wins. That is the bridge's own choice and
is NOT `Cause.squash`'s ordering (which returns the first `Fail` ahead of a `Die`); the
divergence is pinned in a test.

## When not to use this

- It is a bridge of three functions, not an Effect runtime and not general Effect interop: no
  Layers, no services, no `Context` — Effect services stay behind server-side interpreters, and
  the bridge only ever sees Results on one side and `@stability`-stable members of effect's root
  entry on the other (IDEA §4.10).
- If your codebase is Effect-first end to end, you do not need it; the same holds for a
  Result-first codebase. It is for the seam.
- If you need Effect's own multi-cause ordering (`Cause.squash`), map the `Exit` yourself —
  `fromExit` deliberately diverges.

## Traps absorbed

- Defects smuggled into the typed channel — `Die`/`Interrupt` throw `Panic` and only `Fail`
  becomes `Err`, holding IDEA §4.3 / RFC-0001 §3 on both sides (Design Report §5.8).
- Double-wrapped defects — a `Die` carrying a `Panic` rethrows the SAME instance through core's
  `toPanic`, whose registered-symbol brand also survives two copies of core (RFC-0001 §3,
  ADR-0006; pinned by a round-trip test).
- Effect's own ordering hiding the bug next to a failure — the Die-first precedence is pinned
  against `Cause.squash` in a test (#42 fix).
- Breakage on Effect's unstable surface — every `Effect.*` / `Exit.*` / `Cause.*` member the
  bridge touches is checked against the installed effect's `@stability` JSDoc in CI
  (IDEA §4.10; floor 4.0.2 per #109).
- Abort semantics diverging from the rest of the suite — `runResult` forwards `{ signal }` into
  the fiber and surfaces an abort as `Panic(signal.reason)`, the same convention as core `/async`
  (module header; tests cover abort and the already-aborted signal).

## Further

GLOSSARY: [defect](../../GLOSSARY.md), [Panic](../../GLOSSARY.md),
[AsyncResult](../../GLOSSARY.md) · Spec: [RFC-0001 §3](../../docs/spec/rfc-0001-core.md)
(defects and triage) · [ADR-0006](../../docs/adr/0006-suite-packages-are-peer-dependencies.md)
(peers; the Panic brand) · Sibling: [`@friday-friday/core`](../core) (`/async` lane conventions)
