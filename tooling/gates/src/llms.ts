/**
 * llms.txt's `## Packages` list (docs/documentation-guidelines.md §4, §10).
 *
 *   node tooling/gates/src/llms.ts           (pnpm run docs:llms; rewrites llms.txt when it differs)
 *   node tooling/gates/src/llms.ts --check   (exit 1 when it differs or a README is wrong; writes nothing)
 *
 * `--check` is the only argument taken; any other exits 2, so a mistyped flag cannot write.
 * The `## Packages` section is generated so it cannot lag: one entry per workspace, in the order of
 * the AGENTS.md package map, each entry's text read verbatim out of the workspace's own README — the
 * single `<!-- llms … -->` comment line under its pitch paragraph (§4's template), invisible when the
 * README renders. Every other line of llms.txt and every line of a README outside that one comment is
 * untouched: `render` replaces the section body only. The entry's text itself stays hand-written — it
 * lives in its README, next to the pitch it summarizes.
 *
 * Problems — a workspace without a README or without exactly one well-formed entry line, a workspace
 * missing from the package map or listed twice, an llms.txt without exactly one `## Packages` heading
 * or with a line in that section that is not an entry — are each reported with their repo-relative
 * file, and the run exits 1 before anything is written.
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { workspaces } from "./doc-snippets.ts"

const root = join(import.meta.dirname, "..", "..", "..")

/** One workspace as generation reads it: its directory, its manifest name, its README's text. */
export interface Source {
  /** Repo-relative directory, e.g. `packages/core`. */
  readonly dir: string
  /** The manifest's name, e.g. `@friday-friday/core`. */
  readonly name: string
  /** The README's text, or `undefined` when the workspace has none. */
  readonly readme: string | undefined
}

/** The generation's outcome: the rendered llms.txt with its entry lines, or the problems that block it. */
export type Generated =
  | { readonly ok: true; readonly text: string; readonly lines: ReadonlyArray<string> }
  | { readonly ok: false; readonly problems: ReadonlyArray<string> }

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The lines of a markdown document outside its fenced code blocks: a line of three or more backticks or tildes opens one, and a fence of the same kind, at least as long, closes it. */
const outsideFences = (readme: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  let fence: string | undefined
  for (const line of readme.split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === undefined) {
      if (mark === undefined) out.push(line)
      else fence = mark
    } else if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length) {
      fence = undefined
    }
  }
  return out
}

/**
 * The entry line a README carries in its `<!-- llms … -->` comment, and what is wrong with it.
 * Exactly one such comment is allowed, on one physical line (no wrapping, no early `-->`), and its
 * text must start with `- `<name>` — ` or `- `<dir>` — ` (examples use their directory, §4). A
 * fenced code block is not read, so a README may show the line as an example. A `--` inside the
 * text is left alone: only `-->` closes the comment.
 */
export const readmeEntry = (
  readme: string,
  file: string,
  name: string,
  dir: string
): { readonly line: string | undefined; readonly problems: ReadonlyArray<string> } => {
  const comments = outsideFences(readme).filter((line) => line.startsWith("<!-- llms "))
  if (comments.length === 0) {
    return {
      line: undefined,
      problems: [
        `${file}: no \`<!-- llms … -->\` entry line under the pitch paragraph (docs/documentation-guidelines.md §4)`
      ]
    }
  }
  if (comments.length > 1) {
    return {
      line: undefined,
      problems: [`${file}: ${comments.length} \`<!-- llms … -->\` lines, expected exactly one`]
    }
  }
  const comment = comments[0] ?? ""
  const payload = /^<!-- llms (.*) -->$/.exec(comment)?.[1]
  if (payload === undefined) {
    return {
      line: undefined,
      problems: [
        `${file}: the entry comment is not one physical \`<!-- llms … -->\` line (no wrapping, one \` -->\` at the end)`
      ]
    }
  }
  if (payload.includes("-->")) {
    return { line: undefined, problems: [`${file}: the entry line holds \`-->\`, which would close the comment early`] }
  }
  const start = new RegExp(`^- \`${escapeRe(name)}\` — |^- \`${escapeRe(dir)}\` — `)
  if (!start.test(payload)) {
    return {
      line: undefined,
      problems: [`${file}: the entry line must start with "- \`${name}\` — " or "- \`${dir}\` — ", found: ${payload}`]
    }
  }
  return { line: payload, problems: [] }
}

/**
 * The package map's workspace directories, in the map's own order: the `- `<dir>` — ` lines of
 * AGENTS.md's `## Package map` section, which opens at a heading line, so prose that mentions the
 * heading does not open it. A workspace missing from the map is a problem, not a skip, and so is
 * one listed twice; a map entry that is not a workspace (`tooling/gates`) is left out.
 */
export const mapOrder = (
  agents: string,
  workspaceDirs: ReadonlyArray<string>
): { readonly order: ReadonlyArray<string>; readonly problems: ReadonlyArray<string> } => {
  const at = agents.search(/^## Package map/m)
  if (at === -1) return { order: [], problems: ["AGENTS.md: no `## Package map` section"] }
  const end = agents.indexOf("\n## ", at + 1)
  const section = agents.slice(at, end === -1 ? undefined : end)
  const mapped = [...section.matchAll(/^- `([^`]+)` — /gm)].map((m) => m[1] ?? "")
  const order = mapped.filter((dir) => workspaceDirs.includes(dir))
  return {
    order,
    problems: [
      ...workspaceDirs
        .filter((dir) => !mapped.includes(dir))
        .map((dir) => `${dir}: not in the AGENTS.md package map, so it has no place in the generated list`),
      ...order.filter((dir, i) => order.indexOf(dir) !== i).map((dir) =>
        `${dir}: listed more than once in the AGENTS.md package map`
      )
    ]
  }
}

/**
 * llms.txt with its `## Packages` body replaced by exactly one blank line, `lines`, one blank line —
 * from the heading to the next `## ` heading or the end of the file; every line outside the section
 * is kept byte for byte, so rendering an already-rendered file renders the same text. Problems, each
 * left untouched: no such heading, more than one (the second would silently go stale), and a line
 * in the section that is neither blank nor an entry — an entry starts ``- ` `` — since it may be
 * hand-written: it is named rather than dropped.
 */
export const render = (
  llms: string,
  lines: ReadonlyArray<string>
): { readonly text: string | undefined; readonly problems: ReadonlyArray<string> } => {
  const all = llms.split("\n")
  const starts = all.flatMap((line, at) => (/^## Packages\s*$/.test(line) ? [at] : []))
  const start = starts[0]
  if (start === undefined) return { text: undefined, problems: ["llms.txt: no `## Packages` heading"] }
  if (starts.length > 1) {
    return {
      text: undefined,
      problems: [
        `llms.txt: ${starts.length} \`## Packages\` headings, at lines ${
          starts.map((at) => at + 1).join(", ")
        }; the section is generated, so there can be one`
      ]
    }
  }
  const next = all.findIndex((line, at) => at > start && line.startsWith("## "))
  const stray = all.findIndex((line, at) =>
    at > start && (next === -1 || at < next) && line.trim() !== "" && !line.startsWith("- `")
  )
  if (stray !== -1) {
    return {
      text: undefined,
      problems: [
        `llms.txt:${
          stray + 1
        }: the \`## Packages\` section is generated and holds a line that is not an entry; move it to another section: ${
          all[stray]?.trim().slice(0, 60)
        }`
      ]
    }
  }
  return {
    text: [...all.slice(0, start + 1), "", ...lines, "", ...all.slice(next === -1 ? all.length : next)].join("\n"),
    problems: []
  }
}

/**
 * The whole generation, as a function of what it reads: AGENTS.md's text, llms.txt's text, and every
 * workspace as a `Source`. Renders when every workspace has a well-formed entry line and the map
 * names them all; otherwise one problem per miss, each naming its repo-relative file.
 */
export const generate = (agents: string, llms: string, sources: ReadonlyArray<Source>): Generated => {
  const map = mapOrder(agents, sources.map((source) => source.dir))
  const problems = [...map.problems]
  const lines: Array<string> = []
  for (const dir of map.order) {
    const source = sources.find((s) => s.dir === dir)
    if (source === undefined) continue
    if (source.readme === undefined) {
      problems.push(
        `${dir}/README.md: missing — every workspace carries its llms.txt entry line (docs/documentation-guidelines.md §3, §4)`
      )
      continue
    }
    const entry = readmeEntry(source.readme, `${dir}/README.md`, source.name, dir)
    problems.push(...entry.problems)
    if (entry.line !== undefined) lines.push(entry.line)
  }
  if (problems.length > 0) return { ok: false, problems }
  const rendered = render(llms, lines)
  return rendered.text === undefined
    ? { ok: false, problems: rendered.problems }
    : { ok: true, text: rendered.text, lines }
}

const manifestName = (dir: string): string => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const manifest = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as { name: string }
  return manifest.name
}

/** Every workspace as generation reads it, from the real tree. */
export const readSources = (): ReadonlyArray<Source> =>
  workspaces().map((dir) => {
    const readme = join(root, dir, "README.md")
    return {
      dir,
      name: manifestName(dir),
      readme: existsSync(readme) ? readFileSync(readme, "utf8") : undefined
    }
  })

const main = (): void => {
  const args = process.argv.slice(2)
  // Only `--check` is taken: a mistyped flag is refused, not read as "write".
  if (args.some((arg) => arg !== "--check")) {
    console.error("usage: node tooling/gates/src/llms.ts [--check]")
    process.exit(2)
  }
  const check = args.includes("--check")
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
  const path = join(root, "llms.txt")
  const llms = readFileSync(path, "utf8")
  const generated = generate(agents, llms, readSources())
  if (!generated.ok) {
    console.error(generated.problems.join("\n"))
    console.error(`\nllms: FAIL — ${generated.problems.length} problem(s)`)
    process.exit(1)
  }
  if (generated.text === llms) {
    console.log(check ? "llms.txt: in sync" : "llms.txt: unchanged")
    return
  }
  if (check) {
    const found = llms.split("\n")
    const expected = generated.text.split("\n")
    let at = found.findIndex((line, i) => line !== expected[i])
    if (at === -1) at = Math.min(found.length, expected.length)
    console.error(`llms.txt:${at + 1} expected: ${expected[at] ?? ""}`)
    console.error(`llms.txt:${at + 1} found:    ${found[at] ?? ""}`)
    console.error("run: pnpm run docs:llms")
    process.exit(1)
  }
  writeFileSync(path, generated.text)
  console.log("llms.txt: updated")
}

if (import.meta.main) main()
