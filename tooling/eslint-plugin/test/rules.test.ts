import plugin from "@friday-friday/eslint-plugin"
import { RuleTester } from "eslint"
import { join } from "node:path"
import tseslint from "typescript-eslint"
import { describe, it, vi } from "vitest"

// Type-aware rules need the parser + a project. projectService picks the nearest tsconfig
// (tooling/eslint-plugin/tsconfig.json), whose imports resolve the workspace core package.
// Wire eslint's RuleTester into vitest's runner (registers one test per valid/invalid case).
// The first type-aware case builds the TypeScript program through projectService, which
// takes several seconds on a cold or loaded machine; the 5 s default made it flaky.
vi.setConfig({ testTimeout: 30_000 })

RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

// eslint v10 RuleTester takes a flat config object; the plugin is registered under its
// meta.name so rules are addressed as `@friday-friday/<rule>`.
type RuleDef = NonNullable<Parameters<RuleTester["run"]>[1]>

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- plugin internal rules map retyped to the RuleTester def
const pluginRules = plugin.rules as unknown as Record<string, RuleDef>

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {
      projectService: { allowDefaultProject: ["*.ts"] },
      // The plugin's directory, derived from this file's — never a string replace on the path:
      // a checkout under any directory with `/test` in its name (a worktree like
      // `.../test_doc-snippets-gate/`) would cut the root short and the rules would see no types.
      tsconfigRootDir: join(import.meta.dirname, "..")
    }
  },
  plugins: { "@friday-friday": { rules: pluginRules } }
})

describe("must-use-result", () => {
  const saveHeader = "import type { Result } from '@friday-friday/core'\n" +
    "declare function save(): Result<number, string>\n" +
    "declare const svc: { save(): Result<number, string> } | undefined\n" +
    "declare const flag: boolean\n"
  // #105: un-awaited promises of a Result, spelled without the `AsyncResult` alias.
  const loadHeader = "import type { Result } from '@friday-friday/core'\n" +
    "declare function load(): Promise<Result<number, string>>\n" +
    "declare function count(): Promise<number>\n" +
    "declare const repo: { load(): Promise<Result<number, string>> } | undefined\n" +
    "declare const thenable: PromiseLike<Result<number, string>>\n"

  ruleTester.run("must-use-result", pluginRules["must-use-result"]!, {
    valid: [
      // #105: an explicit discard, an awaited-and-used value, a returned promise, and a promise of
      // a non-Result (no-floating-promises' job, not this rule's) all stay valid.
      { name: "void load()", code: loadHeader + "void load()" },
      { name: "awaited and used", code: loadHeader + "async function f() { const r = await load(); return r.ok }" },
      { name: "returned promise", code: loadHeader + "function f() { return load() }" },
      { name: "Promise<number> is not a Result", code: loadHeader + "count()" },
      "import { ok } from '@friday-friday/core'; const r = ok(1); r.ok",
      "import { ok } from '@friday-friday/core'; const r = ok(1); if (r.ok) console.log(r.value)",
      "import { ok } from '@friday-friday/core'; export const r = ok(1)",
      "import { ok } from '@friday-friday/core'; console.log(ok(1))",
      "import { ok } from '@friday-friday/core'; const x: unknown = ok(1)",
      "notAResult(1)",
      // `void` is the explicit discard.
      { name: "explicit discard void save()", code: saveHeader + "void save()" }
    ],
    invalid: [
      {
        code: "import { ok } from '@friday-friday/core'; ok(1)",
        errors: [{ messageId: "mustUse" }]
      },
      {
        code: "import { err } from '@friday-friday/core'; err(new Error('x'))",
        errors: [{ messageId: "mustUse" }]
      },
      {
        code: "import { ok } from '@friday-friday/core'; async function f() { await Promise.resolve(ok(1)) } f()",
        errors: [{ messageId: "mustUse" }]
      },
      // Optional call: the statement is a ChainExpression typed `Result | undefined`.
      { name: "optional call svc?.save()", code: saveHeader + "svc?.save()", errors: [{ messageId: "mustUse" }] },
      // Short-circuit: the statement is a LogicalExpression typed `false | Result`.
      { name: "short-circuit flag && save()", code: saveHeader + "flag && save()", errors: [{ messageId: "mustUse" }] },
      // #105: un-awaited Promise<Result> without the AsyncResult alias.
      { name: "un-awaited Promise<Result>", code: loadHeader + "load()", errors: [{ messageId: "mustUse" }] },
      {
        name: "un-awaited async function returning a Result",
        code: "import { ok } from '@friday-friday/core'\nasync function f() { return ok(1) }\nf()",
        errors: [{ messageId: "mustUse" }]
      },
      {
        name: "optional call repo?.load() typed Promise<Result> | undefined",
        code: loadHeader + "repo?.load()",
        errors: [{ messageId: "mustUse" }]
      },
      {
        name: "PromiseLike<Result> in a short-circuit",
        code: loadHeader + "declare const flag: boolean\nflag && thenable",
        errors: [{ messageId: "mustUse" }]
      },
      {
        name: "short-circuit svc === undefined || svc.save()",
        code: saveHeader + "svc === undefined || svc.save()",
        errors: [{ messageId: "mustUse" }]
      }
    ]
  })
})

describe("no-try-around-redirect", () => {
  const nav = "import { redirect, notFound, unstable_rethrow } from 'next/navigation'\n"
  const err = (n = 1): Array<{ messageId: string }> => Array.from({ length: n }, () => ({ messageId: "noTryAround" }))

  ruleTester.run("no-try-around-redirect", pluginRules["no-try-around-redirect"]!, {
    valid: [
      "import { redirect } from 'next/navigation'; function f() { redirect('/x') }",
      "import { redirect } from 'next/navigation'; function f() { try { risky() } catch (e) { redirect('/x') } }",
      "import { redirect, unstable_rethrow } from 'next/navigation'; function f() { try { risky(); redirect('/x') } catch (e) { unstable_rethrow(e) } }",
      "import { notFound } from 'next/navigation'; function f() { if (!x) notFound() }",
      "function f() { try { other() } catch (e) { console.log(e) } }",
      // No catch clause: nothing swallows the sentinel.
      {
        name: "try/finally without catch",
        code: nav + "function f() { try { redirect('/x') } finally { cleanup() } }"
      },
      // The finalizer runs after the catch; this try cannot catch what it throws.
      { name: "redirect inside finally", code: nav + "function f() { try { risky() } finally { redirect('/x') } }" },
      {
        name: "redirect inside finally after a swallowing catch",
        code: nav + "function f() { try { risky() } catch (e) { console.log(e) } finally { redirect('/x') } }"
      },
      // The documented remedy, first or after side-effect-only statements.
      {
        name: "unstable_rethrow(e) then mapping",
        code: nav + "function f() { try { redirect('/x') } catch (e) { unstable_rethrow(e); console.log(e) } }"
      },
      {
        name: "aliased unstable_rethrow import",
        code: "import { redirect, unstable_rethrow as rethrowNext } from 'next/navigation'\n" +
          "function f() { try { redirect('/x') } catch (e) { rethrowNext(e); console.log(e) } }"
      },
      {
        name: "namespace-imported unstable_rethrow",
        code: "import * as nav from 'next/navigation'\n" +
          "function f() { try { nav.redirect('/x') } catch (e) { nav.unstable_rethrow(e); console.log(e) } }"
      },
      {
        name: "suite rethrow helper nextRethrow",
        code: nav + "import { nextRethrow } from '@friday-friday/next'\n" +
          "function f() { try { redirect('/x') } catch (e) { nextRethrow(e); console.log(e) } }"
      },
      {
        name: "aliased suite rethrow helper",
        code: nav + "import { nextRethrow as rethrow } from '@friday-friday/next'\n" +
          "function f() { try { redirect('/x') } catch (e) { rethrow(e); console.log(e) } }"
      },
      // ADR-0003's escape hatch: rethrow the caught value.
      { name: "catch (e) { throw e }", code: nav + "function f() { try { redirect('/x') } catch (e) { throw e } }" },
      {
        name: "log, then throw e",
        code: nav + "function f() { try { redirect('/x') } catch (e) { console.error(e); throw e } }"
      },
      // A function defined in the try runs later, outside it.
      {
        name: "callback defined in the try but not called there",
        code: nav + "function f() { try { const cb = () => redirect('/x'); return cb } catch (e) { console.log(e) } }"
      },
      {
        name: "function declaration inside the try",
        code: nav + "function f() { try { function go() { notFound() } return go } catch (e) { console.log(e) } }"
      },
      // Only imports from next/navigation (or the suite) are sentinels.
      {
        name: "parameter that shadows the sentinel name",
        code: "function f(redirect: (to: string) => void) { try { redirect('/x') } catch (e) { console.log(e) } }"
      },
      {
        name: "same name imported from another module",
        code:
          "import { redirect } from './router'\nfunction f() { try { redirect('/x') } catch (e) { console.log(e) } }"
      },
      {
        name: "inner try rethrows to an outer try/finally",
        code: nav + "function f() { try { try { redirect('/x') } catch (e) { throw e } } finally { cleanup() } }"
      }
    ],
    invalid: [
      {
        code:
          "import { redirect } from 'next/navigation'; function f() { try { risky(); redirect('/x') } catch (e) { console.log(e) } }",
        errors: err()
      },
      {
        code:
          "import { notFound } from 'next/navigation'; function f() { try { notFound() } catch (e) { console.log(e) } }",
        errors: err()
      },
      {
        name: "aliased sentinel import",
        code:
          "import { redirect as go } from 'next/navigation'\nfunction f() { try { go('/x') } catch (e) { console.log(e) } }",
        errors: err()
      },
      {
        name: "namespace-imported sentinel nav.redirect()",
        code:
          "import * as nav from 'next/navigation'\nfunction f() { try { nav.redirect('/x') } catch (e) { console.log(e) } }",
        errors: err()
      },
      {
        name: "suite loaders orNotFound / orForbidden / orRedirect",
        code: "import { orNotFound, orForbidden, orRedirect } from '@friday-friday/next'\ndeclare const r: any\n" +
          "function f() { try { orNotFound(r); orForbidden(r); orRedirect(r, '/login') } catch (e) { console.log(e) } }",
        errors: [
          { messageId: "noTryAround", data: { name: "orNotFound" } },
          { messageId: "noTryAround", data: { name: "orForbidden" } },
          { messageId: "noTryAround", data: { name: "orRedirect" } }
        ]
      },
      {
        name: "namespace-imported suite loader",
        code: "import * as fl from '@friday-friday/next'\ndeclare const r: any\n" +
          "function f() { try { return fl.orNotFound(r) } catch (e) { console.log(e) } }",
        errors: err()
      },
      {
        name: "remedy only on one branch",
        code: nav +
          "function f() { try { notFound() } catch (e) { if (Math.random() > 2) { unstable_rethrow(e) } return 1 } }",
        errors: err()
      },
      {
        name: "early return before the remedy",
        code: nav + "function f(x: boolean) { try { notFound() } catch (e) { if (x) return 1; unstable_rethrow(e) } }",
        errors: err()
      },
      {
        name: "remedy called on a different value",
        code: nav +
          "declare const other: unknown\nfunction f() { try { redirect('/x') } catch (e) { unstable_rethrow(other) } }",
        errors: err()
      },
      {
        name: "wrapping throw loses the sentinel",
        code: nav + "function f() { try { redirect('/x') } catch (e) { throw new Error('wrapped', { cause: e }) } }",
        errors: err()
      },
      {
        name: "optional catch binding",
        code: nav + "function f() { try { redirect('/x') } catch { console.log('x') } }",
        errors: err()
      },
      {
        name: "every sentinel call is reported",
        code: nav + "function f(x: boolean) { try { if (x) redirect('/a'); notFound() } catch (e) { console.log(e) } }",
        errors: err(2)
      },
      {
        name: "after an await in the same try",
        code: nav + "async function f() { try { await save(); redirect('/x') } catch (e) { console.log(e) } }",
        errors: err()
      },
      {
        name: "inner try rethrows into an outer try that swallows",
        code: nav +
          "function f() { try { try { redirect('/x') } catch (e) { throw e } } catch (e) { console.log(e) } }",
        errors: err()
      },
      {
        name: "nested swallowing tries report once",
        code: nav +
          "function f() { try { try { redirect('/x') } catch (e) { console.log(e) } } catch (e) { console.log(e) } }",
        errors: err()
      }
    ]
  })
})

describe("no-instanceof-tagged-error", () => {
  const header =
    "import { taggedError, ok, Panic } from '@friday-friday/core'\nconst NotFound = taggedError('NotFound')<{ id?: string }>()\n"

  ruleTester.run("no-instanceof-tagged-error", pluginRules["no-instanceof-tagged-error"]!, {
    valid: [
      // Real Error classes are legitimate instanceof targets.
      "function f(e: unknown) { return e instanceof Error }",
      header + "function f(e: unknown) { return e instanceof Panic }",
      header +
      "function f(e: unknown) { if (typeof e === 'object' && e !== null && 'id' in e) return true; return false }",
      header + "declare const e: unknown; function f() { return Panic.prototype instanceof Error }",
      {
        name: "member right-hand side that is a real Error class",
        code: header + "const Classes = { Error }\nfunction f(e: unknown) { return e instanceof Classes.Error }"
      },
      // #124: the walk is by declared symbol, so neither a same-shaped impostor nor an `any`
      // right-hand side matches, and holding a factory is not being one ("has-a" ≠ "is-a").
      {
        name: "structurally identical but differently named object type",
        code: header +
          "interface ImpostorFactory {\n  (props: { id?: string; message?: string }): { _tag: 'App'; id?: string; message?: string }\n  readonly tag: 'App'\n  is(u: unknown): boolean\n}\ndeclare const F: ImpostorFactory\nfunction f(e: unknown) { return e instanceof F }"
      },
      {
        name: "object that merely holds a factory (has-a, not is-a)",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ndeclare const holder: { factory: ErrorFactory<'App', {}> }\nfunction f(e: unknown) { return e instanceof holder }"
      },
      {
        name: "member typed any",
        code: header +
          "declare const AnyErrors: Record<string, any>\nfunction f(e: unknown) { return e instanceof AnyErrors.NotFound }"
      },
      {
        name: "declared unknown right-hand side",
        code: header + "declare const U: unknown\nfunction f(e: unknown) { return e instanceof U }"
      },
      // #124 known limits, pinned: an indexed-access type spelled on a value (alias or direct
      // annotation) is not resolved — TS rejects the value-as-type spelling (2749) into an
      // `any` aliased to the indexed-into object — and the walk stops after 4 interface-extends
      // hops; the final `ErrorFactory` inspection needs depth >= 1 of the 5-hop budget.
      {
        name: "indexed-access type alias to a factory is not resolved",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ndeclare const E2: { NotFound: ErrorFactory<'NotFound', {}> }\ntype M = E2['NotFound']\ndeclare const F: M\nfunction f(e: unknown) { return e instanceof F }"
      },
      {
        name: "direct indexed-access annotation on a value is not resolved",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ndeclare const E2: { NotFound: ErrorFactory<'NotFound', {}> }\ndeclare const F: E2['NotFound']\nfunction f(e: unknown) { return e instanceof F }"
      },
      {
        name: "type parameter constrained to object",
        code: header + "function h<T extends object>(e: unknown, f: T) { return e instanceof f }"
      },
      {
        name: "interface chain five extends hops past the budget",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ninterface B1 extends ErrorFactory<'App', {}> {}\ninterface B2 extends B1 {}\ninterface B3 extends B2 {}\ninterface B4 extends B3 {}\ninterface B5 extends B4 {}\ndeclare const F: B5\nfunction f(e: unknown) { return e instanceof F }"
      }
    ],
    invalid: [
      {
        code: header + "function f(e: unknown) { return e instanceof NotFound }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "member right-hand side x instanceof Errors.NotFound",
        code: header + "const Errors = { NotFound }\nfunction f(e: unknown) { return e instanceof Errors.NotFound }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "aliased factory",
        code: header + "const Alias = NotFound\nfunction f(e: unknown) { return e instanceof Alias }",
        errors: [{ messageId: "noInstanceof" }]
      },
      // #124: any right-hand-side spelling of a real factory is flagged — the checker, not the
      // syntax, decides. Each case below pins a distinct is-a relationship the walk covers:
      // direct symbol, namespace import, union member, alias, interface base, intersection.
      {
        name: "namespace import x instanceof Core.NotFound",
        code:
          "import * as Core from '@friday-friday/core'\nfunction f(e: unknown) { return e instanceof Core.NotFound }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "member typed a union of factories",
        code:
          "import type { ErrorFactory } from '@friday-friday/core'\ndeclare const Mixed: { NotFound: ErrorFactory<'NotFound', {}> | ErrorFactory<'Timeout', { ms?: number }> }\nfunction f(e: unknown) { return e instanceof Mixed.NotFound }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "member typed factory | undefined",
        code:
          "import type { ErrorFactory } from '@friday-friday/core'\ndeclare const Maybe: { NotFound?: ErrorFactory<'NotFound', {}> }\nfunction f(e: unknown) { return e instanceof Maybe.NotFound }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "optional-chained member x instanceof Errors?.NotFound",
        code:
          "import { NotFound } from '@friday-friday/core'\nconst Errors = { NotFound }\nfunction f(e: unknown) { return e instanceof Errors?.NotFound }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "computed member x instanceof Errors['NotFound']",
        code:
          "import { NotFound } from '@friday-friday/core'\nconst Errors = { NotFound }\nfunction f(e: unknown) { return e instanceof Errors['NotFound'] }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "type alias to a factory",
        code:
          "import type { ErrorFactory } from '@friday-friday/core'\ntype AppFactory = ErrorFactory<'App', {}>\ndeclare const F: AppFactory\nfunction f(e: unknown) { return e instanceof F }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "interface extending a factory",
        code:
          "import type { ErrorFactory } from '@friday-friday/core'\ninterface AppFactory extends ErrorFactory<'App', {}> {}\ndeclare const F: AppFactory\nfunction f(e: unknown) { return e instanceof F }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "intersection with a factory",
        code:
          "import type { ErrorFactory } from '@friday-friday/core'\ndeclare const F: ErrorFactory<'App', {}> & { extra: number }\nfunction f(e: unknown) { return e instanceof F }",
        errors: [{ messageId: "noInstanceof" }]
      },
      // #124: a generic alias's symbol is the alias itself, so only the alias unwrap can see
      // the factory behind it; a type parameter's constraint is reached through its apparent
      // type, and when the constraint is an interface (possibly inside an intersection) the
      // extends clause is recovered from the interface's declared type — the apparent type's
      // own `getBaseTypes()` is empty; and matching is by declared name.
      {
        name: "generic alias FactoryOf<P>",
        code:
          "import type { ErrorFactory } from '@friday-friday/core'\ntype FactoryOf<P> = ErrorFactory<'App', P>\ndeclare const F: FactoryOf<{ id?: string }>\nfunction f(e: unknown) { return e instanceof F }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "interface chain four extends hops is flagged",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ninterface B1 extends ErrorFactory<'App', {}> {}\ninterface B2 extends B1 {}\ninterface B3 extends B2 {}\ninterface B4 extends B3 {}\ndeclare const F: B4\nfunction f(e: unknown) { return e instanceof F }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "type parameter constrained to a factory",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\nfunction g<T extends ErrorFactory<'App', {}>>(e: unknown, f: T) { return e instanceof f }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "type parameter constrained to a union with a factory",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\nfunction g<T extends ErrorFactory<'App', {}> | undefined>(e: unknown, f: T) { return e instanceof f }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "type parameter constrained to an interface extending a factory",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ninterface Fc extends ErrorFactory<'App', {}> {}\nfunction g<T extends Fc>(e: unknown, f: T) { return e instanceof f }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "type parameter constrained to a two-level interface chain",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ninterface Fc extends ErrorFactory<'App', {}> {}\ninterface Fc2 extends Fc {}\nfunction g<T extends Fc2>(e: unknown, f: T) { return e instanceof f }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "type parameter constrained to an intersection with an interface extending a factory",
        code: header +
          "import type { ErrorFactory } from '@friday-friday/core'\ninterface Fc extends ErrorFactory<'App', {}> {}\nfunction g<T extends Fc & { extra: number }>(e: unknown, f: T) { return e instanceof f }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "well-formed indexed-access type resolves to the factory",
        code:
          "import type { ErrorFactory } from '@friday-friday/core'\ndeclare const E2: { NotFound: ErrorFactory<'NotFound', {}> }\ndeclare const F: typeof E2['NotFound']\nfunction f(e: unknown) { return e instanceof F }",
        errors: [{ messageId: "noInstanceof" }]
      },
      {
        name: "user-declared type named ErrorFactory",
        code: header +
          "interface ErrorFactory { tag: 'x' }\ndeclare const F: ErrorFactory\nfunction f(e: unknown) { return e instanceof F }",
        errors: [{ messageId: "noInstanceof" }]
      }
    ]
  })
})

describe("no-inferred-required-error-props", () => {
  // The fixture uses schema's exact ValidationFailure shape: the props type must satisfy core's
  // FixedTagRule (ADR-0005), and the type-aware program needs the workspace core package.
  const vf = "ReadonlyArray<{ message: string; path: ReadonlyArray<string | number> }>"
  const header = "import { taggedError } from '@friday-friday/core'\n"

  ruleTester.run("no-inferred-required-error-props", pluginRules["no-inferred-required-error-props"]!, {
    valid: [
      // The fix: name the props type explicitly.
      { name: "explicit props type", code: header + `taggedError("ValidationFailure")<{ issues: ${vf} }>()` },
      // Fixed tags whose vocabulary has no required prop may still be built props-less.
      { name: "fixed tag without required props", code: header + "taggedError('Unauthenticated')()" },
      { name: "another fixed tag without required props", code: header + "taggedError('DbUnavailable')()" },
      // App tags keep the unconstrained overload; the props default to {}.
      { name: "app tag without props", code: header + "taggedError('PaymentDeclined')()" },
      // A bare `taggedError(tag)` is not a factory yet; the build call is the props-less one.
      { name: "not chained", code: header + "const F = taggedError('ValidationFailure')" },
      // A factory built explicitly and then called: nothing inferred.
      {
        name: "explicit factory then call",
        code: header + `const F = taggedError('ValidationFailure')<{ issues: ${vf} }>()\nF({ issues: [] })`
      },
      // Aliased and namespace imports of core's builder are recognised (and sound uses stay valid).
      {
        name: "aliased import, sound use",
        code: "import { taggedError as te } from '@friday-friday/core'\nte('Unauthenticated')()"
      },
      {
        name: "namespace import, sound use",
        code: "import * as core from '@friday-friday/core'\ncore.taggedError('Unauthenticated')()"
      },
      // Same name from another module is not core's builder.
      {
        name: "not core's taggedError",
        code: "import { taggedError } from './local'\ntaggedError('ValidationFailure')()"
      },
      // An unresolvable import yields an error type, not an ErrorFactory: no false positive.
      {
        name: "unresolvable import",
        code: "import { taggedError } from './nowhere-at-all'\ntaggedError('ValidationFailure')()"
      }
    ],
    invalid: [
      {
        code: header + "taggedError('ValidationFailure')()",
        errors: [{ messageId: "noInferred", data: { props: "issues" } }]
      },
      // A union tag that includes the required-props fixed tag resolves to the same demand.
      {
        name: "union-typed tag variable",
        code: header +
          "declare const which: 'ValidationFailure' | 'Unauthenticated'\ntaggedError(which)()",
        errors: [{ messageId: "noInferred", data: { props: "issues" } }]
      },
      {
        name: "as const tag",
        code: header + "const tag = 'ValidationFailure' as const\ntaggedError(tag)()",
        errors: [{ messageId: "noInferred", data: { props: "issues" } }]
      },
      {
        name: "aliased import of core's builder",
        code: "import { taggedError as te } from '@friday-friday/core'\nte('ValidationFailure')()",
        errors: [{ messageId: "noInferred", data: { props: "issues" } }]
      },
      {
        name: "namespace import of core's builder",
        code: "import * as core from '@friday-friday/core'\ncore.taggedError('ValidationFailure')()",
        errors: [{ messageId: "noInferred", data: { props: "issues" } }]
      }
    ]
  })
})
