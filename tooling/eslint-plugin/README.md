# @friday-friday/eslint-plugin

Three type-aware ESLint rules and one scope-aware rule that make the suite's discipline
mechanical: TypeScript does not force a `Result` to be consumed, a `try` can silently
swallow a Next.js redirect, `instanceof` cannot recognize a tagged error across module
copies, and a fixed tag's factory can be built without the props its vocabulary requires —
this plugin flags all four (`must-use-result`, `no-try-around-redirect`,
`no-instanceof-tagged-error`, `no-inferred-required-error-props`, ADR-0003). Enforced repo-wide by `pnpm run lint`;
publish-ready, not on npm.

<!-- llms - `@friday-friday/eslint-plugin` — `must-use-result`, `no-try-around-redirect`, `no-instanceof-tagged-error`, `no-inferred-required-error-props` (enforced repo-wide; publish-ready, not yet published: peers `eslint ^10.15.0`, `typescript-eslint ^8.72.2`; three rules are type-aware, `no-try-around-redirect` reads imports and scope only). -->

## Try it

```ts
import { err, NotFound, ok, type Result } from "@friday-friday/core"

type User = { id: string; name: string }
const users: Record<string, User> = { u1: { id: "u1", name: "Ada" } }

function findUser(id: string): Result<User, NotFound> {
  const user = users[id]
  return user ? ok(user) : err(NotFound({ id }))
}

findUser("u2") // flagged — the Result (Ok or Err) is dropped, and TypeScript is silent

const found = findUser("u1") // found: Result<User, NotFound>
if (!found.ok) {
  console.error(found.error._tag) // Err first: "NotFound"
} else {
  console.log(found.value.name) // "Ada"
}
```

The `ts` blocks below are typechecked as one module by `pnpm run docs:check`, so each
import appears once, at first use, and later blocks reuse earlier declarations
(`findUser`, `loadUser`), not only imports.

## Install

Not published. The plugin lives at `tooling/eslint-plugin`, is consumed as a workspace
package, and publishing waits on the maintainer's explicit go-ahead (AGENTS.md). Today
`pnpm run lint` applies it to `packages/*/src` and `examples/*/src`; `pnpm run size`
budgets its `dist` at 6 kB (measured 2.5 kB), and `pnpm run pack:check` keeps its packed
manifest publish-clean without ever publishing. Peer ranges: the
Compatibility table below.

## Configure

Flat config, mirroring the repo's own `tooling/eslint-plugin/eslint.config.js` (which
imports `./src/index.ts` directly; the package specifier here resolves through the
manifest to `dist/index.js`, so `pnpm run build` must have run):

```js
import friday from "@friday-friday/eslint-plugin"
import tseslint from "typescript-eslint"

export default [
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      // Type-aware: projectService infers the program from the nearest tsconfig,
      // anchored at tsconfigRootDir.
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    plugins: { "@friday-friday": friday },
    rules: {
      "@friday-friday/must-use-result": "error",
      "@friday-friday/no-try-around-redirect": "error",
      "@friday-friday/no-instanceof-tagged-error": "error",
      "@friday-friday/no-inferred-required-error-props": "error"
    }
  }
]
```

- Three of the rules — `must-use-result`, `no-instanceof-tagged-error`,
  `no-inferred-required-error-props` — read types through `parserServices`, and without a
  program they silently report nothing (`services()` in `src/index.ts` returns `undefined`),
  which is why `parserOptions` must not be dropped. `no-try-around-redirect` needs only the
  import and the scope and reports with no program at all (`test/no-program.test.ts` pins
  all four behaviors).
- The TypeScript the linter loads is not your build's TypeScript: typescript-eslint 8.72
  needs the classic compiler API (`typescript >=4.8.4 <6.1.0`; TS 7 has none — ADR-0003
  POC). This repo pins `typescript ~6.0.3` in the plugin's devDependencies, so lint runs
  type-aware on TS 6.0.3 while the workspace compiles on TS 7.

## Rules

### `must-use-result`

> Flags discarded `Result`/`AsyncResult` expressions, including un-awaited promises of a
> Result — TypeScript does not force consumption.

An un-awaited `Promise<Result>` drops the Err branch silently (ADR-0003 Notes, #105):

```ts
import { type AsyncResult } from "@friday-friday/core"

async function loadUser(id: string): AsyncResult<User, NotFound> {
  return findUser(id)
}

loadUser("u2") // flagged — an un-awaited promise of a Result
```

```ts
const user = await loadUser("u1") // user: Result<User, NotFound>
if (!user.ok) {
  console.error(user.error._tag) // "NotFound"
} else {
  console.log(user.value.id) // "u1"
}
```

```text
A Result was discarded. Handle both branches (match/matchTag), unwrap explicitly (unwrapOr), or return it.
```

It sees through optional calls (`svc?.save()`) and short-circuits (`flag && save()`); a
bare `await loadUser("u2")` statement is flagged too — awaiting without consuming is still
a discard. It honors `void expr` (the explicit discard), a returned promise, an
awaited-and-used value, and `console.log(ok(1))`. A Result assigned to a variable nobody
reads is out of scope, and a floating promise of a non-Result is `no-floating-promises`'
job. No type information, no reports.

### `no-try-around-redirect`

> `redirect()`/`notFound()`/`forbidden()`/`unauthorized()` (and the suite's
> `orNotFound`/`orForbidden`/`orRedirect`) inside a `try` whose catch swallows — they throw
> Next.js control-flow sentinels.

A sentinel is control flow (GLOSSARY), not a failure: catching it means the navigation
silently never happens (DEVELOPER.md philosophy 5, report §5.1). Named, aliased and
namespace imports from `next/navigation` and `@friday-friday/next` all count — as does
`permanentRedirect`, which the description above omits but the rule's sentinel table has:

```ts
import { orNotFound } from "@friday-friday/next"

function loadProfile(id: string) {
  try {
    // flagged — orNotFound() throws a control-flow sentinel; this catch swallows it
    return orNotFound(findUser(id))
  } catch (e) {
    console.error(e)
  }
}
```

Start the catch with the remedy — Next's `unstable_rethrow(e)`, the suite's
cause-chain-walking `nextRethrow(e)`, or plain `throw e`:

```ts
import { nextRethrow } from "@friday-friday/next"

function loadProfileSafely(id: string) {
  try {
    return orNotFound(findUser(id))
  } catch (e) {
    nextRethrow(e) // let the sentinel out first, then handle real failures
    console.error(e)
  }
}
```

```text
'orNotFound()' throws a Next.js control-flow sentinel that this catch swallows. Call it outside the try, or start the catch with unstable_rethrow(e) / nextRethrow(e) (or throw e).
```

Not flagged: a `try`/`finally` without a catch (nothing swallows), the sentinel in the
finalizer or the catch body, any function body inside the `try` — defined, even called,
there: the rule reads it as running later, outside the try — and a local `redirect` that
is not an import from those two modules. The remedy must sit on a top-level statement
before anything that can exit the catch — guarded by an `if`, after an early `return`, or
called on a different value, it still reports.

### `no-instanceof-tagged-error`

> `instanceof` fails across duplicate module copies — tagged errors are plain data; use the
> factory's structural `.is()` guard.

Tagged errors are plain objects with a `_tag` (RFC-0001 §2); `instanceof` breaks when two
module copies each produce the "same" error — the trap Better Auth and TanStack Form both
document (DEVELOPER.md philosophy 2). An error factory carries the structural guard:

```ts
function isMissing(e: unknown): boolean {
  return e instanceof NotFound // flagged — an error factory, not a class
}
```

```ts
function missingMessage(e: unknown): string {
  return NotFound.is(e) ? `no such ${e.resource ?? "resource"}` : "unexpected failure"
}
```

```text
Tagged errors are plain data — `instanceof` fails across duplicate module copies. Use the factory's structural `.is()` guard instead.
```

The checker decides, not the syntax: `Errors.NotFound`, an alias, any right-hand side whose
type is an `ErrorFactory` reports. Real `Error` classes stay legitimate — `e instanceof
Error` is valid, and so is `e instanceof Panic` as far as this rule goes; the repo itself
still bans `instanceof Panic` — recognise a defect with `isPanic`, because a second copy of
core fails `instanceof` (DEVELOPER.md boundary rules, ADR-0006). It also follows a factory
through a union or intersection member, a type alias, an interface base type (at most four
`extends` hops), a type parameter's constraint, and a barrel re-export across files. Two limits,
each pinned by a test: an interface chain deeper than four hops is not followed, and an
indexed-access type spelled on a value (`E2['NotFound']` without `typeof`) is a type error that
resolves to `any` — write `typeof E2['NotFound']`.

### `no-inferred-required-error-props`

> Flags a `taggedError(<tag>)()` built with no props type when the factory's props still
> require one — TypeScript cannot reject that call.

```ts
import { taggedError } from "@friday-friday/core"

const Invalid = taggedError("ValidationFailure")() // flagged — the build call itself
```

```ts
const Validation = taggedError("ValidationFailure")<{
  issues: ReadonlyArray<{ message: string; path: ReadonlyArray<string | number> }>
}>()

Validation({ issues: [{ message: "required", path: ["name"] }] })
```

```text
This factory was built with no props type, and the inferred props still require issues (ADR-0005). Write the props type explicitly: taggedError("<tag>")<{ ... }>().
```

Why a rule when the types already fail: core's fixed-tag overload swaps an omitted or empty
props type for the tag's required props (RFC-0001 §2, #123), so the factory built above
rejects `{}` — but only one call later, as `Property 'issues' is missing`. This rule puts
the diagnosis on the build, with the remedy. Both the tag and the required prop come from
the checker — no hand list. A union tag that includes `ValidationFailure` counts too, and
aliased or namespace imports of `taggedError` are recognized. Not flagged: a fixed tag
without required props (`taggedError("Unauthenticated")()`), an app tag
(`taggedError("PaymentDeclined")()`), an explicit props type, a bare `taggedError(tag)` that
is not a factory yet, and a same-named import from another module. Limits: it sees only
imports of core's builder (a re-aliased `const te = taggedError` is invisible), treats any
explicit type argument as the fix — including `<any>` — and cannot see a fixed tag passed
through a generic wrapper (docs/decisions/2026-12-12-required-props-fixed-tags.md).

## Compatibility

| what                          | value                                                                      | source                   |
| ----------------------------- | -------------------------------------------------------------------------- | ------------------------ |
| `eslint` (peer)               | `^10.15.0`                                                                 | `package.json`           |
| `typescript-eslint` (peer)    | `^8.72.2`                                                                  | `package.json`           |
| `typescript` the parser loads | `>=4.8.4 <6.1.0` (typescript-eslint 8.72 peer; TS 7 unsupported, ADR-0003) | typescript-eslint        |
| `typescript` pinned here      | `~6.0.3` (devDependency, for the lint-time program)                        | `package.json`           |
| Node                          | `>=24`                                                                     | `package.json` `engines` |

## When not to use this

- Type-awareness costs lint time: every matched file goes through `projectService` and a
  TypeScript program (the plugin's own RuleTester allows 30 s for the first cold program).
  Keep `files` narrow, as the repo config does.
- Four rules, nothing else. Oxlint (type-aware, ADR-0003) owns every other check and runs
  alongside; directives differ per tool — `// eslint-disable-next-line
  @friday-friday/must-use-result -- reason` for these, `// oxlint-disable-next-line …` for
  Oxlint's. ESLint does not read `oxlint-` directives, and an unused disable is an error
  (`reportUnusedDisableDirectives`); oxlint silently ignores an id it does not know.
- Limits: `must-use-result` nudges consumption, it is not a totality proof;
  `no-try-around-redirect` models exiting statements, not calls that might throw, so a
  catch whose earlier statement might throw is assumed safe; `no-instanceof-tagged-error`
  bans the broken guard but does not force you to handle a tag you match with `.is()`;
  `no-inferred-required-error-props` reads only imports of core's `taggedError`.
- Each rule is `recommended: false` — no presets, wired explicitly.

## Traps absorbed

- TypeScript silent on a discarded `Result` → `must-use-result` (DEVELOPER.md philosophy 8, ADR-0003 Notes).
- Next.js sentinels are control flow; triage rethrows them first → `no-try-around-redirect` (DEVELOPER.md philosophy 5, report §5.1).
- `instanceof` on tagged errors fails across duplicate module copies → `no-instanceof-tagged-error` (DEVELOPER.md philosophy 2, RFC-0001 §2).
- A fixed tag's factory compiles without the props its vocabulary requires → `no-inferred-required-error-props` (ADR-0005, #123).

## Further

GLOSSARY.md (Result, tagged error, sentinel, defect) · docs/adr/0003-linter-strategy.md ·
DEVELOPER.md ("Lint directives") · docs/spec/rfc-0001-core.md §2 (the fixed vocabulary) ·
docs/decisions/2026-12-12-required-props-fixed-tags.md (the fourth rule) ·
`packages/next` (`orNotFound`/`nextRethrow`) · `test/rules.test.ts` (the flagged/clean
pairs above are its RuleTester cases) and `test/no-program.test.ts` (the no-`parserOptions`
behavior) · AGENTS.md ("Never publish to npm without Eric's explicit say-so").
