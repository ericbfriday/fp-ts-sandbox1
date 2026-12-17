/**
 * Regression gate for the /profile/saved 404: `next build` typechecks routes and page props,
 * but nothing checked that a `redirect()` target actually exists — a valid profile save landed
 * on Next's 404 in the browser while tests and build stayed green. This test scans the
 * example's server code for literal redirect targets (a `redirect("…")` string literal, or a
 * template literal's static prefix up to the first `${`), and asserts a route (`page.tsx` or
 * `route.ts`) exists under `src/app` for each pathname — including `src/app/page.tsx`'s
 * forward to `/profile`. Dynamic route segments ([id], [...rest], [[...rest]]) match any
 * static target segment, so the gate keeps working if the example grows parameterized routes.
 */
import { readdir, readFile, stat } from "node:fs/promises"
import { extname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const srcRoot = fileURLToPath(new URL("../src", import.meta.url))

interface RedirectTarget {
  /** Static prefix of the target, verbatim (query string included if present). */
  readonly target: string
  /** Pathname portion of the target (query/hash stripped) — what must exist as a route. */
  readonly pathname: string
  readonly file: string
}

/** `redirect(` followed by a double/single-quoted string or a template literal (raw text). */
const REDIRECT_ARGUMENT = /redirect\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`([^`]*)`)/g

/** A directory name Next treats as dynamic: `[id]`, `[...rest]` or `[[...rest]]`. */
const DYNAMIC_SEGMENT = /^\[{1,2}\.{0,3}[^\]]+$/

async function collectSourceFiles(dir: string): Promise<Array<string>> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: Array<string> = []
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await collectSourceFiles(path)))
    else if (extname(entry.name) === ".ts" || extname(entry.name) === ".tsx") files.push(path)
  }
  return files
}

async function redirectTargets(): Promise<Array<RedirectTarget>> {
  const targets: Array<RedirectTarget> = []
  for (const file of await collectSourceFiles(srcRoot)) {
    const source = await readFile(file, "utf8")
    for (const match of source.matchAll(REDIRECT_ARGUMENT)) {
      // Exactly one of the three quoted-form alternatives matched; take whichever capture exists.
      const literal = match[1] ?? match[2] ?? match[3] ?? ""
      if (!literal.startsWith("/")) continue
      targets.push({ target: literal, pathname: literal.split("?")[0]!.split("#")[0]!, file })
    }
  }
  return targets
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    // Missing or a file — either way not a directory we can descend into.
    return false
  }
}

async function servesRoute(dir: string): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true })
  return entries.some((entry) => entry.isFile() && (entry.name === "page.tsx" || entry.name === "route.ts"))
}

/**
 * Whether `src/app` serves `segments`: exact directory names win; otherwise a dynamic
 * segment directory matches one segment (a catch-all matches again per remaining segment).
 * After the last segment, a route file must exist there — or in an optional catch-all child
 * (`[[...rest]]` serves the parent path itself).
 */
async function routeDirectory(segments: Array<string>): Promise<boolean> {
  let dir = join(srcRoot, "app")
  for (const segment of segments) {
    const exact = join(dir, segment)
    if (await isDirectory(exact)) {
      dir = exact
      continue
    }
    const children = await readdir(dir, { withFileTypes: true })
    const dynamic = children.find((entry) => entry.isDirectory() && DYNAMIC_SEGMENT.test(entry.name))
    if (dynamic === undefined) return false
    dir = join(dir, dynamic.name)
  }
  if (await servesRoute(dir)) return true
  const children = await readdir(dir, { withFileTypes: true })
  const optionalCatchAll = children.find(
    (entry) => entry.isDirectory() && entry.name.startsWith("[[") && entry.name.endsWith("]]")
  )
  return optionalCatchAll === undefined ? false : servesRoute(join(dir, optionalCatchAll.name))
}

describe("redirect targets have routes (the /profile/saved 404 regression)", () => {
  it("the scan finds both literal redirects: /profile (root forward) and /profile/saved (post-save)", async () => {
    const pathnames = (await redirectTargets()).map((target) => target.pathname)
    expect(pathnames).toContain("/profile")
    expect(pathnames).toContain("/profile/saved")
  })

  it("every literal redirect target resolves to a page.tsx or route.ts under src/app", async () => {
    const targets = await redirectTargets()
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) {
      const segments = target.pathname.split("/").filter((segment) => segment.length > 0)
      const exists = await routeDirectory(segments)
      expect(exists, `redirect target "${target.target}" in ${target.file} has no route under src/app`).toBe(true)
    }
  })
})
