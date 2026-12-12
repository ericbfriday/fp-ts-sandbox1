/**
 * Regression gate for the 500 on every submit: a `"use server"` file may export async functions
 * only. Next's compiler registers every export of such a file as a server action, and the
 * runtime check throws `A "use server" file can only export async functions, found object` when
 * the module first loads — which is when the browser submits the form, not at build time. Until
 * 2026-12-12 the example's action file also exported the `Forbidden` tagged-error factory and
 * the `ProfileInput` schema, so the form answered 500 in a real browser (under `next start` and
 * under `next dev`) while `next build`, `feature.test.ts`, which calls the action in-process,
 * and every other test stayed green.
 *
 * Each `"use server"` file of this app is loaded here, and every runtime export must be an async
 * function — Next's rule, checked where `pnpm test` can see it. The set of such files is pinned:
 * a new one fails the first test until it is added here.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import * as profileActions from "../src/app/profile/actions"

const srcRoot = fileURLToPath(new URL("../src", import.meta.url))

/** True when the file's first statement is the `"use server"` directive (comments may precede it). */
const hasUseServerDirective = (source: string): boolean => {
  let rest = source
  for (;;) {
    rest = rest.trimStart()
    if (rest.startsWith("//")) {
      const end = rest.indexOf("\n")
      if (end === -1) return false
      rest = rest.slice(end + 1)
    } else if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/")
      if (end === -1) return false
      rest = rest.slice(end + 2)
    } else {
      return /^(["'])use server\1\s*;?/.test(rest)
    }
  }
}

/** Every file under `src/` that declares `"use server"`, relative to `src/`. */
const useServerFiles = (dir: string): Array<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = join(dir, entry.name)
    if (entry.isDirectory()) return useServerFiles(at)
    return hasUseServerDirective(readFileSync(at, "utf8")) ? [at.slice(srcRoot.length + 1)] : []
  })

describe("\"use server\" files export async functions only (Next loads them when the browser submits)", () => {
  it("every such file in this app is checked below", () => {
    expect(useServerFiles(srcRoot)).toEqual(["app/profile/actions.ts"])
  })

  it("app/profile/actions.ts: every runtime export is an async function", () => {
    const exported = Object.entries(profileActions)
    expect(exported.map(([name]) => name)).toEqual(["updateProfile"])
    for (const [name, value] of exported) {
      expect(typeof value, `${name} is a function`).toBe("function")
      expect(Object.prototype.toString.call(value), `${name} is async`).toBe("[object AsyncFunction]")
    }
  })
})
