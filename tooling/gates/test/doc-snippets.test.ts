/**
 * Doc snippet gate (docs/documentation-guidelines.md §6 "Every example is real", §10): the fence
 * parser, the TSDoc comment reader, the error-to-document-line mapping on fixtures, and the gate
 * over the READMEs and source files it covers — `check` reports no failure for the real ones, so
 * an example that stops compiling fails `pnpm test`.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { check, commented, defaultReadmes, defaultSources, snippets, workspaces } from "../src/doc-snippets.ts"

const root = join(import.meta.dirname, "..", "..", "..")
/** Fixtures live under the root's git-ignored `node_modules`, so `check` can resolve suite packages for them. */
const scratch = mkdtempSync(join(root, "node_modules", ".doc-snippets-test-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
/**
 * A second, SHALLOWER name for the root, for `PWD`: what a shell hands down in a checkout reached
 * through a symlink (macOS's `/tmp` is `/private/tmp`). Measured with TypeScript 7.0.2: `tsc`
 * prints each error path relative to the directory `PWD` names, when that is its cwd under
 * another name, and keeps each file's own spelling — so a path spelled from the root comes back
 * `../..`-relative to a directory the gate cannot know, and resolves wrongly when that directory
 * is the shallower one. TypeScript 6.0.3 ignores `PWD` (measured the same way), so under it these
 * two tests pass with or without the fix. `undefined` where no such alias could be made (none
 * shallower than the root under `/tmp`, no symlink privilege for a directory): the tests that
 * need it are skipped.
 */
const alias = (() => {
  const depth = (path: string): number => path.split(sep).filter((part) => part !== "").length
  const link = join("/tmp", `fp-ts-sandbox1-alias-${process.pid}`)
  // Only a SHALLOWER name shows the defect; at equal depth or deeper the unfixed gate passes too.
  if (depth(link) >= depth(root)) return undefined
  try {
    symlinkSync(root, link)
  } catch {
    return undefined
  }
  return link
})()
afterAll(() => {
  if (alias !== undefined) unlinkSync(alias)
})

/** Runs `run` with `PWD` set to `alias`: the child `tsc` inherits it, as it would a shell's. */
const withAliasedPwd = (run: () => void): void => {
  const saved = process.env["PWD"]
  process.env["PWD"] = alias ?? ""
  try {
    run()
  } finally {
    if (saved === undefined) delete process.env["PWD"]
    else process.env["PWD"] = saved
  }
}

const doc = [
  "# Title",
  "",
  "```ts",
  "const a = 1",
  "```",
  "",
  "```json",
  "{ \"a\": 1 }",
  "```",
  "",
  "```tsx title=app.tsx",
  "export const el = <a />",
  "  ```",
  "",
  "```ts ignore",
  "not code",
  "```",
  "",
  "~~~ts",
  "```",
  "const b = 2",
  "~~~",
  "",
  "````ts",
  "```",
  "const c = 3",
  "````"
].join("\n")

describe("snippets (fence parser)", () => {
  it("returns the ts and tsx blocks in order, each with the line of its opening fence", () => {
    expect(snippets(doc)).toEqual([
      { fence: 3, tsx: false, lines: ["const a = 1"] },
      { fence: 11, tsx: true, lines: ["export const el = <a />"] },
      { fence: 19, tsx: false, lines: ["```", "const b = 2"] },
      { fence: 24, tsx: false, lines: ["```", "const c = 3"] }
    ])
  })

  it("skips other languages, and a block whose info string says ignore", () => {
    expect(snippets("```json\n{}\n```\n```sh\npnpm install\n```")).toEqual([])
    expect(snippets("```ts ignore\nnot code\n```")).toEqual([])
  })

  it("accepts the language in braces and words after it", () => {
    expect(snippets("```{ts} twoslash\nconst a = 1\n```")).toEqual([{ fence: 1, tsx: false, lines: ["const a = 1"] }])
  })

  it("an unclosed block runs to the end of the document", () => {
    expect(snippets("```ts\nconst a = 1")).toEqual([{ fence: 1, tsx: false, lines: ["const a = 1"] }])
  })
})

describe("README snippet gate", () => {
  it("covers the root README and every workspace README that exists", () => {
    const covered = defaultReadmes()
    expect(covered[0]).toBe("README.md")
    expect(covered.slice(1)).toEqual(
      workspaces().map((dir) => `${dir}/README.md`).filter((file) => covered.includes(file))
    )
  })

  it("covers every TypeScript source file of every workspace that has a src directory", () => {
    const sources = defaultSources()
    expect(sources.length).toBeGreaterThan(10)
    expect(sources).toContain("packages/core/src/index.ts")
    expect(sources).toContain("examples/next-app/src/app/page.tsx")
    expect(sources.every((file) => /^(packages|tooling|examples)\/[^/]+\/src\/.*\.tsx?$/.test(file))).toBe(true)
  })

  /** A README whose second block does not compile: the error belongs at line 10, its own. */
  const readmeFixture = (): string => {
    const readme = join(scratch, "README.md")
    writeFileSync(
      readme,
      [
        "# Fixture",
        "",
        "```ts",
        "import { ok } from \"@friday-friday/core\"",
        "",
        "export const a = ok(1)",
        "```",
        "",
        "```ts",
        "export const b: string = a",
        "```",
        ""
      ].join("\n")
    )
    return relative(root, readme)
  }

  it("typechecks one README's blocks as one module and reports an error at the README's own line", () => {
    const file = readmeFixture()
    const result = check([file])
    expect(result.files).toEqual([file])
    expect(result.blocks).toBe(2)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatch(new RegExp(`^${file.replaceAll(".", "\\.")}:10:\\d+ - error TS2322: `))
    // The generated module is gone once the run ends.
    expect(check([file]).blocks).toBe(2)
  })

  it.skipIf(alias === undefined)("reports the README's own line when the checkout is reached through a symlink", () => {
    const file = readmeFixture()
    withAliasedPwd(() => {
      const result = check([file])
      expect(result.failures).toHaveLength(1)
      expect(result.failures[0]).toMatch(new RegExp(`^${file.replaceAll(".", "\\.")}:10:\\d+ - error TS2322: `))
    })
  })
})

describe("TSDoc @example gate", () => {
  it("reads a source file's block comments as markdown and blanks everything else, keeping line numbers", () => {
    const source = [
      "import { ok } from \"./internal.ts\"", // 1: code
      "", // 2
      "/** Builds one.", // 3: opens a TSDoc block
      " *", // 4
      " * @example", // 5
      " * ```ts", // 6
      " * const a = 1", // 7
      " * ```", // 8
      " */", // 9: closes it
      "export const one = () => ok(1) // not a fence: ```ts", // 10: code
      "", // 11
      "const s = \"/* not a doc comment */\"", // 12: an ordinary comment inside code is not opened
      "/** One line. */", // 13: opens and closes on one line
      "```ts", // 14: a fence in CODE is not a snippet
      "not checked",
      "```"
    ]
    expect(commented(source.join("\n"))).toEqual([
      "",
      "",
      "Builds one.",
      "",
      "@example",
      "```ts",
      "const a = 1",
      "```",
      "",
      "",
      "",
      "",
      "One line.",
      "",
      "",
      ""
    ])
  })

  /** A source whose second `@example` does not compile: the error belongs at line 15, its own. */
  const sourceFixture = (): string => {
    const file = join(scratch, "src", "index.ts")
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(
      file,
      [
        "import { ok } from \"@friday-friday/core\"",
        "",
        "/**",
        " * @example",
        " * ```ts",
        " * import { ok } from \"@friday-friday/core\"",
        " * const r = ok(1)",
        " * ```",
        " */",
        "export const one = (): number => ok(1).value",
        "",
        "/**",
        " * @example",
        " * ```ts",
        " * const r: string = 42",
        " * ```",
        " */",
        "export const two = (): number => 2"
      ].join("\n")
    )
    return relative(root, file)
  }

  it("typechecks each @example block of a source file as its own module, at the source's own line", () => {
    const result = check([sourceFixture()])
    expect(result.blocks).toBe(2)
    // Two examples each declaring `r` is fine: they are independent modules.
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatch(/^node_modules\/\.doc-snippets-test-[^/]+\/src\/index\.ts:15:7 - error TS2322: /)
  })

  it.skipIf(alias === undefined)("reports the source's own line when the checkout is reached through a symlink", () => {
    withAliasedPwd(() => {
      const result = check([sourceFixture()])
      expect(result.failures).toHaveLength(1)
      expect(result.failures[0]).toMatch(
        /^node_modules\/\.doc-snippets-test-[^/]+\/src\/index\.ts:15:7 - error TS2322: /
      )
    })
  })

  it("every snippet in the covered READMEs and source files typechecks against the workspace", () => {
    const result = check([...defaultReadmes(), ...defaultSources()])
    expect(result.failures, result.failures.join("\n\n")).toEqual([])
  })
})
