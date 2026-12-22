# tooling/codemods

`neverthrow-imports.mjs` rewrites neverthrow imports to `@friday-friday/core` and flags, with
`// REVIEW(neverthrow):` comments, every line a human still has to migrate. It is the honest part of
a migration: it does the mechanical half (imports) and refuses to guess at the rest. Internal tool —
a plain `.mjs` script, not a workspace package, never packed or shipped (#44 decisions 3 and 8,
`docs/decisions/2026-11-19-tooling-not-shipped.md`; #107). The script's header comment is the spec;
this README is the contributor-facing version.

## Use it

```sh
node tooling/codemods/neverthrow-imports.mjs [--write] <files...>
```

Without `--write` it only prints what it would do. Only files that import `"neverthrow"` are
touched; every other file passes through with zero flags. Exit code is 0 unless the usage is wrong
(no files given → exit 1 and a usage line).

## What it rewrites

Each `import { … } from "neverthrow"` (and `import type`) whose names have a 1:1 core equivalent:

| neverthrow            | core          | note                                                            |
| --------------------- | ------------- | --------------------------------------------------------------- |
| `ok`, `err`           | `ok`, `err`   | value imports                                                   |
| `okAsync`, `errAsync` | `ok`, `err`   | renamed; call sites flagged (core's `ok`/`err` are synchronous) |
| `Ok`, `Err`, `Result` | same names    | imported type-only — core exports them as types                 |
| `ResultAsync`         | `AsyncResult` | type-only; the identifier is renamed through the file body too  |

Duplicates are merged (`ok, okAsync` → one `ok`), a value import wins over a type-only duplicate of
the same binding, and every name it cannot map stays imported from `"neverthrow"` — nothing
disappears silently. Anything the specifier parser cannot understand (odd syntax) leaves the whole
declaration untouched rather than guessing.

## What it deliberately does not do

It does not rewrite method chains. neverthrow is method-based (`r.map(f).andThen(g)`); core is
function-based (`pipe(r, map(f), andThen(g))` or `andThen(map(r, f), g)`). Every method call,
static helper and leftover use stays exactly where it is, with a `// REVIEW(neverthrow):` comment
above it — until those lines are migrated by hand they do not compile against core. Matching is
textual (no type information): `.map(` on an array in a file that imports neverthrow is flagged too
(the hint says "ignore if this is an array").

## Worked example

Before (a scratch file, shown verbatim):

<!-- dprint-ignore -->

```ts ignore
import { err, ok, okAsync, ResultAsync, type Result, fromThrowable } from "neverthrow"

type User = { id: string; name: string }

export const parse = fromThrowable(JSON.parse, () => "bad json" as const)

export function findUser(id: string): ResultAsync<User, "not-found"> {
  if (id === "") return ResultAsync.fromPromise(Promise.reject(new Error("x")), () => "not-found" as const)
  return okAsync({ id, name: "ada" })
}

export function check(r: Result<number, string>): string {
  if (r.isOk()) return "ok"
  return r
    .map((n) => n + 1)
    .match(
      (n) => String(n),
      (e) => e
    )
}

export const base = err("boom")
export const one = ok(1)
```

(The fence above is marked `ignore` because its `before` side imports neverthrow, which is not a
dependency of this repo, and its `after` side below keeps neverthrow method calls until they are
migrated by hand — neither would typecheck here.)

Dry run — real output:

```text
$ node tooling/codemods/neverthrow-imports.mjs tooling/codemods/node_modules/.readme-scratch/input.ts
would rewrite tooling/codemods/node_modules/.readme-scratch/input.ts
  tooling/codemods/node_modules/.readme-scratch/input.ts:7: REVIEW `fromThrowable` is still imported from neverthrow
  tooling/codemods/node_modules/.readme-scratch/input.ts:11: REVIEW AsyncResult.fromPromise: → `tryAsync` (core/async)
  tooling/codemods/node_modules/.readme-scratch/input.ts:13: REVIEW okAsync(…) is now core's synchronous `ok`; wrap in Promise.resolve(…) where an AsyncResult is expected
  tooling/codemods/node_modules/.readme-scratch/input.ts:18: REVIEW .isOk(): `r.isOk()` → `r.ok`
  tooling/codemods/node_modules/.readme-scratch/input.ts:21: REVIEW .map(): `r.map(f)` → `map(r, f)` (core); ignore if this is an array
  tooling/codemods/node_modules/.readme-scratch/input.ts:23: REVIEW .match(): `r.match(onOk, onErr)` → `match(r, { ok: onOk, err: onErr })`
1 file(s) would be rewritten; 6 line(s) flagged for REVIEW.
```

`--write` prints the same flags with `rewrote` instead of `would rewrite` and rewrites the file in
place. After (verbatim):

<!-- dprint-ignore -->

```ts ignore
import { err, ok, type AsyncResult, type Result } from "@friday-friday/core"
import { fromThrowable } from "neverthrow"

type User = { id: string; name: string }

// REVIEW(neverthrow): `fromThrowable` is still imported from neverthrow
export const parse = fromThrowable(JSON.parse, () => "bad json" as const)

export function findUser(id: string): AsyncResult<User, "not-found"> {
  // REVIEW(neverthrow): AsyncResult.fromPromise: → `tryAsync` (core/async)
  if (id === "") return AsyncResult.fromPromise(Promise.reject(new Error("x")), () => "not-found" as const)
  // REVIEW(neverthrow): okAsync(…) is now core's synchronous `ok`; wrap in Promise.resolve(…) where an AsyncResult is expected
  return ok({ id, name: "ada" })
}

export function check(r: Result<number, string>): string {
  // REVIEW(neverthrow): .isOk(): `r.isOk()` → `r.ok`
  if (r.isOk()) return "ok"
  return r
    // REVIEW(neverthrow): .map(): `r.map(f)` → `map(r, f)` (core); ignore if this is an array
    .map((n) => n + 1)
    // REVIEW(neverthrow): .match(): `r.match(onOk, onErr)` → `match(r, { ok: onOk, err: onErr })`
    .match(
      (n) => String(n),
      (e) => e
    )
}

export const base = err("boom")
export const one = ok(1)
```

The run is idempotent: re-running on the rewritten file prints
`0 file(s) rewritten; 0 line(s) flagged for REVIEW.` and changes nothing.

## The REVIEW convention

Each flag is `file:line: hint` on stdout (the line number is the flagged code line's number in the
rewritten file), plus the `// REVIEW(neverthrow): …` comment above the line in the file. What the
hint asks of you, by kind:

| flag kind                           | example hint                                                              | what you must do                                                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| method call                         | `` .isOk(): `r.isOk()` → `r.ok` ``                                        | rewrite per the hint (`.mapErr(f)` → `mapErr(r, f)`, `.match(...)` → `match(r, { ok, err })`, `.andThen(f)` → `andThen(r, f)` with `andThenAsync` for async steps, `.unwrapOr(d)` → `unwrapOr(r, d)`, `.andTee` → `tap`, `.orTee` → `tapErr`) |
| static helper                       | ``Result.combine: → `all([...])` (core)``                                 | rewrite per the hint (`fromThrowable` → `trySync(fn, { catch })`, `fromPromise`/`fromAsyncThrowable` → `tryAsync`, `fromSafePromise` → `promise.then(ok)`, `combineWithAllErrors` → `partition` and decide error reporting)                   |
| name still imported from neverthrow | `` `fromThrowable` is still imported from neverthrow ``                   | migrate the uses to the core equivalent, then delete the neverthrow import line                                                                                                                                                               |
| renamed async constructor           | ``okAsync(…) is now core's synchronous `ok`; wrap in Promise.resolve(…)`` | wrap where an `AsyncResult` is expected, or restructure                                                                                                                                                                                       |
| aliased async constructor           | `oa(…) is now synchronous; …` (for `okAsync as oa`)                       | same — the alias keeps its local name, its call sites are flagged                                                                                                                                                                             |
| default/namespace import            | `default/namespace import of neverthrow: migrate by hand`                 | rewrite the import by hand; the declaration itself is left alone                                                                                                                                                                              |

Hints with no 1:1 answer say so: `.andThrough` has no core equivalent (`andThen` + `map` back to the
value), `_unsafeUnwrap`/`_unsafeUnwrapErr` have none (branch on `r.ok`), `safeUnwrap` maps to
core/gen. The codemod never removes a REVIEW comment — once you have migrated the line, delete the
comment yourself; until then re-runs skip already-flagged lines instead of stacking duplicates.

## Limits

- Textual matching, no type information: any `.map(`, `.match(` etc. in a neverthrow-importing file
  is flagged, including on arrays and plain objects.
- A file without a neverthrow import is never touched or scanned, so its array `.map(` calls are
  not flagged.
- `import "neverthrow"` (side-effect only) passes through unflagged — there is nothing to map and
  the script does not guess.
- `import nt, { ok } from "neverthrow"` (default plus named) keeps its declaration and gets one
  hand-migration flag.
- Only whole-file rewrites: run it on a clean tree (or commit first) so `--write` is reviewable in
  a diff.

## Pinned by tests

`test/codemod.test.ts` (runs in `pnpm test`) holds the exact output of the realistic fixture above,
idempotence, the duplicate-merge and type-only rules, alias and namespace-import flagging, the
no-touch rule for files without a neverthrow import, and a real `tsc` run proving that an
imports-only migration (imports rewritten, method-free code) typechecks against
`@friday-friday/core`.

This directory has no `package.json`, so a bare `pnpm run docs:check` does not cover this README —
after editing it, run `pnpm run docs:check tooling/codemods/README.md` explicitly (the `ignore`
fences above are skipped by design; the reason is stated under the first one).
