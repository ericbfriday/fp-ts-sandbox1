/**
 * Source-file listing shared by the doc gates and the gate-coverage tests.
 *
 * `sourceFiles(dir)` lists every TypeScript file under `dir`, relative to it and sorted, and never
 * descends into a `node_modules` directory. That exclusion is load-bearing: the doc gates write
 * their generated modules under a document's own `node_modules` (doc-snippets.ts), and `pnpm test`
 * runs those gates in parallel with the tests that list sources — a walk that enters
 * `node_modules` can see a file disappear between listing it and reading it.
 */
import { readdirSync } from "node:fs"
import { join } from "node:path"

/** Directories that hold dependencies or generated modules, never sources: not walked. */
const NOT_WALKED = new Set(["node_modules"])

const SOURCE = /\.tsx?$/

const walk = (dir: string, prefix: string, out: Array<string>): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) {
      if (!NOT_WALKED.has(entry.name)) walk(join(dir, entry.name), relative, out)
    } else if (entry.isFile() && SOURCE.test(entry.name)) {
      out.push(relative)
    }
  }
}

/** Every `.ts` / `.tsx` file under `dir`, as `/`-separated paths relative to it, in sorted order. */
export const sourceFiles = (dir: string): ReadonlyArray<string> => {
  const found: Array<string> = []
  walk(dir, "", found)
  return found.toSorted()
}
