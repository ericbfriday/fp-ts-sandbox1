/**
 * The shared source walker: it lists TypeScript files recursively and never enters `node_modules`,
 * where the doc gates write (and delete) their generated modules while tests run in parallel.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { sourceFiles } from "../src/files.ts"

// The fixture lives under the root's git-ignored `node_modules`, so it never reaches the tree.
const scratch = mkdtempSync(join(import.meta.dirname, "..", "..", "..", "node_modules", ".files-test-"))
const tree = join(scratch, "src")
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const make = (file: string): void => {
  mkdirSync(join(tree, file, ".."), { recursive: true })
  writeFileSync(join(tree, file), "export const x = 1\n")
}

describe("sourceFiles", () => {
  make("index.ts")
  make("deep/nested/page.tsx")
  make("notes.md")
  make("compiled.js")
  make("node_modules/.doc-snippets-4242/index-1.ts")
  make("deep/node_modules/dep/index.ts")

  it("lists .ts and .tsx files recursively, relative and sorted, with `/` separators", () => {
    expect(sourceFiles(tree)).toEqual(["deep/nested/page.tsx", "index.ts"])
  })

  it("returns nothing for a directory without TypeScript files", () => {
    const empty = join(scratch, "empty")
    mkdirSync(empty)
    expect(sourceFiles(empty)).toEqual([])
  })
})
