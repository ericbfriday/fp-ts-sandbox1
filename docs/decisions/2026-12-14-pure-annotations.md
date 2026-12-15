# 2026-12-14 — `/*#__PURE__*/`: where it belongs, and eight that did nothing

**Status: accepted (2026-12-15): the errata reading.** No behavior changes: `packages/core/dist`
and `packages/query/dist` are byte-identical. What this touches is the wording of a locked
decision.

**Decision (2026-12-15).** Eric delegated the sign-off. 1. The errata reading is accepted, and
IDEA.md §4.5 carries a one-sentence errata pointing here and at RFC-0001 §4's errata block: an
annotation belongs where there is a call to annotate, so unused exports tree-shake. The eight
comments stay gone. 2. The quick gate keeps scanning `packages/*/src`: `tooling/eslint-plugin`
carries no annotations, and its build already fails on one Rolldown cannot use, as every package's
does (its `tsdown.config.ts` lists `tooling/gates/src/strict-annotations.ts`).

## The locked sentence

IDEA.md §4.5: "Combinators: pure, pipeable, **dual** (data-first and data-last via
`arguments.length`), separate named exports with `/*#__PURE__*/` so unused ones tree-shake."
RFC-0001 §4 repeats it and lists `all`, `partition` and the `/async` helpers under it.

## What was found (2026-12-12)

Eight annotations sat before function expressions, not before calls: `trySync`, `all`,
`partition` (core), `allAsync`, `mapConcurrent`, `retry`, `timeout` (core `/async`) and
`toQueryFn` (query). A pure annotation marks the call after it; before a function expression
there is no call to mark. Rolldown reported each one as `[INVALID_ANNOTATION]` on every
`pnpm run build`.

## What the build accepts, measured

Each form below was written as its own TypeScript file and built with tsdown, with
`packages/core`'s options (2026-12-14, Rolldown 1.3.2):

| accepted                                   | reported                                       |
| ------------------------------------------ | ---------------------------------------------- |
| `dual((x) => x)` — a call                  | `<T, E>(x) => x` — a generic arrow             |
| `taggedError("Forbidden")<{ … }>()`        | `async <T, E>(x) => x`                         |
| `new Widget()`                             | `async () => 1`                                |
| `core.taggedError("Conflict")()`           | `(\n  results: ReadonlyArray<unknown>\n) => …` |
| `fn?.()`                                   | `((fn) => fn)`, with or without `as T`         |
| `ns["k"]()`                                | `function f() {}` — before a declaration       |
| `(make())` — a call in parentheses         | `globalThis.createElement` — a property access |
| `(() => { … })()` — an invoked function expression |                                        |

Rolldown, Rollup and esbuild document the same limit in their own words: the annotation applies
directly before a call or a `new` expression. Only Rolldown was run.

The table is the short form. A second pass built 230 forms the same way, to write the gate's check
from what the build says instead of from the table. In one rule: a call or a `new` expression has
to start right after the annotation — through any number of parentheses, with type arguments
(`make<T>()`, `new Widget<T>()`), with the dots of a member chain on later lines, with comments in
between — and, a template tag apart, whatever follows that call is not read: `make() + 1`, `f().x`
and `(make()) as T` are accepted. Reported: a sequence (`(0, make())`, and `(make(), 0)` as well),
a template tag (`tag` followed by a template literal, and a call that tags one), a dynamic
`import(…)`, every operator or statement in front of the call (`void`, `await`, `typeof`,
`delete`, `yield`, `return`, `if (…)`), and an array or object literal that is not called.

## What changed

The eight are gone. The 22 before `dual(...)` and `taggedError(...)` calls stay, and they do work.
Bundled as this repo builds, once per consumer export, the package with them gives 1,621 bytes to
a consumer of `ok`, 4,009 to one of `mapErr`, 358 to one of `NotFound` and 4,968 to one of
`mapAsync`; with every annotation stripped from the built files the same bundles are 2,039, 4,440,
571 and 5,370 bytes, because seven unused factory calls stay behind as bare statements
(`resultQueryOptions`, whose module carries none, is 960 bytes either way; Rolldown 1.3.2,
2026-12-14). RFC-0001 §4 has an errata block. CONTRIBUTING says where the comment belongs, and a
gate test (`tooling/gates`) reads the code after every annotation under `packages/*/src`: `pnpm
test` fails unless a call or a `new` expression starts there. On the sources before this change
— 30 annotations and two mentions of the comment in prose — it reports the eight and nothing
else.

It agrees with the build on 221 of the 230 forms. The nine it does not are pinned by a test of
their own. A string, template literal, number or regex literal as the callee, and a function
expression written without its parentheses, are accepted by the build and reported by the gate.
`((make()) as T, 0)`, a sequence whose comma hides behind a cast, is the reverse. So is an
annotation that follows a regex literal with an apostrophe in it: `stripComments` reads the
apostrophe as the start of a string and blanks what follows, so the gate does not see the
annotation. One such regex is in the tree today (`packages/db/src/index.ts`), above no
annotation.

Since the same day the build refuses one as well. Every `tsdown.config.ts` lists a plugin,
`tooling/gates/src/strict-annotations.ts`, that turns Rolldown's `INVALID_ANNOTATION` warning into a
failed build: Rolldown's own verdict, with the file and the line, and no reading of the source.
Measured with it in place: `pnpm run build` exits 0 and prints none; with the `trySync` annotation
put back, the core build fails at `packages/core/src/index.ts:407:32`; with a misplaced annotation
below the regex literal with an apostrophe in `packages/db/src/index.ts`, the db build fails at
that line while the quicker check passes it. The nine differences above are the quicker check's;
the build has none of them.

## Decided (was: for Eric to decide)

1. IDEA.md §4.5 itself is untouched. Accept the errata reading — "separate named exports,
   annotated where there is a call to annotate, so unused ones tree-shake" — or keep the literal
   wording, which means restoring eight comments that the build reports on every build.
2. The gate scans `packages/*/src`. `tooling/eslint-plugin/src` is not scanned (it carries no
   annotations today); say if it should be.
