# 2026-12-14 — `/*#__PURE__*/`: where it belongs, and eight that did nothing

**Status: proposed (awaiting Eric).** No behavior changes: `packages/core/dist` and
`packages/query/dist` are byte-identical. What this touches is the wording of a locked decision.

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

## What changed

The eight are gone. The 22 before `dual(...)` and `taggedError(...)` calls stay: those are calls,
and they are what lets an unused dual combinator or error factory be dropped. RFC-0001 §4 has an
errata block. CONTRIBUTING says where the comment belongs, and a gate test (`tooling/gates`) holds
the tree to the table above: it fails `pnpm test` on any annotation under `packages/*/src` that
the build would report.

## For Eric to decide

1. IDEA.md §4.5 itself is untouched. Accept the errata reading — "separate named exports,
   annotated where there is a call to annotate, so unused ones tree-shake" — or keep the literal
   wording, which means restoring eight comments that the build reports on every build.
2. The gate scans `packages/*/src`. `tooling/eslint-plugin/src` is not scanned (it carries no
   annotations today); say if it should be.
