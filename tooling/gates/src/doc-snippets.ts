/**
 * README snippet check (docs/documentation-guidelines.md §6 "Every example is real", §10).
 *
 *   node tooling/gates/src/doc-snippets.ts [<markdown file>...]     (pnpm run docs:check)
 *
 * Every fenced ```ts / ```tsx block of a README is concatenated, in document order, into one
 * module per README and typechecked against the workspace's real types. Suite packages resolve
 * through each manifest's `@friday-friday/source` entries, so `src` is what compiles; vendor peers
 * resolve from the README's own directory, the way that package's tests see them. Later blocks may
 * use earlier blocks' declarations, the way a tutorial reads. `// @ts-expect-error` inside a block
 * is verified like any other code, so a "this must not compile" example stays true; a block whose
 * info string contains `ignore` is skipped and must say why in the README itself.
 *
 * Each error is reported at the README's own line (`packages/x/README.md:12:3 - error TS2322: …`).
 * With no arguments, every `README.md` under `packages/*`, `tooling/*` and `examples/*` plus the
 * root one is checked. Exits 1 on any error. The generated modules and tsconfig live under
 * `node_modules/.doc-snippets-<pid>/` and are removed when the run ends.
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, relative, resolve } from "node:path"

const root = join(import.meta.dirname, "..", "..", "..")
const condition = "@friday-friday/source"
const groups = ["packages", "tooling", "examples"] as const
/**
 * A README's module goes inside its own (git-ignored) `node_modules`, so bare imports resolve as
 * that package's tests see them. Named per process, so two runs (a test worker and an author's
 * `pnpm run docs:check`) never share a scratch directory.
 */
const scratch = ["node_modules", `.doc-snippets-${process.pid}`] as const
const banner = "// ----- block "

export interface Snippet {
  /** 1-based line of the fence that opens the block. */
  readonly fence: number
  readonly tsx: boolean
  readonly lines: ReadonlyArray<string>
}

/**
 * The ```ts / ```tsx blocks of a markdown document, in order. The info string may carry more words
 * after the language; `ignore` leaves the block out (for an illustration that cannot compile).
 */
export const snippets = (markdown: string): ReadonlyArray<Snippet> => {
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
  for (const [index, line] of markdown.split("\n").entries()) {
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

/** Every workspace directory (one with a package.json) under `groups`, relative to the repo root. */
export const workspaces = (): ReadonlyArray<string> =>
  groups.flatMap((group) =>
    readdirSync(join(root, group), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(root, group, d.name, "package.json")))
      .map((d) => `${group}/${d.name}`)
  )

/** Every README the gate covers, relative to the repo root: the root one and one per workspace that has it. */
export const defaultReadmes = (): ReadonlyArray<string> =>
  ["README.md", ...workspaces().map((dir) => `${dir}/README.md`)].filter((file) => existsSync(join(root, file)))

interface Module {
  readonly readme: string
  /** Path relative to the repo root. */
  readonly path: string
  readonly blocks: number
  readonly source: string
  /** README line of each line of `source` (`undefined` on the lines this tool adds). */
  readonly at: ReadonlyArray<number | undefined>
}

/** One README's snippets as a single module; later blocks see the earlier blocks' declarations. */
const moduleOf = (readme: string, parts: ReadonlyArray<Snippet>): Module => {
  const tsx = parts.some((part) => part.tsx)
  const source: Array<string> = [`// Generated from ${readme} by tooling/gates/src/doc-snippets.ts. Do not edit.`]
  const at: Array<number | undefined> = [undefined]
  for (const [n, part] of parts.entries()) {
    source.push("", `${banner}${n + 1} (${readme}:${part.fence}) -----`)
    at.push(undefined, undefined)
    for (const [j, line] of part.lines.entries()) {
      source.push(line)
      at.push(part.fence + 1 + j)
    }
  }
  return {
    readme,
    path: join(dirname(readme), ...scratch, `${basename(readme, ".md")}${tsx ? ".tsx" : ".ts"}`),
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
  readonly readmes: ReadonlyArray<string>
  readonly blocks: number
  /** One entry per type error, at the README's own line; empty when every snippet compiles. */
  readonly failures: ReadonlyArray<string>
}

/**
 * Typechecks the ```ts / ```tsx blocks of each markdown file as one module per file.
 * `failures` is empty when they all compile.
 */
export const check = (files: ReadonlyArray<string>): Result => {
  const modules = files.flatMap((file) => {
    const parts = snippets(readFileSync(join(root, file), "utf8"))
    return parts.length === 0 ? [] : [moduleOf(file, parts)]
  })
  const failures: Array<string> = []
  if (modules.length === 0) return { readmes: files, blocks: 0, failures }
  const configDir = join(root, ...scratch)
  const config = join(configDir, "tsconfig.json")
  /** `node_modules` directories this run created, removed when it ends. */
  const created: Array<string> = []
  try {
    for (const module of modules) {
      // A README outside every workspace has no `node_modules` to host its module: created for the run, removed after.
      const host = join(root, dirname(module.readme), "node_modules")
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
          // A README's declarations are examples, not exports.
          isolatedDeclarations: false,
          declaration: false,
          jsx: "react-jsx",
          typeRoots: [relative(configDir, join(root, "node_modules", "@types"))],
          paths: sourcePaths(configDir)
        },
        files: modules.map((module) => relative(configDir, join(root, module.path)))
      })
    )
    const run = spawnSync(process.execPath, [tscBin(), "-p", config, "--pretty", "false"], {
      cwd: root,
      encoding: "utf8"
    })
    if (run.status === 0) return { readmes: files, blocks: modules.reduce((n, m) => n + m.blocks, 0), failures }
    for (const error of errors(run.stdout)) {
      const path = relative(root, resolve(root, error.file))
      const module = modules.find((m) => m.path === path)
      // A message on a line this tool added (a block separator) belongs to the block's fence.
      const line = module?.at.slice(0, error.line).findLast((at) => at !== undefined)
      failures.push(`${module?.readme ?? path}:${line ?? error.line}:${error.column} - error ${error.text}`)
    }
    if (failures.length === 0) {
      failures.push(`tsc exited ${run.status} without a located error:\n${run.stdout}${run.stderr}`.trimEnd())
    }
  } finally {
    for (const module of modules) rmSync(join(root, dirname(module.path)), { recursive: true, force: true })
    for (const host of created) rmSync(host, { recursive: true, force: true })
    rmSync(configDir, { recursive: true, force: true })
  }
  return { readmes: files, blocks: modules.reduce((n, m) => n + m.blocks, 0), failures }
}

const main = (): void => {
  const args = process.argv.slice(2)
  const result = check(args.length === 0 ? defaultReadmes() : args.map((file) => relative(root, resolve(file))))
  if (result.failures.length > 0) {
    console.error(result.failures.join("\n\n"))
    console.error(`\ndoc-snippets: FAIL — ${result.failures.length} error(s) in README snippets`)
    process.exit(1)
  }
  console.log(`doc-snippets: ok — ${result.readmes.length} file(s), ${result.blocks} snippet block(s) typechecked`)
}

if (import.meta.main) main()
