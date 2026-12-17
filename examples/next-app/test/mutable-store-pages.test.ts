/**
 * Regression gate for the stale `/profile`: the example's stores are mutable in-memory maps
 * (`src/lib/profiles.ts`, `src/lib/session.ts`), and `next build` prerenders a page that reads
 * nothing from the request — so `/profile` was frozen at build time and showed the fixture's
 * original values after a save, while the build and every test stayed green (seen in a browser
 * on 2026-12-15). The first test asserts the rule that fixes it: a `page.tsx` that imports one of
 * the mutable stores either opts out of prerendering (`export const dynamic = "force-dynamic"`)
 * or reads `searchParams`, which makes Next render it per request.
 *
 * It reads sources as text, which left two ways to miss such a page; both are closed. Comments
 * are removed before the opt-outs are matched, so a commented-out `dynamic` export is not one.
 * And no module under `src/` may re-export a store (the second test), because a page importing
 * it through a barrel (`from "../../lib"`) is invisible to the first. Route handlers
 * (`route.ts`) are not scanned: a GET that read the store and nothing from the request was
 * listed as dynamic by `next build` (16.4.6, 2026-12-15).
 */
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const appRoot = fileURLToPath(new URL("../src/app", import.meta.url))
const srcRoot = fileURLToPath(new URL("../src", import.meta.url))

/** A page module's import of a mutable store: a relative path ending in `lib/profiles` or `lib/session`. */
const MUTABLE_STORE_IMPORT = /from\s+"[^"]*lib\/(profiles|session)"/
const OPTS_OUT_OF_PRERENDER = /export\s+const\s+dynamic\s*=\s*"force-dynamic"/
const READS_SEARCH_PARAMS = /searchParams\s*:/
/** The two store modules themselves, which the re-export test leaves alone. */
const STORE_MODULE = /lib\/(profiles|session)\.ts$/
/** A module giving a store a second path: `export { … } from "./profiles"` or `export * from`. */
const REEXPORTS_A_STORE = /export\s+(\{[^}]*\}|\*)\s+from\s+"\.{1,2}\/(?:[^"]*\/)?(?:profiles|session)"/

/** Line comments that take a whole line, then block comments: enough to un-hide a commented-out opt-out. */
const withoutComments = (source: string): string => source.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")

async function filesUnder(dir: string, keep: (name: string) => boolean): Promise<Array<string>> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: Array<string> = []
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await filesUnder(path, keep)))
    else if (keep(entry.name)) files.push(path)
  }
  return files
}

describe("pages that read a mutable store render per request", () => {
  it("every page.tsx importing lib/profiles or lib/session is not prerendered", async () => {
    const files = await filesUnder(appRoot, (name) => name === "page.tsx")
    expect(files.length).toBeGreaterThan(1)
    const offenders: Array<string> = []
    let checked = 0
    for (const file of files) {
      const source = withoutComments(await readFile(file, "utf8"))
      if (!MUTABLE_STORE_IMPORT.test(source)) continue
      checked += 1
      if (!OPTS_OUT_OF_PRERENDER.test(source) && !READS_SEARCH_PARAMS.test(source)) {
        offenders.push(file.slice(appRoot.length))
      }
    }
    expect(checked).toBeGreaterThan(0)
    expect(offenders).toEqual([])
  })

  it("no module re-exports a store, so the first test sees every page that imports one", async () => {
    const files = (await filesUnder(srcRoot, (name) => /\.tsx?$/.test(name))).filter(
      (file) => !STORE_MODULE.test(file)
    )
    expect(files.length).toBeGreaterThan(0)
    const offenders: Array<string> = []
    for (const file of files) {
      if (REEXPORTS_A_STORE.test(await readFile(file, "utf8"))) offenders.push(file.slice(srcRoot.length))
    }
    expect(offenders).toEqual([])
  })
})
