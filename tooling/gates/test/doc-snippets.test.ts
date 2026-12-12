/**
 * Doc snippet gate (docs/documentation-guidelines.md §6 "Every example is real", §10): the fence
 * parser, the TSDoc comment reader, the error-to-document-line mapping on fixtures, and the gate
 * over the READMEs and source files it covers — `check` reports no failure for the real ones, so
 * an example that stops compiling fails `pnpm test`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { check, commented, defaultReadmes, defaultSources, snippets, workspaces } from "../src/doc-snippets.ts"

const root = join(import.meta.dirname, "..", "..", "..")
/** Fixtures live under the root's git-ignored `node_modules`, so `check` can resolve suite packages for them. */
const scratch = mkdtempSync(join(root, "node_modules", ".doc-snippets-test-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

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

  it("typechecks one README's blocks as one module and reports an error at the README's own line", () => {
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
    const file = relative(root, readme)
    const result = check([file])
    expect(result.files).toEqual([file])
    expect(result.blocks).toBe(2)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatch(new RegExp(`^${file.replaceAll(".", "\\.")}:10:\\d+ - error TS2322: `))
    // The generated module is gone once the run ends.
    expect(check([file]).blocks).toBe(2)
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

  it("typechecks each @example block of a source file as its own module, at the source's own line", () => {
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
    const result = check([relative(root, file)])
    expect(result.blocks).toBe(2)
    // Two examples each declaring `r` is fine: they are independent modules.
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatch(/^node_modules\/\.doc-snippets-test-[^/]+\/src\/index\.ts:15:7 - error TS2322: /)
  })

  it("every snippet in the covered READMEs and source files typechecks against the workspace", () => {
    const result = check([...defaultReadmes(), ...defaultSources()])
    expect(result.failures, result.failures.join("\n\n")).toEqual([])
  })
})
