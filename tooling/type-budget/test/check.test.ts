/**
 * Type-instantiation budget CLI (#61, #117), driven through its interface: the exit code and
 * message of `node src/check.ts --budget <file>` against real fixture tsconfigs, on whatever
 * TypeScript is installed.
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"

const here = join(import.meta.dirname, "..")
const installed = /^\d+\.\d+/.exec(
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  (JSON.parse(readFileSync(join(here, "..", "..", "node_modules", "typescript", "package.json"), "utf8")) as {
    version: string
  }).version
)?.[0] ?? ""

interface Cost {
  measured: number
  ceiling: number
}
type Versions = Record<string, { tsc: string; fixtures: Record<string, Cost> }>

const core = { stress: "tsconfig.core.json", baseline: "tsconfig.baseline.json" }
const hono = { stress: "tsconfig.hono.json", baseline: "tsconfig.hono-baseline.json" }
const trpc = { stress: "tsconfig.trpc.json", baseline: "tsconfig.trpc-baseline.json" }

const run = (fixtures: Record<string, object>, versions: Versions) => {
  const file = join(mkdtempSync(join(tmpdir(), "type-budget-")), "budget.json")
  writeFileSync(file, JSON.stringify({ fixtures, versions }))
  const r = spawnSync(process.execPath, [join(here, "src", "check.ts"), "--budget", file], { encoding: "utf8" })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

describe("type-budget check", () => {
  it("passes under generous ceilings for every fixture recorded for the installed TypeScript", () => {
    const generous = { measured: 1, ceiling: 1_000_000 }
    const r = run(
      { core, hono, trpc },
      { [installed]: { tsc: "test", fixtures: { core: generous, hono: generous, trpc: generous } } }
    )
    expect(r.stderr).toBe("")
    expect(r.stdout).toMatch(/^type-budget: ok on TypeScript \S+: core \d+ instantiations/)
    expect(r.stdout).toMatch(/^type-budget: ok on TypeScript \S+: hono \d+ instantiations/m)
    expect(r.stdout).toMatch(/^type-budget: ok on TypeScript \S+: trpc \d+ instantiations/m)
    expect(r.status).toBe(0)
  })

  // A fixture that stops typechecking must fail the check loudly: tsc's exit code is the signal.
  it("fails when a fixture has a type error", () => {
    const dir = mkdtempSync(join(tmpdir(), "type-budget-broken-"))
    const broken = join(dir, "broken-stress.ts")
    writeFileSync(broken, "export const port: number = \"not a number\"\n")
    const config = join(dir, "tsconfig.broken.json")
    writeFileSync(
      config,
      // `types: []` — the ambient `node` types resolve from the config's own directory, and the
      // one error this fixture must have is its own.
      JSON.stringify({
        extends: join(here, "fixture", "tsconfig.json"),
        compilerOptions: { types: [] },
        include: [],
        files: [broken]
      })
    )
    const r = run(
      // Fixture paths are relative to tooling/type-budget/fixture; this one lives in the temp dir.
      { broken: { stress: relative(join(here, "fixture"), config), baseline: core.baseline } },
      { [installed]: { tsc: "test", fixtures: { broken: { measured: 1, ceiling: 1_000_000 } } } }
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^type-budget: `tsc -p .*tsconfig\.broken\.json --extendedDiagnostics` failed \(exit 1\)/)
    expect(r.stderr).toContain("broken-stress.ts")
    expect(r.stderr).toContain("TS2322")
  })

  it("fails with the cost, the ceiling and the fixture file when one fixture exceeds its ceiling", () => {
    const r = run(
      { core, hono },
      {
        [installed]: {
          tsc: "test",
          fixtures: { core: { measured: 1, ceiling: 1_000_000 }, hono: { measured: 10, ceiling: 12 } }
        }
      }
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^type-budget: FAIL on TypeScript \S+: hono \d+ instantiations .*; ceiling 12\./)
    expect(r.stderr).toContain("tooling/type-budget/fixture/hono-stress.ts")
    // The fixture that stayed under its ceiling still reports ok.
    expect(r.stdout).toMatch(/^type-budget: ok on TypeScript \S+: core \d+ instantiations/m)
  })

  // A pair whose stress config compiles nothing over its baseline (its `files` no longer naming
  // the stress file, say) measures delta <= 0 and would pass any ceiling, so it must fail as
  // "not measuring its call sites" instead of printing ok.
  it("fails when a fixture's stress program adds no instantiations over its baseline", () => {
    const r = run(
      { core: { stress: core.baseline, baseline: core.baseline }, hono },
      {
        [installed]: {
          tsc: "test",
          fixtures: { core: { measured: 1, ceiling: 1_000_000 }, hono: { measured: 1, ceiling: 1_000_000 } }
        }
      }
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(
      /^type-budget: FAIL on TypeScript \S+: core 0 instantiations \(stress \d+ - baseline \d+\)/
    )
    expect(r.stderr).toContain("The pair is not measuring its call sites")
    expect(r.stderr).toContain("tooling/type-budget/fixture/tsconfig.baseline.json")
    expect(r.stderr).toContain("the stress config must name core-stress.ts")
    // The fixture that still measures its call sites reports ok in the same run.
    expect(r.stdout).toMatch(/^type-budget: ok on TypeScript \S+: hono \d+ instantiations/m)
  })

  it("fails when a fixture has no ceiling recorded for the installed TypeScript", () => {
    const r = run(
      { core, hono },
      { [installed]: { tsc: "test", fixtures: { core: { measured: 1, ceiling: 1_000_000 } } } }
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`no ceiling recorded for fixture hono on TypeScript ${installed}`)
    expect(r.stderr).toContain(`ceiling = measured + 20%`)
  })

  it("fails when no ceiling is recorded for the installed TypeScript at all", () => {
    const r = run({ core }, { "0.0": { tsc: "0.0.0", fixtures: { core: { measured: 1, ceiling: 1 } } } })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`no ceilings recorded for TypeScript ${installed}`)
  })
})
