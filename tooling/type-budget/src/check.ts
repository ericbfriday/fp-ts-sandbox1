/**
 * Type-instantiation budget check (IDEA §8, ADR-0004, #61, #117).
 *
 *   node tooling/type-budget/src/check.ts [--budget <path>]
 *
 * Runs the installed `typescript` (whatever the CI matrix swapped in) with `--extendedDiagnostics`
 * on every fixture pair named in budget.json's `fixtures` map: fixture/<name>-stress.ts minus
 * fixture/<name>-baseline.ts is what the stress call sites add on top of loading the same adapter
 * and vendor types (core, hono `hc` over a `respond` route set, tRPC routers). Exits 1 when a fixture passes its ceiling recorded for this
 * TypeScript major.minor, when a fixture's stress program adds no instantiations over its baseline
 * (the pair is not measuring its call sites), when no ceiling is recorded for it or for the running
 * version, when any fixture has a type error, or when a tsc run prints no `Instantiations:` line.
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"
import { parseArgs } from "node:util"

interface FixtureCost {
  readonly measured: number
  readonly ceiling: number
}

interface VersionEntry {
  readonly tsc: string
  readonly fixtures: Readonly<Record<string, FixtureCost>>
}

interface FixtureConfig {
  readonly stress: string
  readonly baseline: string
}

interface Budget {
  readonly fixtures: Readonly<Record<string, FixtureConfig>>
  readonly versions: Readonly<Record<string, VersionEntry>>
}

const here = join(import.meta.dirname, "..")
const root = join(here, "..", "..")
const { values } = parseArgs({ options: { budget: { type: "string" } } })
const budgetPath = values.budget ?? join(here, "budget.json")

const fail = (lines: ReadonlyArray<string>): never => {
  console.error(lines.join("\n"))
  process.exit(1)
}

const tscBin = ((): string => {
  const pkgPath = createRequire(join(root, "package.json")).resolve("typescript/package.json")
  // oxlint-disable-next-line no-unsafe-type-assertion -- typescript's package.json declares `bin.tsc`
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin: { tsc: string } }
  return join(dirname(pkgPath), pkg.bin.tsc)
})()

const tsc = (args: ReadonlyArray<string>): string => {
  const run = spawnSync(process.execPath, [tscBin, ...args], { cwd: root, encoding: "utf8" })
  if (run.status !== 0) {
    fail([`type-budget: \`tsc ${args.join(" ")}\` failed (exit ${run.status})`, run.stdout, run.stderr])
  }
  return run.stdout
}

const instantiations = (tsconfig: string): number => {
  const project = relative(root, join(here, "fixture", tsconfig))
  const out = tsc(["-p", project, "--extendedDiagnostics"])
  const match = /^Instantiations:\s+([\d,]+)\s*$/m.exec(out)
  if (match?.[1] === undefined) {
    return fail([`type-budget: no "Instantiations:" line in tsc output for ${project}`, out])
  }
  return Number(match[1].replaceAll(",", ""))
}

const version = /Version (\S+)/.exec(tsc(["--version"]))?.[1] ?? "unknown"
const key = /^\d+\.\d+/.exec(version)?.[0] ?? version
// oxlint-disable-next-line no-unsafe-type-assertion -- budget.json is this tool's own file
const budget = JSON.parse(readFileSync(budgetPath, "utf8")) as Budget
const budgetFile = relative(root, budgetPath)
const entry = budget.versions[key] ?? fail([
  `type-budget: no ceilings recorded for TypeScript ${key} (running ${version}) in ${budgetFile}.`,
  `Measure every fixture with this script's output on ${version} and add a "${key}" entry: per fixture, measured, and ceiling = measured + 20%.`
])

const missing = Object.keys(budget.fixtures).filter((name) => entry.fixtures[name] === undefined)
if (missing.length > 0) {
  fail(
    missing.flatMap((name) => [
      `type-budget: no ceiling recorded for fixture ${name} on TypeScript ${key} (running ${version}) in ${budgetFile}.`,
      `Measure ${name} with this script's output on ${version} and add "${name}" under the "${key}" entry's fixtures: measured, and ceiling = measured + 20%.`
    ])
  )
}

const failures: Array<ReadonlyArray<string>> = []
for (const [name, config] of Object.entries(budget.fixtures)) {
  const cost = entry.fixtures[name]
  if (cost === undefined) continue // fail() already rejected the missing entries above
  const stress = instantiations(config.stress)
  const baseline = instantiations(config.baseline)
  const delta = stress - baseline
  const change = `${delta >= cost.measured ? "+" : ""}${(((delta - cost.measured) / cost.measured) * 100).toFixed(1)}%`
  const summary = `${delta} instantiations (stress ${stress} - baseline ${baseline}), ${change} vs ${cost.measured}`
    + ` recorded on ${entry.tsc}; ceiling ${cost.ceiling}`
  if (delta <= 0) {
    failures.push([
      `type-budget: FAIL on TypeScript ${version}: ${name} ${summary}.`,
      "The pair is not measuring its call sites: the stress program adds no instantiations over its baseline.",
      `Check the \`files\` of tooling/type-budget/fixture/${config.stress} and tooling/type-budget/fixture/${config.baseline}:`
      + ` the stress config must name ${name}-stress.ts and the baseline config ${name}-baseline.ts.`
    ])
    continue
  }
  if (delta > cost.ceiling) {
    failures.push([
      `type-budget: FAIL on TypeScript ${version}: ${name} ${summary}.`,
      `The fixture's call sites in tooling/type-budget/fixture/${name}-stress.ts now cost more than the ceiling in ${budgetFile}.`,
      `Find the signature that regressed (tsc -p tooling/type-budget/fixture/${config.stress} --generateTrace <dir>).`,
      "If the extra cost is intended, re-measure and update `measured` and `ceiling` with a justification in the PR body (ADR-0004)."
    ])
    continue
  }
  console.log(`type-budget: ok on TypeScript ${version}: ${name} ${summary}.`)
}
if (failures.length > 0) fail(failures.flat())
