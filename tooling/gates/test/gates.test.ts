/**
 * Gate coverage (issue #43): the repo's gates cover what their docs claim.
 *
 * Seam: the workspace manifests the gates are driven by (package.json `exports`
 * and `scripts`, `.size-limit.json`, the root `check` script, AGENTS.md). Each
 * test fails when a package or subpath is added without wiring it into the gate
 * that the docs say covers it, so the claim can't drift silently again.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { sourceFiles } from "../src/files.ts"
import { notShipped, repository, shippedTooling, stripComments, stripSource } from "../src/publish-gate.ts"
import { excluded as runtimeSmokeExcluded } from "../src/runtime-smoke.ts"
import { excluded as sourceSmokeExcluded } from "../src/source-smoke.ts"
import { isUnusableAnnotation, strictAnnotations } from "../src/strict-annotations.ts"

const root = join(import.meta.dirname, "..", "..", "..")

interface Manifest {
  readonly name: string
  readonly exports?: Record<string, string | Record<string, string>>
  readonly scripts?: Record<string, string>
  readonly dependencies?: Record<string, string>
  readonly peerDependencies?: Record<string, string>
  readonly devDependencies?: Record<string, string>
  readonly private?: boolean
  readonly repository?: unknown
  readonly publishConfig?: { readonly exports?: unknown }
}

interface Workspace {
  readonly dir: string
  readonly manifest: Manifest
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(join(root, path), "utf8"))

const workspaces = (group: "packages" | "tooling" | "examples"): ReadonlyArray<Workspace> =>
  readdirSync(join(root, group), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, group, d.name, "package.json")))
    .map((d) => {
      const dir = `${group}/${d.name}`
      // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
      return { dir, manifest: readJson(`${dir}/package.json`) as Manifest }
    })

/** Built JS files an export entry resolves to at runtime (types and source conditions excluded). */
const distTargets = (entry: string | Record<string, string>): ReadonlyArray<string> =>
  (typeof entry === "string" ? [entry] : Object.values(entry)).filter((t) =>
    t.startsWith("./dist/") && t.endsWith(".js")
  )

const packages = workspaces("packages")

/**
 * A pure annotation (PURE below) marks the call after it. Before anything else it marks nothing, and
 * the build refuses it as INVALID_ANNOTATION (strict-annotations.ts). This is the quicker check,
 * the one `pnpm test` runs: it reads the source, where the build reads none. The annotation is a
 * comment itself, so each one is swapped for a same-length stand-in before comments and string
 * contents go blank: a stand-in that
 * survives sits in code position, and a call or a `new` expression has to start right after it
 * (isCallStart). What the build accepts was measured with tsdown, each form built on its own
 * (2026-12-14, 230 forms); the samples in the tests below are from that measurement. It differs
 * from the build on nine, and the last test of the block pins each kind: a string, template
 * literal, number or regex literal as the callee (`"x".trim()`, `` `x`.repeat(2) ``,
 * `1.5.toFixed()`, `/x/.test(s)`) and a function expression written without its parentheses
 * (`function f() {}()`) are accepted by the build and reported here; `((make()) as T, 0)`, a
 * sequence whose comma hides behind a cast, is the reverse. One limit comes with stripComments: an
 * apostrophe inside a regex literal reads as the start of a string, and what follows it is
 * blanked, so an annotation after such a regex is not seen at all.
 */
const PURE = "/*#__PURE__*/"
const PURE_STAND_IN = "__PURE__ANN__" // as long as PURE, so positions carry over unchanged
const IDENT = /^[#A-Za-z_$][\w$]*/ // a `#` only after a dot: a private name, `this.#x()`
/** Words that may be followed by a parenthesized expression but never call one: operators and statements. */
const KEYWORDS =
  /^(?:await|case|catch|class|delete|do|else|for|function|if|import|return|switch|throw|typeof|void|while|with|yield)$/
/** The first index at or after `at` that is not whitespace; comments are blank by then. */
const blanks = (text: string, at: number): number => {
  while (at < text.length && /\s/.test(text.charAt(at))) at += 1
  return at
}
/** Index just past the identifier at `at`, else -1. */
const pastIdent = (text: string, at: number): number => {
  const name = IDENT.exec(text.slice(at))?.[0]
  return name === undefined ? -1 : at + name.length
}
/** Index just past the group that the bracket at `at` opens — `(`…`)`, `[`…`]`, `{`…`}` — else -1. */
const pastBrackets = (text: string, at: number): number => {
  const open = text.charAt(at)
  const close = open === "(" ? ")" : open === "[" ? "]" : open === "{" ? "}" : ""
  if (close === "") return -1
  let depth = 1
  for (let i = at + 1; i < text.length; i++) {
    if (text.charAt(i) === open) depth += 1
    else if (text.charAt(i) === close && --depth === 0) return i + 1
  }
  return -1
}
/** Index just past the type arguments at the `<` on `at`, else -1: an `=>` in them does not close them. */
const pastTypeArgs = (text: string, at: number): number => {
  let depth = 0
  for (let i = at; i < text.length; i++) {
    const c = text.charAt(i)
    if (c === "<") depth += 1
    else if (text.startsWith("=>", i)) i += 1
    else if (c === ">") {
      if (--depth === 0) return i + 1
    } else if (c === "(" || c === "[" || c === "{") {
      const past = pastBrackets(text, i)
      if (past < 0) return -1
      i = past - 1
    }
  }
  return -1
}
/**
 * Index just past the first part of a callee that starts at `text.charAt(at)`, else -1: an identifier
 * (`fn`, `this`), a parenthesized expression or an array literal, or the `(` of a call to a function
 * named `async`. `async` otherwise opens an arrow, and a KEYWORDS word is never a callee.
 */
const pastPrimary = (text: string, at: number): number => {
  if (text.charAt(at) === "(" || text.charAt(at) === "[") return pastBrackets(text, at)
  const end = pastIdent(text, at)
  const name = text.slice(at, end)
  if (end < 0 || KEYWORDS.test(name)) return -1
  if (name !== "async") return end
  const typed = blanks(text, end)
  const open = blanks(text, text.charAt(typed) === "<" ? pastTypeArgs(text, typed) : typed)
  if (text.charAt(open) !== "(") return -1
  return /^\s*(:|=>)/.test(text.slice(pastBrackets(text, open))) ? -1 : open
}
/**
 * Index just past the callee that starts at `text.charAt(at)`, else -1: what a call needs before its
 * `(`, as in `fn`, `ns?.fn<T>`, `this["k"]!`, `(fn)`.
 */
const pastCallee = (text: string, at: number): number => {
  let i = pastPrimary(text, at)
  while (i >= 0) {
    const j = blanks(text, i)
    const dot = text.charAt(j) === "." ? 1 : text.startsWith("?.", j) ? 2 : 0
    const k = blanks(text, j + dot)
    if (dot > 0 && text.charAt(k) !== "(") {
      // `?.(` is not a member access: it is the call.
      i = text.charAt(k) === "[" ?
        pastBrackets(text, k)
        : text.charAt(k) === "<" ?
        pastTypeArgs(text, k)
        : pastIdent(text, k)
    } else if (text.charAt(j) === "[") i = pastBrackets(text, j)
    else if (text.charAt(j) === "!") i = j + 1
    else if (text.charAt(j) === "<") i = pastTypeArgs(text, j)
    else return i
  }
  return -1
}
/**
 * Whether a call or a `new` expression starts at `text.charAt(at)`, which is what the build attaches an
 * annotation to. Parentheses are read through: `(make())` is the call, `(0, make())` is not one —
 * `inParens` is what tells a sequence from a list of declarators — and `(…)()` is a call to what they
 * hold. After a call nothing is read but a template literal that tags it, which the build reports.
 */
const isCallStart = (text: string, at: number, inParens = false): boolean => {
  const i = blanks(text, at)
  const isNew = text.startsWith("new", i) && !/[\w$]/.test(text.charAt(i + 3))
  const callee = pastCallee(text, isNew ? blanks(text, i + 3) : i)
  if (callee < 0) return false
  let open = blanks(text, callee)
  if (!isNew && text.startsWith("?.", open)) open = blanks(text, open + 2)
  const called = text.charAt(open) === "("
  // Not called, a parenthesized expression is as good as what it holds; `new Widget` needs no call.
  if (!called && !isNew) {
    if (text.charAt(i) !== "(") return false
    // `((make()), 0)`: inside parentheses, a parenthesized expression that a comma follows is one.
    return !(inParens && text.charAt(blanks(text, callee)) === ",") && isCallStart(text, i + 1, true)
  }
  const after = text.charAt(blanks(text, called ? pastBrackets(text, open) : callee))
  return after !== "`" && !(inParens && after === ",")
}
/** Every pure annotation of `text` that the build would report, as `file:line`. */
const misplacedPureAnnotations = (file: string, text: string): ReadonlyArray<string> => {
  const code = stripComments(text.replaceAll(PURE, PURE_STAND_IN), true)
  const found: Array<string> = []
  for (const m of code.matchAll(/__PURE__ANN__/g)) {
    const at = m.index ?? -1
    if (at < 0) continue
    if (!isCallStart(code, at + PURE_STAND_IN.length)) {
      found.push(`${file}:${code.slice(0, at).split("\n").length}`)
    }
  }
  return found
}

describe("dist smokes (ADR-0002 gate)", () => {
  // next@16.4 ships no `exports` map, so next's smoke stubs `next/*` and imports its dist
  // dynamically (the root's default entry throws by design; react-server runs in a child, #53).
  it.each(packages.map((p) => [p.manifest.name, p] as const))("%s has a smoke script", (_name, p) => {
    expect(p.manifest.scripts?.["smoke"]).toBe("node test/smoke.mjs")
    expect(existsSync(join(root, p.dir, "test", "smoke.mjs"))).toBe(true)
  })

  it.each(packages.map((p) => [p.manifest.name, p] as const))("%s smoke imports every export entry", (_name, p) => {
    const smoke = readFileSync(join(root, p.dir, "test", "smoke.mjs"), "utf8")
    const targets = Object.values(p.manifest.exports ?? {}).flatMap(distTargets)
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) {
      const path = `"../${target.slice(2)}"`
      expect(smoke.includes(`from ${path}`) || smoke.includes(`import(${path})`), target).toBe(true)
    }
  })
})

interface SizeEntry {
  readonly name: string
  readonly path: string
  readonly ignore?: ReadonlyArray<string>
}

describe("source-condition smoke (ADR-0002 gate, #63)", () => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const rootScripts = (readJson("package.json") as Manifest).scripts ?? {}
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")
  const names = packages.map((p) => p.manifest.name)

  it("pnpm run ci and the CI workflow run the source smoke after the dist smokes", () => {
    expect(rootScripts["smoke:source"]).toBe("node tooling/gates/src/source-smoke.ts")
    const ci = rootScripts["ci"]?.split(" && ") ?? []
    expect(ci.indexOf("pnpm run smoke:source")).toBe(ci.indexOf("pnpm run smoke") + 1)
    expect(workflow).toMatch(/- run: pnpm run smoke\n\s+(#.*\n\s+)*- run: pnpm run smoke:source\n/)
  })

  it.each(Object.entries(sourceSmokeExcluded))("excluded %s is a package, with a reason", (name, reason) => {
    expect(names).toContain(name)
    expect(reason.length).toBeGreaterThan(20)
  })

  // The smoke reaches an entry only through its `@friday-friday/source` target, so every built
  // entry of every smoked package needs one, and it must name a file that exists.
  it.each(packages.filter((p) => !(p.manifest.name in sourceSmokeExcluded)).map((p) => [p.manifest.name, p] as const))(
    "every built export of %s has a source target",
    (_name, p) => {
      for (const [subpath, entry] of Object.entries(p.manifest.exports ?? {})) {
        if (distTargets(entry).length === 0) continue
        const source = typeof entry === "string" ? undefined : entry["@friday-friday/source"]
        expect(source, subpath).toMatch(/^\.\/src\/.+\.ts$/)
        expect(existsSync(join(root, p.dir, source ?? "")), subpath).toBe(true)
      }
    }
  )

  // Node's type stripping loads `./x.ts` but not `./x.js` when only x.ts exists, and it does not
  // read tsconfig, so a relative specifier names the file on disk (rewriteRelativeImportExtensions
  // and tsdown turn it back into `.js` in dist). Tests follow the same rule as src.
  const dirs = ["packages", "tooling"].flatMap((g) =>
    readdirSync(join(root, g)).flatMap((w) => ["src", "test"].map((s) => `${g}/${w}/${s}`))
  ).filter((d) => existsSync(join(root, d)))
  // sourceFiles never enters `node_modules`: the doc gates write their generated modules there
  // while this test runs in parallel (doc-snippets.ts).
  const sources = dirs.flatMap((d) => sourceFiles(join(root, d)).map((f) => `${d}/${f}`))

  it.each(sources.map((f) => [f] as const))("%s has no relative `.js` specifier for a `.ts` file", (file) => {
    const text = readFileSync(join(root, file), "utf8")
    const stale = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+)\.js["']/g)]
      .map((m) => m[1] ?? "")
      .filter((spec) => [".ts", ".tsx"].some((ext) => existsSync(join(root, file, "..", spec + ext))))
    expect(stale).toEqual([])
  })
})

describe("size budgets (ADR-0004 gate)", () => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- .size-limit.json is size-limit's documented array shape
  const entries = readJson(".size-limit.json") as ReadonlyArray<SizeEntry>
  // The shipped tooling is publish-ready with a dist, so it is budgeted like a package. Its budget
  // is what catches a bundled dependency: the eslint plugin must import `typescript` for types
  // only, and one value import made its dist grow from 10 kB to 7.9 MB unnoticed (#123).
  const budgeted = packages.concat(
    shippedTooling.map((dir) => {
      // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
      return { dir, manifest: readJson(`${dir}/package.json`) as Manifest }
    })
  )
  const outputs = budgeted.flatMap((p) =>
    Object.values(p.manifest.exports ?? {}).flatMap(distTargets).map((t) => [`${p.dir}/${t.slice(2)}`, p] as const)
  )

  it.each(outputs)("%s has a size-limit entry", (path) => {
    expect(entries.map((e) => e.path)).toContain(path)
  })

  // DEVELOPER.md: budgets exclude peers ("≤ 2 kB excluding peers"), so every runtime peer is ignored.
  it.each(outputs)("%s budget excludes the package's peers", (path, p) => {
    const peers = Object.keys(p.manifest.peerDependencies ?? {})
    for (const entry of entries.filter((e) => e.path === path)) {
      expect(entry.ignore ?? []).toEqual(expect.arrayContaining(peers))
    }
  })
})

describe("typecheck (ADR-0004 gate)", () => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const rootManifest = readJson("package.json") as Manifest
  const check = rootManifest.scripts?.["check"] ?? ""
  const examples = workspaces("examples").filter((e) => existsSync(join(root, e.dir, "tsconfig.json")))

  // The root tsconfig only globs examples/*/src; an example's own tsconfig (DOM lib, `@/*`
  // paths, test/) is what the app compiles under, so `check` runs each one. CI's typecheck
  // matrix runs `pnpm run check`, so this also covers TS 6.0 / 7.0 / 7.1.
  it.each(examples.map((e) => [e.dir] as const))("pnpm run check typechecks %s with its own tsconfig", (dir) => {
    expect(check).toContain(`tsc -p ${dir}/tsconfig.json`)
  })

  // IDEA §8 / ADR-0004 (#61): the type-instantiation budget runs wherever `check` runs, so on
  // every TypeScript in the matrix, and each of those versions has a recorded ceiling.
  it("pnpm run check runs the type-instantiation budget", () => {
    expect(check.split(" && ")).toContain("node tooling/type-budget/src/check.ts")
  })

  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")
  const matrix = [...workflow.matchAll(/\{ name: "(\d+\.\d+)[^"]*", spec: /g)].map((m) => m[1] ?? "")
  // oxlint-disable-next-line no-unsafe-type-assertion -- budget.json is the check script's own file
  const budget = readJson("tooling/type-budget/budget.json") as {
    readonly fixtures: Readonly<Record<string, { readonly stress: string; readonly baseline: string }>>
    readonly versions: Record<
      string,
      { readonly fixtures: Record<string, { readonly measured: number; readonly ceiling: number }> }
    >
  }

  it("the CI typecheck matrix lists TypeScript versions", () => {
    expect(matrix.length).toBeGreaterThanOrEqual(3)
  })

  it.each(matrix.map((v) => [v] as const))("TypeScript %s has a recorded instantiation ceiling", (v) => {
    expect(Object.keys(budget.versions)).toContain(v)
  })

  // #117: an entry with an empty `fixtures` object would silently assert nothing in the it.each
  // below, so every version must record at least one fixture.
  it.each(Object.entries(budget.versions))("TypeScript %s records at least one fixture ceiling", (_v, e) => {
    expect(Object.keys(e.fixtures).length).toBeGreaterThan(0)
  })

  // #117: one ceiling per fixture per TypeScript version, every one within measured × 1.2.
  it.each(
    Object.entries(budget.versions).flatMap(([v, e]) => Object.entries(e.fixtures).map(([f, c]) => [v, f, c] as const))
  )("TypeScript %s fixture %s ceiling is within measured × 1.2", (_v, _f, c) => {
    expect(c.ceiling).toBeGreaterThanOrEqual(c.measured)
    expect(c.ceiling).toBeLessThanOrEqual(Math.floor(c.measured * 1.2))
  })

  // #117: a pair whose stress tsconfig no longer names the pair's stress file compiles nothing
  // over its baseline, so check.ts' delta <= 0 branch fails the run; this pins the configs
  // themselves: for every fixture in budget.json, each named tsconfig exists under
  // tooling/type-budget/fixture/ and its OWN `files` (extends is not followed) names exactly this
  // pair's fixture file.
  const pairFiles = (name: string, config: { readonly stress: string; readonly baseline: string }): void => {
    for (const [role, file] of [["stress", `${name}-stress.ts`], ["baseline", `${name}-baseline.ts`]] as const) {
      const path = join(root, "tooling/type-budget/fixture", config[role])
      expect(existsSync(path), `${config[role]} exists under tooling/type-budget/fixture/`).toBe(true)
      // The fixture tsconfigs carry // comments, so strip them before JSON.parse.
      // oxlint-disable-next-line no-unsafe-type-assertion -- tsconfig.json shape
      const parsed = JSON.parse(stripComments(readFileSync(path, "utf8"))) as { files?: ReadonlyArray<string> }
      expect(parsed.files, `${config[role]}'s own files (extends not followed)`).toEqual([file])
    }
  }

  it.each(Object.entries(budget.fixtures))(
    "type-budget fixture %s: each named tsconfig's own files names the pair's file",
    pairFiles
  )

  // #117: the fixtures resolve hono/@trpc/server/zod through the root's node_modules, so the root
  // devDependency must stay the exact string each adapter package pins - a drift would measure a
  // version no package tests against.
  const fixtureVendors = ["hono", "@trpc/server", "zod"] as const

  it.each(fixtureVendors.map((vendor) => [vendor] as const))(
    "type-budget vendor %s: the root pin equals every package pin",
    (vendor) => {
      const rootPin = rootManifest.devDependencies?.[vendor]
      expect(rootPin, `${vendor} must be a root devDependency`).toBeDefined()
      const pinners = packages.filter((p) => p.manifest.devDependencies?.[vendor] !== undefined)
      expect(pinners.length, `no package pins ${vendor} as a devDependency`).toBeGreaterThan(0)
      for (const p of pinners) {
        expect(rootPin, p.dir).toBe(p.manifest.devDependencies?.[vendor])
      }
    }
  )

  it.each(examples.map((e) => [e.dir] as const))("%s tsconfig includes its tests", (dir) => {
    // oxlint-disable-next-line no-unsafe-type-assertion -- tsconfig.json shape
    const tsconfig = readJson(`${dir}/tsconfig.json`) as { include?: ReadonlyArray<string> }
    expect(tsconfig.include).toContain("test")
  })
})

describe("example build (Phase 1 exit: the example app builds under Next)", () => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const rootScripts = (readJson("package.json") as Manifest).scripts ?? {}
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")

  it.each(workspaces("examples").map((e) => [e.manifest.name, e] as const))("%s has a build script", (_name, e) => {
    expect(e.manifest.scripts?.["build"]).toBe("next build")
  })

  it("pnpm run ci and the CI workflow both build the examples after the packages", () => {
    expect(rootScripts["build:examples"]).toBe(`pnpm -r --filter "./examples/*" run build`)
    expect(rootScripts["ci"]?.split(" && ")).toEqual([
      "pnpm run lint",
      "pnpm run check",
      "pnpm run test",
      "pnpm run size",
      "pnpm run smoke",
      "pnpm run smoke:source",
      "pnpm run pack:check",
      "pnpm run build:examples"
    ])
    expect(workflow).toContain("- run: pnpm run build:examples")
  })
})

describe("suite packages are peers (ADR-0006, #62)", () => {
  // One copy of core (and schema) per app: every package that imports another suite package
  // lists it under peerDependencies (`workspace:^`, rewritten to a real range on pack) and under
  // devDependencies (`workspace:*`, for the workspace link), never under dependencies.
  const imported = (p: Workspace): ReadonlyArray<string> => {
    const src = join(root, p.dir, "src")
    const files = sourceFiles(src)
    const names = files.flatMap((f) =>
      [...readFileSync(join(src, f), "utf8").matchAll(/from "(@friday-friday\/[\w-]+)/g)].map((m) => m[1] ?? "")
    )
    return [...new Set(names)].filter((n) => n !== p.manifest.name).toSorted()
  }
  const suite = (deps: Record<string, string> | undefined): ReadonlyArray<string> =>
    Object.keys(deps ?? {}).filter((d) => d.startsWith("@friday-friday/")).toSorted()

  it.each(packages.map((p) => [p.manifest.name, p] as const))(
    "%s lists no suite package under dependencies",
    (_n, p) => {
      expect(suite(p.manifest.dependencies)).toEqual([])
    }
  )

  it.each(packages.map((p) => [p.manifest.name, p] as const))(
    "%s peers exactly the suite packages it imports",
    (_n, p) => {
      expect(suite(p.manifest.peerDependencies)).toEqual(imported(p))
      for (const name of imported(p)) {
        expect(p.manifest.peerDependencies?.[name], name).toBe("workspace:^")
        expect(p.manifest.devDependencies?.[name], name).toBe("workspace:*")
      }
    }
  )
})

describe("AGENTS.md package map", () => {
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
  const map = agents.slice(
    agents.indexOf("## Package map"),
    agents.indexOf("\n## ", agents.indexOf("## Package map") + 1)
  )
  const all = [...packages, ...workspaces("tooling"), ...workspaces("examples")]

  it.each(all.map((w) => [w.dir, w] as const))("lists %s with its package name", (dir, w) => {
    expect(map).toContain(`\`${dir}\` — \`${w.manifest.name}\``)
  })

  it.each(packages.map((p) => [p.manifest.name, p] as const))("lists every public subpath of %s", (_name, p) => {
    const subpaths = Object.keys(p.manifest.exports ?? {}).filter(
      (k) =>
        k !== "." && k !== "./package.json" &&
        Object.values(p.manifest.exports?.[k] ?? {}).some((t) => t.startsWith("./dist/"))
    )
    const line = map.split("\n").find((l) => l.includes(`\`${p.dir}\``)) ?? ""
    for (const subpath of subpaths) expect(line).toContain(`\`${subpath.slice(1)}\``)
  })
})

describe("llms.txt package list (the agent-facing package map)", () => {
  // docs/documentation-guidelines.md §10: llms.txt is hand-maintained and nothing derives it. This
  // pins what that left out from 2026-11-17 to 2026-12-12 — the `effect` entry: every workspace
  // has a line starting "- `<name>` — ", under its package name or its directory. A line is
  // matched at its start, so prose quoting the form does not count. The content of the lines is
  // not checked.
  const lines = readFileSync(join(root, "llms.txt"), "utf8").split("\n")
  const all = [...packages, ...workspaces("tooling"), ...workspaces("examples")]
  const hasLine = (name: string): boolean => lines.some((line) => line.startsWith(`- \`${name}\` — `))

  it.each(all.map((w) => [w.dir, w] as const))("lists %s under its package name or its directory", (dir, w) => {
    const found = hasLine(w.manifest.name) || hasLine(dir)
    expect(
      found,
      `no line "- \`${w.manifest.name}\` — " or "- \`${dir}\` — " in llms.txt`
    ).toBe(true)
  })
})

describe("pure annotations (build hygiene)", () => {
  // The annotation marks the call after it. Elsewhere it marks nothing and the build refuses it
  // as INVALID_ANNOTATION: eight that only warned were removed on 2026-12-12, and since then the
  // build fails on one (strict-annotations.ts). This block is the quicker check.
  //
  // The two lists are what tsdown (Rolldown) accepted and reported when each form was built on
  // its own, measured 2026-12-14. Every other sample in this block was built the same way. Keep
  // them as they are: the gate is what the build says.
  const accepted = [
    `export const a = ${PURE} dual((x) => x)`,
    `export const b = ${PURE} taggedError(\n  "Forbidden"\n  <{ readonly required?: string }>()\n)`,
    `const c = ${PURE} new Widget()`,
    `const d = ${PURE} core.taggedError("Conflict")()`,
    `const e = ${PURE} fn?.()`,
    `const f = ${PURE} ns["k"]()`,
    `const g = ${PURE} (make())`,
    `const h = ${PURE} (() => {\n  work()\n})()`,
    `const r: T = ${PURE} make<T>()`,
    `const s: T = ${PURE} ns\n  .make()`,
    `const t: T = ${PURE} ns?.["k"]()`,
    `const u: T = ${PURE} ((make()))`,
    `const v: T = ${PURE} new Widget`,
    `const w: T = ${PURE} (0, make)()`,
    `const x: T = ${PURE} f() + 1`,
    `const ae: string = ${PURE} [1, 2].join("")`,
    `const af: T = ${PURE} ns?.\n  make()`,
    `const ag: unknown = ${PURE} fn?.\n  ()`
  ]
  const reported = [
    `export const i = ${PURE} <T, E>(x: T): T => x`,
    `export const j = ${PURE} async <T, E>(x: T): T => x`,
    `export const k = ${PURE} async (): Promise<T> => {\n  throw 1\n}`,
    `export const l = ${PURE} (\n  results: ReadonlyArray<unknown>\n) => results`,
    `export const n = ${PURE} (\n  (fn) => fn\n)`,
    `${PURE}\nfunction o() {}`,
    `const p: unknown = ${PURE} globalThis.createElement`,
    `const y: T = ${PURE} (0, make())`,
    `const z: T = ${PURE} void make()`,
    `const aa: T = ${PURE} tag\`x\``,
    `const ab: T = ${PURE} make()\`x\``,
    `const ac: T = ${PURE} (make(), 0)`,
    `const ad: T = ${PURE} await make()`,
    `const ah: T = ${PURE} ((make()), 0)`
  ]
  // The build accepts these and the gate reports them: a literal as the callee (an array literal
  // is read, these are not), and a function expression without its parentheses.
  const buildAccepts = [
    `const a: string = ${PURE} "x".trim()`,
    `const b: string = ${PURE} \`x\`.repeat(2)`,
    `const c: string = ${PURE} 1.5.toFixed()`,
    `const d: boolean = ${PURE} /x/.test("x")`,
    `const e: T = ${PURE} function f() {\n  return 1\n}()`
  ]
  // The build reports these and the gate accepts them: a sequence whose comma hides behind a cast,
  // and — the stripComments limit — an annotation after a regex literal with an apostrophe in it.
  const buildReports = [
    `const a: T = ${PURE} ((make()) as T, 0)`,
    `const re = /Can't reach server/\nexport const b: T = ${PURE} async () => 1`
  ]

  it("the stand-in is as long as the annotation, so positions carry over", () => {
    expect(PURE_STAND_IN.length).toBe(PURE.length)
  })

  it("accepts the shapes the build accepts", () => {
    for (const text of accepted) expect(misplacedPureAnnotations("a.ts", text), text).toEqual([])
    // `async` opens an arrow unless what follows its parameter list is neither `=>` nor a return type.
    expect(misplacedPureAnnotations("a.ts", `declare const async: (x: T) => T\nconst a = ${PURE} async(1)`)).toEqual(
      []
    )
  })

  it("reports the shapes the build reports, as file:line", () => {
    for (const text of reported) expect(misplacedPureAnnotations("a.ts", text), text).toEqual(["a.ts:1"])
    // What `toQueryFn` carried: the annotation on its second line.
    expect(misplacedPureAnnotations("a.ts", `export const m: T =\n  ${PURE}\n  ((fn) => fn) as T`)).toEqual([
      "a.ts:2"
    ])
  })

  it("pins where it is known to differ from the build; move a line only with a new measurement", () => {
    for (const text of buildAccepts) expect(misplacedPureAnnotations("a.ts", text), text).toEqual(["a.ts:1"])
    for (const text of buildReports) expect(misplacedPureAnnotations("a.ts", text), text).toEqual([])
  })

  it("an annotation quoted in prose or in a string is not code", () => {
    const quoted = [
      "// `/*#__PURE__*/` keeps each factory out of bundles that don't use it",
      `const a = "/*#__PURE__*/"`,
      `const b = "spelled /*#__PURE__*/ in the middle"`,
      "const c = `a ${x} /*#__PURE__*/ b`"
    ]
    for (const text of quoted) expect(misplacedPureAnnotations("a.ts", text), text).toEqual([])
  })
  it("reads through strings: what is inside them is blanked before the scan", () => {
    // Parentheses inside strings: the first would end an invoked expression early, the second hide its end.
    const text = "declare const f: (x: string) => string\n" +
      "const list = [\n" +
      "  f(\"x)\"),\n" +
      `  ${PURE} (fn) => fn,\n` +
      `  ${PURE} (() => ")}" )(),\n` +
      `  ${PURE} (() => ")}" ),\n` +
      "]\n"
    expect(misplacedPureAnnotations("a.ts", text)).toEqual(["a.ts:4", "a.ts:6"])
  })

  it("every annotation under packages/*/src is one the build accepts", () => {
    const misplaced = packages.flatMap((p) =>
      sourceFiles(join(p.dir, "src")).flatMap((file) =>
        misplacedPureAnnotations(`${p.dir}/src/${file}`, readFileSync(join(root, p.dir, "src", file), "utf8"))
      )
    )
    expect(misplaced, "each one is ignored by the bundler; the build refuses it, this is the quicker check").toEqual([])
  })
})

describe("the build refuses a pure annotation it cannot use", () => {
  // The quicker check above is known to differ from the build on nine forms, and two of those are
  // blind spots. The build itself is the gate: every tsdown config lists `strictAnnotations`, which
  // turns Rolldown's INVALID_ANNOTATION warning into a failed build, with the file and line.
  // Every package and the shipped tooling build with tsdown, and each needs a config: one that has
  // none fails here instead of being skipped.
  const built = [...packages.map((p) => p.dir), ...shippedTooling]
  /** The plugin objects in a tsdown config's `plugins` field, nested arrays included. */
  const pluginList = (plugins: unknown): ReadonlyArray<unknown> =>
    Array.isArray(plugins) ? plugins.flatMap(pluginList) : plugins === undefined ? [] : [plugins]
  /** What a config's default export is, for a message: tsdown also takes a function or a promise. */
  const kindOf = (value: unknown): string =>
    typeof value === "function" ?
      "a function"
      : typeof value === "object" && value !== null && "then" in value ?
      "a promise"
      : value === null || value === undefined ?
      String(value)
      : `a ${typeof value}`

  it("every package has a tsdown config, and the config lists the plugin itself", async () => {
    expect(built.length).toBeGreaterThan(0)
    for (const dir of built) {
      const shown = `${dir}/tsdown.config.ts`
      const file = join(root, shown)
      expect(existsSync(file), `${dir} has no tsdown.config.ts`).toBe(true)
      // Resolved, and matched by identity: a config and this test import the same module, so a
      // comment that mentions the plugin, or an object that only borrows its name, does not pass.
      // tsdown also takes an array of configs. A function or a promise of one is not read here.
      const config: unknown = (await import(file)).default
      for (const one of Array.isArray(config) ? config : [config]) {
        const readable = typeof one === "object" && one !== null && !("then" in one)
        expect(
          readable,
          `${shown} exports ${kindOf(one)}; this test reads a config object or an array of them`
        ).toBe(true)
        const plugins = readable && "plugins" in one ? one.plugins : undefined
        expect(pluginList(plugins), `${shown} does not list the ${strictAnnotations.name} plugin`).toContain(
          strictAnnotations
        )
      }
    }
  })

  it("a log entry is a failure exactly when Rolldown reports an unusable annotation", () => {
    expect(isUnusableAnnotation({ code: "INVALID_ANNOTATION", message: "ignored due to position" })).toBe(
      true
    )
    expect(isUnusableAnnotation({ code: "CIRCULAR_DEPENDENCY", message: "x" })).toBe(false)
    expect(isUnusableAnnotation({ message: "no code" })).toBe(false)
    expect(strictAnnotations.onLog).toBeTypeOf("function")
    // The name the coverage test's messages quote.
    expect(strictAnnotations.name).toBe("friday-friday:strict-annotations")
  })
})

describe("publish gate (#65, #51 story 22)", () => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const rootManifest = readJson("package.json") as Manifest
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")
  const tooling = readdirSync(join(root, "tooling"), { withFileTypes: true }).filter((d) => d.isDirectory())

  it("pnpm run ci and a CI job pack every package after building it", () => {
    expect(rootManifest.scripts?.["pack:check"]).toBe("node tooling/gates/src/publish-gate.ts")
    const ci = rootManifest.scripts?.["ci"]?.split(" && ") ?? []
    expect(ci.indexOf("pnpm run pack:check")).toBeGreaterThan(ci.indexOf("pnpm run size"))
    const job = workflow.slice(workflow.indexOf("\n  publish-check:"))
    expect(job).toMatch(/- run: pnpm run build\n\s+(#.*\n\s+)*- run: pnpm run pack:check\n/)
  })

  // CI must not fetch the gate's tools at run time (offline-safe after a frozen install).
  it.each(["publint", "@arethetypeswrong/cli"])("root devDependencies pin %s exactly", (tool) => {
    expect(rootManifest.devDependencies?.[tool]).toMatch(/^\d+\.\d+\.\d+$/)
  })

  // pnpm 12 swaps `publishConfig.exports` in on pack, so the workspace keeps the source condition
  // (vitest, tsconfig customConditions, smoke:source) and the tarball never names `src`.
  const shipped = workspaces("tooling").filter((w) => shippedTooling.includes(w.dir))

  it.each([...packages, ...shipped].map((p) => [p.manifest.name, p] as const))(
    "%s publishConfig.exports is its exports without the source condition",
    (_name, p) => {
      expect(p.manifest.publishConfig?.exports).toEqual(stripSource(p.manifest.exports ?? {}))
    }
  )

  it.each([...packages, ...workspaces("tooling")].map((w) => [w.dir, w] as const))(
    "%s has repository with its directory (npm provenance, IDEA §8)",
    (dir, w) => {
      expect(w.manifest.repository).toEqual(repository(dir))
    }
  )

  it.each(
    tooling.filter((d) => !shippedTooling.includes(`tooling/${d.name}`)).map((d) => [`tooling/${d.name}`] as const)
  )(
    "%s is not shipped: listed in notShipped, and private if it has a package.json",
    (dir) => {
      expect(notShipped[dir]?.length ?? 0).toBeGreaterThan(20)
      const path = join(root, dir, "package.json")
      // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
      if (existsSync(path)) expect((readJson(`${dir}/package.json`) as Manifest).private).toBe(true)
    }
  )

  // #44 decision 8: the eslint-plugin ships, the codemod stays internal.
  const note = "docs/decisions/2026-11-19-tooling-not-shipped.md"

  it("the codemod points at the shipping decision", () => {
    expect(existsSync(join(root, note))).toBe(true)
    expect(notShipped["tooling/codemods"]).toContain(note)
  })

  it("the shipping decision is recorded as decided", () => {
    expect(readFileSync(join(root, note), "utf8")).toMatch(/\*\*Status: decided/)
  })

  it.each(shippedTooling.map((dir) => [dir] as const))(
    "shipped %s is gated like a package: public, dist-only, built and smoked by the root scripts",
    (dir) => {
      expect(notShipped[dir]).toBeUndefined()
      // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
      const m = readJson(`${dir}/package.json`) as Manifest & { readonly files?: ReadonlyArray<string> }
      expect(m.private).toBeUndefined()
      expect(m.files).toEqual(["dist"])
      expect(m.scripts?.["build"]).toBe("tsdown")
      expect(m.scripts?.["smoke"]).toBe("node test/smoke.mjs")
      expect(existsSync(join(root, dir, "test", "smoke.mjs"))).toBe(true)
      for (const script of ["build", "smoke"]) {
        expect(rootManifest.scripts?.[script]).toContain(`--filter "./${dir}"`)
      }
    }
  )
})

describe("runtime-matrix smoke (#119, ADR-0004)", () => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const rootScripts = (readJson("package.json") as Manifest).scripts ?? {}
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")
  const names = packages.map((p) => p.manifest.name)

  it("root package.json wires smoke:bun / smoke:deno to the runner, outside `ci` (bun/deno are not everywhere)", () => {
    expect(rootScripts["smoke:bun"]).toBe("node tooling/gates/src/runtime-smoke.ts bun")
    expect(rootScripts["smoke:deno"]).toBe("node tooling/gates/src/runtime-smoke.ts deno run -A")
    expect((rootScripts["ci"] ?? "").split(" && ")).not.toContain("pnpm run smoke:bun")
  })

  it.each(packages.map((p) => [p.manifest.name, p] as const))(
    "%s has a test/smoke.mjs or is excluded from the runtime matrix",
    (name, p) => {
      expect(existsSync(join(root, p.dir, "test", "smoke.mjs")) || name in runtimeSmokeExcluded).toBe(true)
    }
  )

  it.each(Object.entries(runtimeSmokeExcluded))("runtime-excluded %s is a package, with a reason", (name, reason) => {
    expect(names).toContain(name)
    expect(reason.length).toBeGreaterThan(20)
  })

  it("the CI workflow runs smoke:bun / smoke:deno in one non-blocking matrix job that starts in parallel", () => {
    const job = workflow.slice(workflow.indexOf("\n  runtime-matrix:"))
    // No `needs:`: the job does not wait on another job (a failed publish gate must not skip it).
    expect(job).not.toMatch(/^\s*needs:/m)
    expect(job).toContain("continue-on-error: true # non-blocking until stable (#119)")
    expect(job).toContain(`- { name: "bun", script: "smoke:bun" }`)
    expect(job).toContain(`- { name: "deno", script: "smoke:deno" }`)
    expect(job).toContain("- name: Set up Bun")
    expect(job).toContain("uses: oven-sh/setup-bun@v2")
    expect(job).toContain("- name: Set up Deno")
    expect(job).toContain("uses: denoland/setup-deno@v2")
    expect(job).toContain("run: pnpm run ${{ matrix.runtime.script }}")
  })
})

describe("peer floors (IDEA §4 'lower bound = oldest in the CI matrix', #109)", () => {
  const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const rootManifest = readJson("package.json") as Manifest
  // The `peer-floor` job's matrix rows: `- pkg: <dir>` followed by `floor: <specs>` and an
  // optional `root_floor: <specs>` (#117, for peers the type-budget fixtures resolve from root).
  const rows = new Map(
    [...workflow.matchAll(/^ {10}- pkg: ([\w-]+)\n {12}floor: "?([^"\n]+)"?(?:\n {12}root_floor: "?([^"\n]+)"?)?$/gm)]
      .map(
        (m) => [m[1] ?? "", { floor: m[2] ?? "", rootFloor: m[3] }]
      )
  )
  /** `<name>@<version>` specs of a row, keyed by name (scoped names keep their leading `@`). */
  const specs = (floor: string): ReadonlyMap<string, string> =>
    new Map(floor.split(/\s+/).map((s) => [s.slice(0, s.lastIndexOf("@")), s.slice(s.lastIndexOf("@") + 1)]))
  /** `4.10` → `4.10.0`: a version or range bound padded to major.minor.patch. */
  const full = (v: string): string => [...v.split("."), "0", "0"].slice(0, 3).join(".")
  const framework = packages.flatMap((p) =>
    Object.entries(p.manifest.peerDependencies ?? {})
      .filter(([peer]) => !peer.startsWith("@friday-friday/"))
      .map(([peer, range]) => [`${p.manifest.name} → ${peer}`, p.dir.slice("packages/".length), peer, range] as const)
  )

  it("the CI workflow runs the peer-floor matrix: install, swap, check, the package's tests", () => {
    expect(workflow).toContain("run: pnpm add -D --filter \"@friday-friday/${{ matrix.pkg }}\" ${{ matrix.floor }}")
    expect(workflow).toContain("run: pnpm add -D -w ${{ matrix.root_floor }}")
    expect(workflow).toContain("run: pnpm exec vitest run \"packages/${{ matrix.pkg }}\"")
    expect(rows.size).toBeGreaterThan(0)
  })

  it.each(framework)("%s has a floor row whose version is the range's lower bound", (_label, dir, peer, range) => {
    // One lower bound per range: `^4.10`, `>=16.3 <18`; an `||` union would hide an untested arm.
    expect(range).not.toContain("||")
    const lower = /^(?:\^|~|>=)?(\d+(?:\.\d+){0,2})/.exec(range)?.[1]
    expect(lower, `unparseable range ${range}`).toBeDefined()
    const row = rows.get(dir)
    expect(row, `no peer-floor row for packages/${dir}`).toBeDefined()
    expect(specs(row?.floor ?? "").get(peer)).toBe(full(lower ?? ""))
  })

  // #117: a peer the type-budget fixtures resolve through the workspace root (a root
  // devDependency) must swap with the floor, or the fixture program types the adapter against the
  // floor and the fixture's own vendor import against the root pin - the mixed versions fail
  // `pnpm run check` on the mismatch.
  it.each(framework.filter(([, , peer]) => rootManifest.devDependencies?.[peer] !== undefined))(
    "%s floor row swaps the root pin too",
    (_label, dir, peer, range) => {
      const lower = /^(?:\^|~|>=)?(\d+(?:\.\d+){0,2})/.exec(range)?.[1]
      const row = rows.get(dir)
      expect(row?.rootFloor, `no root_floor in the packages/${dir} floor row`).toBeDefined()
      expect(specs(row?.rootFloor ?? "").get(peer)).toBe(full(lower ?? ""))
    }
  )

  // #118: the non-blocking hono-5 job moves the hono package's devDependency to 5.x. hono is a
  // root devDependency too (the type-budget fixture resolves it through the root), so the job
  // must move the root pin to the SAME version. Without that step the fixture program mixes
  // two hono versions and `pnpm run check` fails — which it did, in a local run of this job's
  // steps on the 2026-12-12 stack, after #117's fixture landed.
  it("the hono-5 job swaps the root hono pin with the package's, to the same version", () => {
    const job = workflow.slice(workflow.indexOf("\n  hono-5:"), workflow.indexOf("\n  test:"))
    expect(job).toContain("continue-on-error: true")
    const runs = [...job.matchAll(/^ {6}- run: (.+)$/gm)].map((m) => m[1] ?? "")
    const pkg = /^pnpm add -D --filter "@friday-friday\/hono" hono@(\S+)$/.exec(runs[1] ?? "")
    const root = /^pnpm add -D -w hono@(\S+)$/.exec(runs[2] ?? "")
    expect(runs[0]).toBe("pnpm install --frozen-lockfile")
    expect(pkg?.[1], "step 2 swaps the package's hono and names a version").toBeDefined()
    expect(root?.[1], "step 3 swaps the root hono pin and names a version").toBeDefined()
    expect(root?.[1]).toBe(pkg?.[1])
    expect(runs.slice(3)).toEqual(["pnpm run check", "pnpm exec vitest run packages/hono"])
  })

  it.each([...rows.keys()].map((dir) => [dir] as const))("floor row %s names a package with framework peers", (dir) => {
    expect(framework.some(([, d]) => d === dir)).toBe(true)
  })
})
