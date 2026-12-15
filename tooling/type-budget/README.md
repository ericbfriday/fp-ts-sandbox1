# tooling/type-budget

A hard gate on type cost: `pnpm run check` fails when any fixture in `fixture/` instantiates more
types than the ceiling recorded for it in `budget.json`. An instantiation is one concrete
application of a generic type; `tsc --extendedDiagnostics` reports the program total on its
`Instantiations:` line. It catches a signature regression that makes a combinator's types more
expensive for every caller (ADR-0004: "fail if instantiations regress > 20%"); it does not measure
runtime behavior or bundle size (the size-limit budget and dist smokes — ADR-0004/0002) and only
sees the call sites written in the fixtures. Plain directory, not a workspace package — no
`package.json`, nothing packs or ships it (`notShipped` in `../gates/src/publish-gate.ts`).

## How it runs

The root `check` script runs it after the two `tsc` calls:

```text
"check": "tsc -p tsconfig.json && tsc -p examples/next-app/tsconfig.json && node tooling/type-budget/src/check.ts"
```

Directly: `node tooling/type-budget/src/check.ts [--budget <path>]` (the header comment's usage
line; `--budget` points at an alternative budget file, as its own tests do). The script resolves
whatever `typescript` the workspace root's `node_modules` holds. On TS 7.0.2 (2026-12-12):

```text
type-budget: ok on TypeScript 7.0.2: core 3878 instantiations (stress 8150 - baseline 4272), +0.0% vs 3878 recorded on 7.0.2; ceiling 4653.
type-budget: ok on TypeScript 7.0.2: hono 165246 instantiations (stress 175107 - baseline 9861), +0.0% vs 165246 recorded on 7.0.2; ceiling 198295.
type-budget: ok on TypeScript 7.0.2: trpc 20853 instantiations (stress 27485 - baseline 6632), +0.0% vs 20853 recorded on 7.0.2; ceiling 25023.
```

The budgeted number is `stress − baseline`; exit 0 when no fixture passes its ceiling — landing
exactly on it passes — and no pair measures nothing (delta ≤ 0 FAILs: "What a failure looks like").

CI runs it per TypeScript version in the `typecheck` job's matrix — 6.0, 7.0 and 7.1-beta
(`../../.github/workflows/ci.yml`): after the frozen install (TS 7.0), each non-default row swaps
the root `typescript` devDependency for an npm alias (`if: matrix.ts.spec != ''`,
`run: pnpm add -D -w "typescript@npm:typescript@${{ matrix.ts.spec }}"` — throwaway, never
committed; specs `~6.0.3`, empty = lockfile version, `7.1.0-beta`), then runs `pnpm run check`.
`pnpm run check` also runs in the `peer-floor` job (after swapping each row's `root_floor` —
hono@4.10.0, @trpc/server@11.0.0 — into the root pins) and in the non-blocking `hono-5` job,
which moves the root `hono` pin to 5.0.3 together with the package's.

## The fixtures

Each fixture is a `<name>-stress.ts` / `<name>-baseline.ts` pair measured as the stress
instantiations minus the baseline's, so the package's own growth and vendor bumps do not move the
budgeted number (ADR-0004). `fixture/tsconfig.json` paths-substitutes the `@friday-friday/*`
imports to package `src` (the budget measures source, no build step) and lets vendor imports
(`hono`, `@trpc/server`, `zod`) resolve up the tree to the root's `node_modules` through each
vendor's real `exports` map.

| fixture | stress file exercises (per its header comment, as of 2026-12-12)                                                                                                                                               | baseline twin's job                                              |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `core`  | the heaviest inference shapes core promises to handle, at the overloads' arities: 15-step `andThen` pipe, 15-tag `matchTag` both forms, 12-tuple `all`, 11-step `flow`                                         | checking core itself plus one trivial `ok(1)` call               |
| `hono`  | `respond`'s status-literal typing at a realistic route count: 25 `respond` routes over three per-concern sub-apps chained via `.route`, an `hc<typeof app>` client, per-status `res.status`/`json()` narrowing | loading the adapter and its vendor types plus one trivial route  |
| `trpc`  | a large v11 router: 26 procedures mixing `resultMiddleware` domains, `resultResolver` under `.output()`, and data-channel envelope schemas, in sub-routers merged via `t.mergeRouters`, a caller, `fromTRPC`   | loading the adapter and its vendor types plus one trivial router |

Recorded measurements and ceilings, copied from `budget.json` exactly (`measured / ceiling`, as of
2026-12-12 — no gate pins this copy to the file):

| fixture | 6.0.3           | 7.0.2           | 7.1.0-beta      |
| ------- | --------------- | --------------- | --------------- |
| `core`  | 3695 / 4434     | 3878 / 4653     | 3878 / 4653     |
| `hono`  | 165191 / 198229 | 165246 / 198295 | 165372 / 198446 |
| `trpc`  | 21108 / 25329   | 20853 / 25023   | 20979 / 25174   |

## What a failure looks like

`src/check.ts` has six typed failure branches; the five observable ones follow, all exit 1 on
stderr, captured by driving the real `check.ts` with a scratch `--budget` file (only the budget
path shown is a stand-in — the real one reads `tooling/type-budget/budget.json`), all pinned by
`test/check.test.ts`. A missing or malformed `--budget` file also exits 1 — an unhandled Node
exception (stack trace), not a typed message.

Over the ceiling — the failing fixture gets a four-line block; fixtures still under their ceiling
keep printing `ok` on stdout (captured with a scratch budget giving hono a ceiling of 12;
`recorded on test` is that scratch entry's `tsc` label):

```text
type-budget: FAIL on TypeScript 7.0.2: hono 165246 instantiations (stress 175107 - baseline 9861), +1652360.0% vs 10 recorded on test; ceiling 12.
The fixture's call sites in tooling/type-budget/fixture/hono-stress.ts now cost more than the ceiling in tooling/type-budget/budget.json.
Find the signature that regressed (tsc -p tooling/type-budget/fixture/tsconfig.hono.json --generateTrace <dir>).
If the extra cost is intended, re-measure and update `measured` and `ceiling` with a justification in the PR body (ADR-0004).
```

Measuring nothing — the stress program adds no instantiations over its baseline, so the delta
cannot price the call sites. Captured with a scratch budget pointing `core`'s `stress` at the
baseline's own config (an emptied stress file FAILs the same way, with a negative delta):

```text
type-budget: FAIL on TypeScript 7.0.2: core 0 instantiations (stress 4272 - baseline 4272), -100.0% vs 1 recorded on test; ceiling 1000000.
The pair is not measuring its call sites: the stress program adds no instantiations over its baseline.
Check the `files` of tooling/type-budget/fixture/tsconfig.baseline.json and tooling/type-budget/fixture/tsconfig.baseline.json: the stress config must name core-stress.ts and the baseline config core-baseline.ts.
```

A type error inside a fixture — tsc's exit code is the signal; tsc's full output (the error plus
its diagnostics table) follows the failure line. Captured with a temp broken fixture, the
technique of `test/check.test.ts`; a real fixture shows its own path:

```text
type-budget: `tsc -p ../../../../tmp/…/tsconfig.broken.json --extendedDiagnostics` failed (exit 1)
../../../../tmp/…/broken-stress.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.
…
```

A fixture with no recorded entry for the running version:

```text
type-budget: no ceiling recorded for fixture hono on TypeScript 7.0 (running 7.0.2) in tooling/type-budget/budget.json.
Measure hono with this script's output on 7.0.2 and add "hono" under the "7.0" entry's fixtures: measured, and ceiling = measured + 20%.
```

No entry at all for the running version:

```text
type-budget: no ceilings recorded for TypeScript 7.0 (running 7.0.2) in tooling/type-budget/budget.json.
Measure every fixture with this script's output on 7.0.2 and add a "7.0" entry: per fixture, measured, and ceiling = measured + 20%.
```

The sixth branch guards tsc exiting 0 without an `Instantiations:` line
(`type-budget: no "Instantiations:" line in tsc output for <project>`); every tsc run for this
README printed the line, even for an empty program, so it has not been observed live.

## Adding a fixture pair, or re-recording a ceiling

1. Write `fixture/<name>-stress.ts` and `fixture/<name>-baseline.ts`, headed by a comment stating
   what the stress file exercises. Nothing in a fixture runs — it only has to typecheck.
2. `fixture/tsconfig.<name>.json` extends `./tsconfig.json` with `"include": []` and
   `"files": ["<name>-stress.ts"]`; the baseline config extends that one and swaps `files` to the
   baseline (`tsconfig.hono-baseline.json`; core's pair spells it `tsconfig.baseline.json`
   extending `tsconfig.core.json`). Also list both `.ts` files in `fixture/tsconfig.json`'s
   `include` — that is the program the type-aware linter checks.
3. Add `"<name>": { "stress": "tsconfig.<name>.json", "baseline": "tsconfig.<name>-baseline.json" }`
   to `budget.json`'s `fixtures` map.
4. Run `node tooling/type-budget/src/check.ts`; it fails with one of the "no ceiling recorded"
   captures above, naming the missing entry. Record each version's `measured` from the script's
   own output; `ceiling = measured + 20%` at most — the written rule is budget.json's `$comment`,
   restated by `../../CONTRIBUTING.md` ("≤ measured + 20%") and enforced by a gate test as
   measured ≤ ceiling ≤ floor(measured × 1.2). To measure under a non-default TypeScript, make the
   CI `typecheck` job's swap locally — `pnpm add -D -w "typescript@npm:typescript@~6.0.3"` (or
   `…@7.1.0-beta`); the workflow's comment: a lockfile change, throwaway, never committed.
5. Re-recording after an intended regression is the same measurement: update both numbers and
   justify the raise in the PR body (ADR-0004) — the FAIL capture's last two lines say this.

Then `pnpm run lint` (oxlint covers the new `src`/`fixture` ts; dprint the ts and this README) and
`pnpm test` (its vitest include covers `tooling/*/test/**`).

Gate tests in `../gates/test/gates.test.ts` that fail when one of these steps is skipped or
drifts: "pnpm run check runs the type-instantiation budget" (the `check` script line moved);
"TypeScript %s has a recorded instantiation ceiling" (a CI matrix version with no budget entry);
"TypeScript %s records at least one fixture ceiling" (a version entry with an empty `fixtures`
object); "TypeScript %s fixture %s ceiling is within measured × 1.2" (a ceiling below measured or
above the cap); "type-budget fixture %s: each named tsconfig's own files names the pair's file"
(step 2's `files` drift — a config that stops naming its pair's file would measure nothing). A
fixture missing from one version's entry, or a pair that measures nothing, is caught by `check.ts`
at run time — the latter FAILs (delta ≤ 0).

## The root-pin rule

The fixtures resolve `hono`, `@trpc/server` and `zod` through the workspace root's `node_modules`,
so the root devDependencies must pin exactly the version strings the adapter packages pin. The
rule lives once in `../../CONTRIBUTING.md` ("type-instantiation budget" bullet); the gate test
"type-budget vendor %s: the root pin equals every package pin" enforces it, and the `peer-floor`
rows' `root_floor` (gate test "%s floor row swaps the root pin too") keep it true at the floors,
and the `hono-5` job moves the root `hono` pin with the package's (gate test "the hono-5 job
swaps the root hono pin with the package's, to the same version"). Without that step the
fixture program mixes two hono versions and `check` fails. Measured under hono 5.0.1
(2026-12-12) and 5.0.3 (2026-12-15), TypeScript 7.0.2: the `hono` fixture cost 165147 instantiations
both times, −0.1% against its recorded 165246.

## Known behavior

- Only ceilings are enforced: `measured` is informational — it feeds the `+x.x% vs …` in the
  ok/FAIL lines but never blocks on its own.
- TypeScript 6.0 and 7.x count differently (ADR-0004: core 3,695 on 6.0.3 vs 3,878 on 7.0.2),
  which is why `budget.json` records per major.minor.
- 6.0.3 and 7.0.2 count deterministically; 7.1.0-beta's counts move by under 1% between runs
  (trpc 20969-21126, hono 165318-165373, observed 2026-12-12 — budget.json's `$comment`), so a
  7.1 `measured` is one run's value.

This directory has no `package.json` (not a workspace), so a bare `pnpm run docs:check` does not
cover this README — run `pnpm run docs:check tooling/type-budget/README.md` after editing it.

## Further

AGENTS.md (commands) · `../../docs/adr/0004-test-and-ci-stack.md` (type matrix, budgets) ·
`test/check.test.ts` (the CLI's contract)
