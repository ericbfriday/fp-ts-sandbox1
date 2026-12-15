# 2026-12-12 — Requiring the required props of a fixed tag (#123, extends ADR-0003 to a fourth rule)

**Status: accepted (2026-12-15); implemented in `442ca59` and `bb49bdc`.**

**Decision (2026-12-15).** Eric delegated the sign-off. The note is accepted as implemented: the
types and the fourth rule stay as recorded, and the fourth rule stays its own rule (a fold into a
combined rule is deferred until a reason to couple the diagnostics appears). The generic-wrapper
residual keeps its one sentence in the RFC and gets no lint heuristic: TypeScript cannot check a
generic body per instantiation, so a heuristic would guess from syntax and flag legitimate helpers
for app tags.

## The bug (#123)

`taggedError("ValidationFailure")()` compiled and produced `ErrorFactory<"ValidationFailure", {}>` —
a factory that accepts `{}` and builds `ValidationFailure` errors **without `issues`**, the one
prop ADR-0005 makes required. Leftover known gap from #92: the fixed-tag overload's `P` had an
`= {}` default, and TypeScript never checks a default type argument against its constraint at a
call site.

## Why the issue's literal ask is impossible

The issue asked for "`taggedError("ValidationFailure")()` with no type argument" to be a compile
error **at that call**. Verified empirically on TS 7.0.2 and 6.0.3 (standalone probes plus
experiments on the real file); no canonical upstream issue was found for this behaviour:

- With zero explicit type arguments the call never errors: the type parameter falls back to its
  **constraint** (`<P extends object>()` → `P = object`), its **default** (unchecked — the gap), or
  `unknown`. TS2558 fires only when *some* type arguments are given but fewer than the count of
  non-defaulted parameters.
- Calling a still-generic signature with zero *value* arguments also never errors on arity (the
  checker's "parameter may be missing" exemption), so no constraint/default/overload arrangement
  makes the curried call itself fail. An F-bounded circular constraint errors eagerly at core's own
  declaration (TS2313) and would surface in every consumer program; a conditional Tag constraint
  without the `keyof P` shortcut mis-dispatches app tags (trpc's literal `"constructor"` tag).
- An eslint rule CAN flag the call (it sees the whole chain), so the declaration-site diagnosis
  moved there.

## What the type-level change is

The fixed-tag overload's result swaps an **omitted or empty `P`** for the tag's required props,
distributively over a union `Tag` (per-member `RequiredKeys<FixedProps[Tag]>`, so a union is as
demanding as its most demanding member). Written inline in the declared signature — not through a
named alias — so the use-site error renders expanded and names the missing prop. Effects, all
type-tested (`packages/core/test/vocabulary.test-d.ts`):

- `taggedError("ValidationFailure")()`, `taggedError("ValidationFailure")<{}>()`, an `as const`
  tag, and a union tag including `ValidationFailure` all yield a factory whose props **require
  `issues`** — building an issue-less `ValidationFailure` is TS2345.
- Fixed tags without required props still yield exactly `ErrorFactory<Tag, {}>`; explicit props
  keep their exact type; the #92 rule (required/retyped props rejected, naming each bad prop under
  `"ADR-0005"`) is unchanged.
- App and adapter tags keep the second overload, unconstrained, so the type-instantiation budget
  is unchanged (3878 measured on TS 7.0.2, +0.0% vs recorded).

## What the fourth rule adds beyond the types

`@friday-friday/eslint-plugin`'s `no-inferred-required-error-props` flags the props-less BUILD call
itself (`taggedError(<tag>)()` with no type arguments) when the built factory's props carry a
required prop, both derived from the checker — never a hand list. Per the review's assessment: it
adds **declaration-site diagnosis** — the error lands on the build call with a message naming the
remedy, where the types can only fail one call later — and it cannot catch anything the types do
not: sound builds (explicit props, `<{}>` on no-props tags, factories built then called) stay
silent, and it resolves through aliased and namespace imports.

## Remaining holes and their status

Every statement in this section was probed on TS 7.0.2 and 6.0.3, with the same result on both.

- **Union-typed tags** (review finding A): closed at the type level by the distributive swap; the
  rule flags the build too.
- **Generic pass-through helpers** (review finding B): closed. `<T extends string>(t: T)` resolves
  through the unconstrained overload (one signature per overload — callable), so wrappers compile.
  A wrapper **constrained to fixed-tag keys** (`<T extends "NotFound" | "ValidationFailure">(t: T)`)
  is guarded: called with `"ValidationFailure"` and then `({})`, it is TS2345 naming `issues`.
  **Residual, accepted:** a fixed tag passed *through* a wrapper that is not so constrained
  (`<T extends string>`, or a template-literal constraint) is not guarded — the wrapper's body is
  checked once against the unconstrained overload, so `wrap("ValidationFailure")()` yields an
  unguarded factory. Same behaviour as before #123 (HEAD was unconstrained everywhere for generic
  tags); fixing it would require generic bodies to type-check per instantiation, which TypeScript
  cannot do.
- **Weakenings the caller writes** (the `as any` class; none is new): `taggedError("ValidationFailure")<any>()`
  compiles and builds an issue-less factory — `keyof any` is not `never`, so the swap does not
  fire — and nothing flags it, because the types see an explicit props type and the rule treats
  any explicit type argument as the fix. A cast (`as unknown as ErrorFactory<"ValidationFailure", {}>`)
  is the same escape. Assigning `taggedError` to a contextual signature typed on the unconstrained
  overload (`const f: (t: "ValidationFailure") => () => ErrorFactory<"ValidationFailure", {}> = taggedError`)
  compiles too, exactly as before #123.
- **TypeScript 7.1-beta**: unverified locally when this was written (`U`); the dispatch is plain
  conditional types and mapped types declared once and referenced, so the known 7.1
  deferred-conditional identity quirk should not bite. It does not: PR #128's
  `typecheck (TypeScript 7.1-beta)` job (`typescript` 7.1.0-beta: `pnpm run check` and
  `pnpm run test:types`) passed on 2026-12-15 with this change in the stack (run 49591824333).

## Alternatives rejected, with measured costs (type-instantiation budget, TS 7.0.2)

| shape | measured | holes |
|---|---|---|
| HEAD (two overloads, `= {}` default) | 3878 | the original gap |
| three overloads (no-default for required-props tags) | 4452 | no-default changes nothing at the call (constraint fallback); union tags unguarded |
| one-signature dispatch (conditional return) | 4001 | generic wrappers broken (deferred union of signatures, TS2349); union tags unguarded |
| one signature, conditional DEFAULT | 4959 | default fails the deferred-constraint declaration check (TS2344); once worked around, budget blows up |
| **two overloads + inline distributive swap (chosen)** | **3878** | generic pass-through not guarded (accepted, see above) |

## Decided (was: open design choice for the maintainer)

Whether the fourth rule stays a separate rule or folds into a future combined rule; and whether
the generic-wrapper residual (a fixed tag through `<T extends string>` is unguarded) deserves a
documentation warning in the RFC (one sentence is already there) or a lint heuristic. Everything
else in this note is implemented and gated; nothing here changes a locked IDEA §4 decision.
