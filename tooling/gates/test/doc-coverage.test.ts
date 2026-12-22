/**
 * Doc coverage (docs/documentation-guidelines.md §5, §10): the export scanner on a fixture, the
 * files it scans, and — the gate — that every export of the real tree has a doc comment, so an
 * export that lands without one fails `pnpm test`.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { defaultSources, exportsOf, undocumented } from "../src/doc-coverage.ts"
import { workspaces } from "../src/doc-snippets.ts"

const root = join(import.meta.dirname, "..", "..", "..")

const fixture = [
  "/** One line. */", // 1
  "export const a = 1", // 2
  "export type a = typeof a", // 3: a twin type is documented on the value
  "", // 4
  "export const bare = 2", // 5: no doc comment
  "", // 6
  "/**", // 7
  " * Overloads are documented once, on the first.", // 8
  " */", // 9
  "export function f(x: string): number", // 10
  "export function f(x: number): string", // 11: a later overload needs none
  "", // 12
  "/**", // 13
  " * A lint directive may sit between the doc comment and what it documents.", // 14
  " */", // 15
  "// oxlint-disable-next-line no-unsafe-type-assertion -- fixture", // 16
  "export const directed = 3 as unknown", // 17
  "", // 18
  "/* An ordinary comment is not a doc comment. */", // 19
  "export const noted = 4", // 20
  "", // 21
  "/**", // 22
  " * @param x Only a tag, which says nothing on its own.", // 23
  " */", // 24
  "export const tagged = (x: number) => x", // 25
  "", // 26
  "/** Re-exported. */", // 27
  "export { a as renamed } from \"./other.ts\"", // 28
  "", // 29
  "export const twin = 5", // 30: documented only on its LATER declaration, which does not count
  "/** Too late to document `twin`. */", // 31
  "export type twin = typeof twin", // 32
  "", // 33
  "/** Default. */", // 34
  "export default a" // 35
].join("\n")

describe("doc coverage (export scanner)", () => {
  it("lists each export once, at its first declaration", () => {
    expect(exportsOf(fixture).map(({ name, line }) => [name, line])).toEqual([
      ["a", 2],
      ["bare", 5],
      ["f", 10],
      ["directed", 17],
      ["noted", 20],
      ["tagged", 25],
      ["export { a as renamed } from \"./other.ts\"", 28],
      ["twin", 30],
      ["default", 35]
    ])
  })

  it("is missing exactly the exports without a doc comment that says something", () => {
    expect(undocumented(fixture).map(({ name, line }) => [name, line])).toEqual([
      ["bare", 5],
      ["noted", 20],
      ["tagged", 25],
      ["twin", 30]
    ])
  })

  it("keeps the doc comment's own text", () => {
    const directed = exportsOf(fixture).find((e) => e.name === "directed")?.doc
    expect(directed).toBe("\n * A lint directive may sit between the doc comment and what it documents.\n ")
  })
})

describe("doc coverage", () => {
  it("scans every TypeScript source file of every packages/* and tooling/* workspace, and no example", () => {
    const sources = defaultSources()
    expect(sources).toContain("packages/core/src/index.ts")
    expect(sources).toContain("packages/core/src/wire.ts")
    expect(sources).toContain("tooling/eslint-plugin/src/index.ts")
    expect(sources.filter((file) => file.startsWith("examples/"))).toEqual([])
    expect(sources.every((file) => /^(packages|tooling)\/[^/]+\/src\/.*\.tsx?$/.test(file))).toBe(true)
    // No workspace can drop out of the list silently: the directories scanned are exactly every
    // non-example workspace that has a `src` (the pin the snippet gate has one file over).
    const scanned = sources.map((file) => file.split("/").slice(0, 2).join("/"))
    expect([...new Set(scanned)].toSorted()).toEqual(
      workspaces()
        .filter((dir) => !dir.startsWith("examples/") && existsSync(join(root, dir, "src")))
        .toSorted()
    )
  })

  it("has a doc comment on every export of every packages/* and tooling/* workspace", () => {
    const missing = defaultSources().flatMap((file) =>
      undocumented(readFileSync(join(root, file), "utf8")).map((e) => `${file}:${e.line}  ${e.name}`)
    )
    expect(missing).toEqual([])
  })
})
