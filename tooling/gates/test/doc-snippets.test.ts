/**
 * README snippet gate (docs/documentation-guidelines.md §6 "Every example is real", §10): the
 * fence parser, the error-to-README-line mapping on a fixture, and the gate over the READMEs it
 * covers — `check` reports no failure for the real READMEs, so an example that stops compiling
 * fails `pnpm test`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { check, defaultReadmes, snippets, workspaces } from "../src/doc-snippets.ts"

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
    expect(result.readmes).toEqual([file])
    expect(result.blocks).toBe(2)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatch(new RegExp(`^${file.replaceAll(".", "\\.")}:10:\\d+ - error TS2322: `))
    // The generated module is gone once the run ends.
    expect(check([file]).blocks).toBe(2)
  })

  it("every snippet in the covered READMEs typechecks against the workspace", () => {
    const result = check(defaultReadmes())
    expect(result.failures, result.failures.join("\n\n")).toEqual([])
  })
})
