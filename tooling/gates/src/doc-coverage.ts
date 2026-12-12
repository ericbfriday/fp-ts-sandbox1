/**
 * Doc coverage (docs/documentation-guidelines.md §5 "Every export gets a doc comment before it
 * lands"; §10's docs-coverage gate).
 *
 *   node tooling/gates/src/doc-coverage.ts [<source file>...]
 *
 * Every exported declaration in a `packages/*` or `tooling/*` workspace's `src` carries a doc
 * comment directly above its first declaration: the block comment ending on the nearest non-blank
 * line above (lint directives may sit between). Declared once per name — a group of overloads, or a
 * value and its twin type, is documented on the first. The comment must say something: a line of
 * prose, not only `@` tags. Each export without one is reported at its line and the run exits 1.
 * With no arguments every such source file is scanned (`pnpm run docs:coverage`).
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { workspaces } from "./doc-snippets.ts"

const root = join(import.meta.dirname, "..", "..", "..")

/** `export const x`, `export function f`, `export default plugin`… at the top level of a module. */
const DECLARATION =
  /^export\s+default\b|^export\s+(?:async\s+)?(?:abstract\s+)?(?:const|let|var|function|type|interface|class)\s+([A-Za-z_$][\w$]*)/
/** `export { a, b } from "…"`: one statement, named by its own text. */
const LIST = /^export\s*\{[^}]*\}/
/** An oxlint or ESLint directive, which may sit between a doc comment and what it documents. */
const DIRECTIVE = /^\s*\/\/\s*(?:oxlint|eslint)-disable\b/

export interface Export {
  readonly name: string
  /** 1-based line of the export statement. */
  readonly line: number
  /** The text of the doc comment above it; `undefined` when there is none, or it holds only tags. */
  readonly doc: string | undefined
}

/** The line that opens the doc block closing on line `close`, or `undefined` when it is not a doc block. */
const opener = (lines: ReadonlyArray<string>, close: number): number | undefined => {
  for (let i = close; i >= 0; i--) {
    const line = lines[i] ?? ""
    const at = line.lastIndexOf("/*")
    // The comment closing here is a doc block only if its own opener is `/**`.
    if (at !== -1) return line.slice(at, at + 3) === "/**" ? i : undefined
    // Another comment's closer above, with no opener in between: not one block.
    if (/\*\//.test(line) && i !== close) return undefined
  }
  return undefined
}

/** `true` when the comment has a line of prose: text that is neither empty nor a `@tag`. */
const hasProse = (doc: string): boolean =>
  doc.split("\n").some((line) => {
    const text = line.replace(/^\s*\*?\s?/, "").trim()
    return text !== "" && !text.startsWith("@")
  })

/** The doc comment above the statement on `lines[index]`, when it says something. */
const docAbove = (lines: ReadonlyArray<string>, index: number): string | undefined => {
  let i = index - 1
  while (i >= 0 && (lines[i]?.trim() === "" || DIRECTIVE.test(lines[i] ?? ""))) i--
  const last = lines[i] ?? ""
  if (i < 0 || !/\*\/\s*$/.test(last)) return undefined
  const start = opener(lines, i)
  if (start === undefined) return undefined
  const doc = lines.slice(start, i + 1).join("\n").replace(/^\s*\/\*\*/, "").replace(/\*\/\s*$/, "")
  return hasProse(doc) ? doc : undefined
}

/** A module's exports, in order, each with the doc comment above its first declaration. */
export const exportsOf = (source: string): ReadonlyArray<Export> => {
  const lines = source.split("\n")
  const found: Array<Export> = []
  for (const [index, line] of lines.entries()) {
    // `export default …` names no identifier; the export is simply "default".
    const name = DECLARATION.exec(line)?.[1] ??
      (DECLARATION.test(line) ? "default" : LIST.test(line) ? line.trim() : undefined)
    if (name !== undefined && !found.some((e) => e.name === name)) {
      found.push({ name, line: index + 1, doc: docAbove(lines, index) })
    }
  }
  return found
}

/** The exports of `source` that have no doc comment, or one that holds only tags. */
export const undocumented = (source: string): ReadonlyArray<Export> =>
  exportsOf(source).filter((e) => e.doc === undefined)

/** Every TypeScript source file of every `packages/*` and `tooling/*` workspace, relative to the repo root. */
export const defaultSources = (): ReadonlyArray<string> =>
  workspaces()
    .filter((dir) => !dir.startsWith("examples/") && existsSync(join(root, dir, "src")))
    .flatMap((dir) =>
      readdirSync(join(root, dir, "src"), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => `${dir}/src/${file}`)
    )
    .toSorted()

const main = (): void => {
  const args = process.argv.slice(2)
  const files = args.length === 0 ? defaultSources() : args.map((file) => relative(root, resolve(file)))
  const missing = files.flatMap((file) =>
    undocumented(readFileSync(join(root, file), "utf8")).map((e) => `${file}:${e.line}  ${e.name}`)
  )
  const total = files.reduce((n, file) => n + exportsOf(readFileSync(join(root, file), "utf8")).length, 0)
  if (missing.length > 0) {
    console.error(missing.join("\n"))
    console.error(`\ndoc-coverage: FAIL — ${missing.length} of ${total} exports have no doc comment`)
    process.exit(1)
  }
  console.log(`doc-coverage: ok — ${total} exports in ${files.length} file(s), all documented`)
}

if (import.meta.main) main()
