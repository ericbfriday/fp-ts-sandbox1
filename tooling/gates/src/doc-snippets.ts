/**
 * Doc snippet check (docs/documentation-guidelines.md §6 "Every example is real", §10).
 *
 *   node tooling/gates/src/doc-snippets.ts [<file>...]     (pnpm run docs:check)
 *
 * Two kinds of document are checked, both by typechecking their fenced ```ts / ```tsx blocks
 * against the workspace's real types:
 * - a README: its blocks are concatenated, in document order, into one module, so later blocks
 *   may use earlier blocks' declarations, the way a tutorial reads;
 * - TypeScript source in the `src` directory of every workspace: each ```ts block inside a TSDoc
 *   block comment (an `@example`) is a module of its own, because examples are independent.
 *
 * Suite packages resolve through each manifest's `@friday-friday/source` entries, so `src` is what
 * compiles; vendor peers resolve from the document's own directory, the way that package's tests
 * see them. `// @ts-expect-error` inside a block is verified like any other code, so a "this must
 * not compile" example stays true; a block whose info string contains `ignore` is skipped and must
 * say why in the document itself.
 *
 * Each error is reported at the document's own line (`packages/x/README.md:12:3 - error TS2322: …`).
 * With no arguments, every `README.md` under `packages/*`, `tooling/*` and `examples/*` plus the
 * root one, and every source file, is checked. Exits 1 on any error. The generated modules and
 * tsconfig live under `node_modules/.doc-snippets-<pid>/` and are removed when the run ends.
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, relative, resolve } from "node:path"
import { sourceFiles } from "./files.ts"

const root = join(import.meta.dirname, "..", "..", "..")
const condition = "@friday-friday/source"
const groups = ["packages", "tooling", "examples"] as const
/**
 * A document's module goes inside its package's own (git-ignored) `node_modules`, so bare imports
 * resolve as that package's tests see them. Named per process, so two runs (a test worker and an
 * author's `pnpm run docs:check`) never share a scratch directory.
 */
const scratch = ["node_modules", `.doc-snippets-${process.pid}`] as const
const banner = "// ----- block "
const isSource = (file: string): boolean => /\.tsx?$/.test(file)

export interface Snippet {
  /** 1-based line of the fence that opens the block. */
  readonly fence: number
  readonly tsx: boolean
  readonly lines: ReadonlyArray<string>
}

/**
 * The ```ts / ```tsx blocks of a document, in order. The info string may carry more words after
 * the language; `ignore` leaves the block out (for an illustration that cannot compile).
 */
export const snippets = (document: string | ReadonlyArray<string>): ReadonlyArray<Snippet> => {
  const found: Array<Snippet> = []
  let open:
    | {
      readonly mark: string
      readonly keep: boolean
      readonly tsx: boolean
      readonly fence: number
      readonly body: Array<string>
    }
    | undefined
  for (const [index, line] of (typeof document === "string" ? document.split("\n") : document).entries()) {
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*(.*)$/.exec(line)
    const mark = fence?.[1] ?? ""
    if (open === undefined) {
      if (fence === null) continue
      const words = fence[2]?.trim().split(/\s+/) ?? []
      const lang = (words[0] ?? "").replace(/[{}]/g, "").toLowerCase()
      const tsx = lang === "tsx"
      open = { mark, keep: tsx || (lang === "ts" && !words.includes("ignore")), tsx, fence: index + 1, body: [] }
      continue
    }
    // A fence of the same character, at least as long, with no info string, closes the block.
    if (!(mark.startsWith(open.mark[0] ?? "`") && mark.length >= open.mark.length && fence?.[2]?.trim() === "")) {
      open.body.push(line)
      continue
    }
    if (open.keep) found.push({ fence: open.fence, tsx: open.tsx, lines: open.body })
    open = undefined
  }
  // A block left open runs to the end of the document, which is how Markdown renders it.
  if (open?.keep === true) found.push({ fence: open.fence, tsx: open.tsx, lines: open.body })
  return found
}

/**
 * A source file as the fence parser sees it: the text inside TSDoc block comments with the leading
 * ` * ` removed, and an empty line for every other line — so an `@example` fence is found where it
 * stands and its line number still points into the source.
 */
export const commented = (source: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  let open = false
  for (const line of source.split("\n")) {
    if (open) {
      // The comment's own text with its ` * ` margin off; a margin-only line (the closing ` */`) is empty.
      const end = line.indexOf("*/")
      const text = (end === -1 ? line : line.slice(0, end)).replace(/^\s*\* ?/, "")
      out.push(text.trim() === "" ? "" : text)
      if (end !== -1) open = false
      continue
    }
    const start = line.indexOf("/**")
    const end = start === -1 ? -1 : line.indexOf("*/", start + 3)
    out.push(start === -1 ? "" : line.slice(start + 3, end === -1 ? undefined : end).trim())
    open = start !== -1 && end === -1
  }
  return out
}

/** Every workspace directory (one with a package.json) under `groups`, relative to the repo root. */
export const workspaces = (): ReadonlyArray<string> =>
  groups.flatMap((group) =>
    readdirSync(join(root, group), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(root, group, d.name, "package.json")))
      .map((d) => `${group}/${d.name}`)
  )

/** Every README the gate covers: the root one and one per workspace that has it, relative to the repo root. */
export const defaultReadmes = (): ReadonlyArray<string> =>
  ["README.md", ...workspaces().map((dir) => `${dir}/README.md`)].filter((file) => existsSync(join(root, file)))

/** Every TypeScript source file of every workspace that has a `src` directory, relative to the repo root. */
export const defaultSources = (): ReadonlyArray<string> =>
  workspaces()
    .filter((dir) => existsSync(join(root, dir, "src")))
    .flatMap((dir) => sourceFiles(join(root, dir, "src")).map((file) => `${dir}/src/${file}`))
    .toSorted()

interface Module {
  readonly doc: string
  /** Path relative to the repo root. */
  readonly path: string
  readonly blocks: number
  readonly source: string
  /** Document line of each line of `source` (`undefined` on the lines this tool adds). */
  readonly at: ReadonlyArray<number | undefined>
}

/** A document's snippets as one module: a README's blocks in order, or a single `@example` block. */
const moduleOf = (doc: string, parts: ReadonlyArray<Snippet>, n: number): Module => {
  const tsx = parts.some((part) => part.tsx)
  const source: Array<string> = [`// Generated from ${doc} by tooling/gates/src/doc-snippets.ts. Do not edit.`]
  const at: Array<number | undefined> = [undefined]
  for (const [i, part] of parts.entries()) {
    source.push("", `${banner}${i + 1} (${doc}:${part.fence}) -----`)
    at.push(undefined, undefined)
    for (const [j, line] of part.lines.entries()) {
      source.push(line)
      at.push(part.fence + 1 + j)
    }
  }
  const stem = basename(doc).replace(/\.(md|tsx?)$/, "")
  return {
    doc,
    path: join(dirname(doc), ...scratch, `${stem}${n > 0 ? `-${n}` : ""}${tsx ? ".tsx" : ".ts"}`),
    blocks: parts.length,
    source: source.join("\n") + "\n",
    at
  }
}

interface Manifest {
  readonly name: string
  readonly exports?: Readonly<Record<string, string | Readonly<Record<string, string>>>>
}

/** `@friday-friday/<package><subpath>` -> the `src` file its source condition names, for every workspace. */
const sourcePaths = (configDir: string): Readonly<Record<string, ReadonlyArray<string>>> =>
  Object.fromEntries(
    workspaces().flatMap((dir) => {
      // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
      const manifest = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as Manifest
      return Object.entries(manifest.exports ?? {}).flatMap(([subpath, target]) => {
        const file = typeof target === "string" ? undefined : target[condition]
        return file === undefined
          ? []
          : [[manifest.name + subpath.slice(1), [relative(configDir, join(root, dir, file))]]]
      })
    })
  )

const tscBin = (): string => {
  const pkgPath = createRequire(join(root, "package.json")).resolve("typescript/package.json")
  // oxlint-disable-next-line no-unsafe-type-assertion -- typescript's package.json declares `bin.tsc`
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin: { tsc: string } }
  return join(dirname(pkgPath), pkg.bin.tsc)
}

/** `file(line,col): error TS1234: message` plus the indented lines that continue the message. */
const errors = (
  out: string
): ReadonlyArray<{ readonly file: string; readonly line: number; readonly column: number; readonly text: string }> => {
  const found: Array<{ file: string; line: number; column: number; text: string }> = []
  for (const line of out.split("\n")) {
    const head = /^(.+?)\((\d+),(\d+)\): error (TS\d+: .*)$/.exec(line)
    if (head !== null) {
      found.push({ file: head[1] ?? "", line: Number(head[2]), column: Number(head[3]), text: head[4] ?? "" })
    } else if (/^ +\S/.test(line)) {
      const last = found.at(-1)
      if (last !== undefined) found[found.length - 1] = { ...last, text: `${last.text}\n    ${line}` }
    }
  }
  return found
}

export interface Result {
  readonly files: ReadonlyArray<string>
  readonly blocks: number
  /** One entry per type error, at the document's own line; empty when every snippet compiles. */
  readonly failures: ReadonlyArray<string>
}

/**
 * Typechecks the ```ts / ```tsx blocks of each document: a README's as one module, a source
 * file's `@example` blocks as one module each. `failures` is empty when they all compile.
 */
export const check = (files: ReadonlyArray<string>): Result => {
  const modules = files.flatMap((file) => {
    const text = readFileSync(join(root, file), "utf8")
    const parts = snippets(isSource(file) ? commented(text) : text)
    // A source file's examples are independent; a README's read as one tutorial.
    return isSource(file)
      ? parts.map((_, i) => moduleOf(file, [parts[i]!], i))
      : parts.length === 0
      ? []
      : [moduleOf(file, parts, 0)]
  })
  const failures: Array<string> = []
  if (modules.length === 0) return { files, blocks: 0, failures }
  const configDir = join(root, ...scratch)
  const config = join(configDir, "tsconfig.json")
  /** `node_modules` directories this run created, removed when it ends. */
  const created: Array<string> = []
  try {
    for (const module of modules) {
      // A document outside every workspace has no `node_modules` to host its module: created for the run, removed after.
      const host = join(root, dirname(module.doc), "node_modules")
      if (!existsSync(host)) {
        created.push(host)
        mkdirSync(host, { recursive: true })
      }
      mkdirSync(dirname(join(root, module.path)), { recursive: true })
      writeFileSync(join(root, module.path), module.source)
    }
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      config,
      JSON.stringify({
        extends: relative(configDir, join(root, "tsconfig.base.json")),
        compilerOptions: {
          // A document's declarations are examples, not exports.
          isolatedDeclarations: false,
          declaration: false,
          jsx: "react-jsx",
          typeRoots: [relative(configDir, join(root, "node_modules", "@types"))],
          paths: sourcePaths(configDir)
        },
        files: modules.map((module) => relative(configDir, join(root, module.path)))
      })
    )
    // `tsc` prints each error path relative to the directory `PWD` names, when that is its cwd
    // under another name (else its physical cwd; TypeScript 7.0.2, measured), and keeps the
    // spelling a file was given.
    // This tool spells paths from `root`. A shell in a checkout reached through a symlink (macOS's
    // `/tmp` is `/private/tmp`) hands down the other spelling, and the two then disagree: the
    // error is reported at the generated module's line, under a path that resolves nowhere.
    const run = spawnSync(process.execPath, [tscBin(), "-p", config, "--pretty", "false"], {
      cwd: root,
      env: { ...process.env, PWD: root },
      encoding: "utf8"
    })
    const blocks = modules.reduce((n, m) => n + m.blocks, 0)
    if (run.status === 0) return { files, blocks, failures }
    for (const error of errors(run.stdout)) {
      const path = relative(root, resolve(root, error.file))
      const module = modules.find((m) => m.path === path)
      // A message on a line this tool added (a block separator) belongs to the block's fence.
      const line = module?.at.slice(0, error.line).findLast((at) => at !== undefined)
      failures.push(`${module?.doc ?? path}:${line ?? error.line}:${error.column} - error ${error.text}`)
    }
    if (failures.length === 0) {
      failures.push(`tsc exited ${run.status} without a located error:\n${run.stdout}${run.stderr}`.trimEnd())
    }
    return { files, blocks, failures }
  } finally {
    for (const module of modules) rmSync(join(root, dirname(module.path)), { recursive: true, force: true })
    for (const host of created) rmSync(host, { recursive: true, force: true })
    rmSync(configDir, { recursive: true, force: true })
  }
}

const main = (): void => {
  const args = process.argv.slice(2)
  const result = check(
    args.length === 0 ? [...defaultReadmes(), ...defaultSources()] : args.map((file) => relative(root, resolve(file)))
  )
  if (result.failures.length > 0) {
    console.error(result.failures.join("\n\n"))
    console.error(`\ndoc-snippets: FAIL — ${result.failures.length} error(s) in doc snippets`)
    process.exit(1)
  }
  console.log(`doc-snippets: ok — ${result.files.length} file(s), ${result.blocks} snippet block(s) typechecked`)
}

if (import.meta.main) main()
