/**
 * IDEA §4.10 gate: the bridge imports only `@stability stable` Effect members. Reads the bridge's
 * own CODE — comments stripped first — for every `Effect.x` / `Exit.x` / `Cause.x` it touches and
 * checks that member's JSDoc in the installed `effect` (which ships its `src/`), so a new unstable
 * call fails CI.
 *
 * Until 2026-12-14 the raw text was read, so a doc comment counted as the bridge's: three members
 * were checked only because doc comments name them — `Cause.squash` and `Effect.runPromise` in
 * `fromExit`'s, `Effect.die` in `runResult`'s example and in `toEffect`'s — and `runResult`'s
 * example had to single-quote its effect import to keep the import check at one specifier.
 *
 * `stripComments` is the publish gate's lexer (`tooling/gates/src/publish-gate.ts`): the repo's
 * one, and the one with tests. The package takes no dependency for it. String contents are kept,
 * so they are still read: that can only over-report. The lexer's blind spot is a regex literal,
 * which it cannot tell from division: an apostrophe in one leaves the rest of the file unread as
 * comments (still only over-reporting), and `//` or `/*` inside one blanks what follows, to the
 * end of the line or of a "comment". So a second reading, by lines, is asked one question: is any
 * import or member named on a line of code missing from the first? Both readings allow whitespace
 * and comments between the tokens of a form, so a chain broken after `Effect` is read as well.
 * What the two name together, the gate checks: it can over-report, and it does not under-report
 * the forms it reads but one, which takes both blind spots at once: a form on, or straddling, a
 * line of code that starts with `*` — a multiplication continued on the next line, which the formatter keeps, or a
 * template literal's text around an interpolation — which the second reading skips as a doc
 * comment's, once a regex literal holding `/*` has blanked it for the first. Both were measured,
 * and a unit test pins the way out.
 *
 * Read: a member whose three tokens — `Effect`, `Exit` or `Cause`, the dot (`?.` reads the same),
 * the name — have only whitespace or comments between them, and an import's `from "effect…"`
 * specifier. Anything else is not read: a member reached through another name — an alias, a
 * destructured local, or a namespace imported under one — and a bare or a dynamic `import(…)`.
 */
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { describe, expect, it } from "vitest"
import { stripComments } from "../../../tooling/gates/src/publish-gate.ts"

const bridge = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8")
const effectRoot = dirname(createRequire(import.meta.url).resolve("effect/package.json"))

type Reading = { readonly specifiers: ReadonlyArray<string>; readonly used: ReadonlyArray<string> }

/** Between the tokens of one form: whitespace, a line comment or a block comment, any number of them. */
const GAP = String.raw`(?:\s|//[^\n]*|/\*[\s\S]*?\*/)*`

/** An identifier as the searches read it: a name never starts with a digit. */
const NAME = String.raw`[A-Za-z_$][\w$]*`

/** The `from "effect…"` specifiers of a text, in order and with repeats: two imports read as two. */
const specifiersIn = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(new RegExp(String.raw`\bfrom${GAP}"(effect[^"]*)"`, "g"))].map((m) => m[1] ?? "")

/**
 * The `Effect.x` / `Exit.x` / `Cause.x` members a text names, once each. `Effect?.x` is read as
 * `Effect.x`: the optional chain calls the same member. Not a member: a property that happens to
 * be named like the namespace (`a.Effect.x`), nor the `.5` of a ternary written `Effect?.5`.
 */
const membersIn = (text: string): ReadonlyArray<string> => [
  ...new Set(
    [
      ...text.matchAll(
        new RegExp(String.raw`(?<![\w$.])(Effect|Exit|Cause)${GAP}(?:\?\.|\.)${GAP}(${NAME})`, "g")
      )
    ].map((m) => `${m[1]}.${m[2]}`)
  )
]

/**
 * What a source imports from `effect`, and the members it touches: its code, not its comments.
 * An import or a member named in a doc comment or a line comment is not the source's.
 */
const reads = (source: string): Reading => {
  const code = stripComments(source)
  return { specifiers: specifiersIn(code), used: membersIn(code) }
}

/**
 * A second reading, by lines, for a cross-check: the same search over the lines that do not begin
 * a comment (`*`, `//`, `/*`). It is coarser than the lexer, so it is only asked what the lexer may
 * have dropped, never what it should ignore.
 */
const onCodeLines = (source: string): Reading => {
  const lines = source.split("\n").filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
  return { specifiers: specifiersIn(lines.join("\n")), used: membersIn(lines.join("\n")) }
}

const stabilityOf = (module: string, member: string): string | undefined => {
  const src = readFileSync(join(effectRoot, "src", `${module}.ts`), "utf8")
  const decl = new RegExp(
    `/\\*\\*((?:(?!\\*/)[\\s\\S])*?)\\*/\\s*export (?:declare )?(?:const|function|interface|type) ${member}\\b`
  )
  return decl.exec(src)?.[1]?.match(/@stability (\w+)/)?.[1]
}

describe("reads (the bridge's code, not its comments)", () => {
  it("ignores an import and member mentions inside comments, and keeps the code's", () => {
    const source = [
      "/**",
      " * Names `Cause.squash`, and shows an import:",
      " * ```ts",
      " * import { Effect } from \"effect\"",
      " * ```",
      " */",
      "// Effect.runPromise, once more, in a line comment",
      "import { Cause, Effect } from \"effect\"",
      "export const f = (c: Cause.Cause<unknown>): Effect.Effect<number> =>",
      "  Cause.squash(c) === undefined ? Effect.succeed(1) : Effect.fail(0)",
      "const note = \"Effect.die in a string is still read\""
    ].join("\n")
    expect(reads(source)).toEqual({
      specifiers: ["effect"],
      used: ["Cause.Cause", "Effect.Effect", "Cause.squash", "Effect.succeed", "Effect.fail", "Effect.die"]
    })
  })

  it("the reading by lines skips lines that begin a comment, and sees what the lexer drops after a regex literal", () => {
    // The lexer cannot tell `/[/*]/` from division: from `/*` on it reads a comment, and blanks
    // the import and the member after it. The line below pins that blind spot; move it only with a
    // new measurement, and with the cross-check in the gate re-thought.
    const source = [
      "/** `Cause.squash` in a doc comment",
      " * still the doc comment: Effect.runPromise",
      " */",
      "// Effect.die, in a line comment",
      "const clean = (s: string) => s.replace(/[/*]/g, \"\")",
      "import { identity } from \"effect/Function\"",
      "const z = Effect.fail(0)"
    ].join("\n")
    expect(reads(source)).toEqual({ specifiers: [], used: [] })
    expect(onCodeLines(source)).toEqual({ specifiers: ["effect/Function"], used: ["Effect.fail"] })
  })

  it("reads a form across whitespace and comments between its tokens, and an optional chain as the dot", () => {
    // The formatter keeps a chain that is broken by hand, dot first on the next line.
    const source = [
      "import { identity } from /* why here */ \"effect/Function\"",
      "export const byHand = Effect",
      "  .withErrorReporting(() => undefined, Effect.succeed(identity(1)))",
      "  .map((n) => n + 1)",
      "export const annotated = Effect /* not a chain */ .fail(0)",
      "export const maybe = Effect?.die(0)"
    ].join("\n")
    // `.map` continues the chain off the call's result: it is not an `Effect.x`.
    const reading = {
      specifiers: ["effect/Function"],
      used: ["Effect.withErrorReporting", "Effect.succeed", "Effect.fail", "Effect.die"]
    }
    expect(reads(source)).toEqual(reading)
    expect(onCodeLines(source)).toEqual(reading)
  })

  it("reads no member in a ternary's `?.5` or in a property named like the namespace", () => {
    const source = "const n = a ? b : c ? Effect?.5 : 1\nconst p = a.Effect.fail(0)"
    expect(reads(source)).toEqual({ specifiers: [], used: [] })
    expect(onCodeLines(source)).toEqual({ specifiers: [], used: [] })
  })

  it("misses a form on a line of code that starts with `*` only behind the lexer's blind spot", () => {
    // The formatter keeps a multiplication that continues on the next line, and a template's
    // text may start with `*` around an interpolation; the second reading skips both as a doc
    // comment's. The lexer blanks both once a regex literal holding `/*` came before. This pins
    // the one way out that the header names; move it only with a new measurement.
    const poison = "const strip = (s: string): string => s.replace(/[/*]/g, \"\")"
    const head = "export const twice = (n, e) =>"
    const product = [poison, head, "  n", "  * countOf(Effect.withErrorReporting(e))"].join("\n")
    const template = [poison, "export const tpl = `", "* ${Effect.withErrorReporting(1)}", "*/`"].join("\n")
    const missed: Reading = { specifiers: [], used: [] }
    expect(reads(product)).toEqual(missed)
    expect(onCodeLines(product)).toEqual(missed)
    expect(reads(template)).toEqual(missed)
    expect(onCodeLines(template)).toEqual(missed)
    // Each reading alone catches it once its blind spot is not in play.
    expect(reads(product.replace(`${poison}\n`, "")).used).toEqual(["Effect.withErrorReporting"])
    expect(onCodeLines(product.replace("  * countOf", "  countOf")).used).toEqual([
      "Effect.withErrorReporting"
    ])
  })
})

describe("Effect stability gate (IDEA §4.10)", () => {
  const { specifiers, used } = reads(bridge)

  it("imports only from the `effect` root entry", () => {
    expect(specifiers).toEqual(["effect"])
  })

  it("touches at least the members the bridge is known to need", () => {
    expect(used).toEqual(expect.arrayContaining(["Effect.runPromiseExit", "Exit.isSuccess"]))
  })

  it("misses no import or member named on a line of code", () => {
    const why =
      "the lexer dropped it, or the line holds a comment this reading cannot see past: one after code, or a block comment written without leading stars"
    const byLines = onCodeLines(bridge)
    expect(byLines.specifiers.filter((specifier) => !specifiers.includes(specifier)), why).toEqual([])
    expect(
      byLines.used.filter((member) => !used.includes(member)),
      why
    ).toEqual([])
  })

  it.each(used)("%s is @stability stable", (qualified) => {
    const [module = "", member = ""] = qualified.split(".")
    expect(stabilityOf(module, member)).toBe("stable")
  })
})
