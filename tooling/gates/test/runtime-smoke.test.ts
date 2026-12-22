/**
 * Runtime-matrix smoke runner (#119): the pure parts (`smokeTargets`, `runtimeLabel`, `runRuntime`)
 * and the CLI's exit handling, driven over scratch fixture trees of fake packages with `node` as
 * the "runtime" — one whose smoke exits 0, one that exits 1, one with no `dist`, and one named
 * `@friday-friday/next` (in `excluded`, so the runner must never spawn it). Nothing here depends on
 * `dist` being built in the real workspace or on bun/deno being installed.
 */
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"
import { shippedTooling } from "../src/publish-gate.ts"
import { excluded, runRuntime, runtimeLabel, smokeTargets } from "../src/runtime-smoke.ts"

const runner = join(import.meta.dirname, "..", "src", "runtime-smoke.ts")

/** A tree whose smokes all pass, minus the excluded package that must never run. */
const passing = mkdtempSync(join(tmpdir(), "runtime-smoke-pass-"))
/** A tree that also holds a failing smoke and a package with no dist. */
const full = mkdtempSync(join(tmpdir(), "runtime-smoke-full-"))
afterAll(() => {
  rmSync(passing, { recursive: true, force: true })
  rmSync(full, { recursive: true, force: true })
})

const fixture = (root: string, dir: string, name: string, dist: boolean, smoke: string): void => {
  const pkg = join(root, dir)
  mkdirSync(join(pkg, "test"), { recursive: true })
  if (dist) mkdirSync(join(pkg, "dist"), { recursive: true })
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version: "0.0.0", private: true }))
  writeFileSync(join(pkg, "test", "smoke.mjs"), smoke)
}

const pkgFixture = (root: string, dir: string, name: string, dist: boolean, smoke: string): void =>
  fixture(root, `packages/${dir}`, name, dist, smoke)

// The runner enumerates `shippedTooling` too, so each tree needs a fake for every entry.
const shippedFixture = (root: string, smoke: string): void => {
  for (const dir of shippedTooling) fixture(root, dir, `@fixture/${dir.split("/").pop()}`, true, smoke)
}

const neverRuns = `console.error("the excluded package must never be spawned")\nprocess.exit(1)\n`
const passes = `console.log("fixture ok")\n`
pkgFixture(passing, "ok", "@fixture/ok", true, passes)
pkgFixture(passing, "next", "@friday-friday/next", true, neverRuns)
shippedFixture(passing, passes)
pkgFixture(full, "ok", "@fixture/ok", true, passes)
pkgFixture(full, "fail", "@fixture/fail", true, `console.error("fixture boom")\nprocess.exit(1)\n`)
pkgFixture(full, "nodist", "@fixture/nodist", false, `process.exit(0)\n`)
pkgFixture(full, "next", "@friday-friday/next", true, neverRuns)
shippedFixture(full, passes)

const cli = (
  root: string,
  ...runtime: ReadonlyArray<string>
): { readonly code: number; readonly out: string; readonly err: string } => {
  const child = spawnSync(process.execPath, [runner, "--root", root, ...runtime], { encoding: "utf8" })
  return { code: child.status ?? 1, out: child.stdout, err: child.stderr }
}

describe("smokeTargets", () => {
  it("lists every fixture package and every shippedTooling entry, with label and manifest name", () => {
    expect(smokeTargets(full).map((t) => [t.label, t.name])).toEqual([
      ["packages/fail", "@fixture/fail"],
      ["packages/next", "@friday-friday/next"],
      ["packages/nodist", "@fixture/nodist"],
      ["packages/ok", "@fixture/ok"],
      ...shippedTooling.map((dir) => [dir, `@fixture/${dir.split("/").pop()}`])
    ])
  })
})

describe("runtimeLabel", () => {
  it("is the runtime's command word, not its flags", () => {
    expect(runtimeLabel(["bun"])).toBe("bun")
    expect(runtimeLabel(["deno", "run", "-A"])).toBe("deno")
  })
})

describe("runRuntime (node as the runtime)", () => {
  it("runs every non-excluded package, ok-lines the passing one, skip-lines the excluded one", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    try {
      const failures = runRuntime(passing, ["node"])
      expect(failures).toEqual([])
      const lines = log.mock.calls.flat().join("\n")
      expect(lines).toContain("ok   node packages/ok")
      expect(lines).toContain(`skip @friday-friday/next: ${excluded["@friday-friday/next"]}`)
      expect(lines).not.toContain("packages/next") // the excluded fixture produced no ok line
    } finally {
      log.mockRestore()
    }
  })

  it("fails the smoke that exits 1, with the command and the runtime's output", () => {
    const failures = runRuntime(full, ["node"])
    expect(failures).toHaveLength(2)
    expect(failures.join("\n")).toMatch(/packages\/fail: `node test\/smoke\.mjs` exited 1\nfixture boom/)
  })

  it("fails a package with no dist before the runtime can fail obscurely", () => {
    const failures = runRuntime(full, ["node"])
    expect(failures.join("\n")).toContain("packages/nodist: dist is missing (run `pnpm run build` first)")
  })
})

describe("CLI exit handling", () => {
  it("exits 0 when every smoke passes", () => {
    const run = cli(passing, "node")
    expect(run.code).toBe(0)
    expect(run.out).toContain("ok   node packages/ok")
    expect(run.out).toContain("skip @friday-friday/next:")
  })

  it("exits 1 and prints the package, the command and the runtime's output on any failure", () => {
    const run = cli(full, "node")
    expect(run.code).toBe(1)
    expect(run.err).toContain("packages/fail: `node test/smoke.mjs` exited 1")
    expect(run.err).toContain("fixture boom")
    expect(run.err).toContain("packages/nodist: dist is missing (run `pnpm run build` first)")
  })

  it("exits 1 when the runtime cannot be spawned", () => {
    const run = cli(passing, "definitely-not-a-runtime-xyz")
    expect(run.code).toBe(1)
    expect(run.err).toContain("could not run definitely-not-a-runtime-xyz")
  })

  it("exits 1 with a usage line when given no runtime command", () => {
    const run = cli(passing)
    expect(run.code).toBe(1)
    expect(run.err).toContain("usage:")
  })
})
