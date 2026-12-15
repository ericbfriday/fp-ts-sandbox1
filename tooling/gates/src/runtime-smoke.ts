/**
 * Runtime-matrix dist smoke (#119; ADR-0004 "Runtime matrix for examples", IDEA §8).
 *
 *   node tooling/gates/src/runtime-smoke.ts <runtime command…>                (pnpm run smoke:bun /
 *   node tooling/gates/src/runtime-smoke.ts --root <dir> <runtime command…>    smoke:deno; needs build)
 *
 * For every `packages/*` package and each `shippedTooling` entry (imported from publish-gate.ts so
 * the two lists cannot drift), runs `<runtime command…> test/smoke.mjs` from the package's own
 * directory — the same dist smoke `pnpm run smoke` runs under Node, under another runtime.
 * Packages in `excluded` print `skip <name>: <reason>` instead. A package whose `dist` is missing
 * fails with "run pnpm run build first" instead of the runtime's obscure loader error. Exits 1 on
 * any failure, printing the package, the command and the runtime's output.
 *
 * Supported / unsupported combinations (evidence 2026-12-12, Bun 1.4.5, Deno 2.5.6, #119):
 * - every `packages/*` package except next, plus tooling/eslint-plugin: PASS — all dist smokes run
 *   unchanged under both. `@friday-friday/next` does not: its smoke stubs `next/*` through Node's
 *   `module.registerHooks`, which neither Bun nor Deno provide, and `next` itself targets Node.
 * - examples/next-app: not run by this runner — it has its own gate, `example-smoke.ts` (`pnpm run
 *   smoke:example`), which CI runs on Node. Measured 2026-12-15 through that gate's `--runtime`: the
 *   same 11 checks pass under Bun and under Deno when they serve the Node-built app. Wiring either
 *   in is the maintainer's call.
 * - workerd / wrangler (Cloudflare Workers): measured 2026-12-15, not a leg. The smokes cannot run
 *   unchanged there (workerd resolves nothing from node_modules); with a harness that supplies the
 *   module graph 11 of 13 pass, and `core` and `hono` need a temp directory and a module-scope
 *   `Response`. Whether any adapter should run in a Worker is still the maintainer's scope decision
 *   (#119; docs/decisions/2026-12-15-runtime-matrix.md).
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { spawnSync, type SpawnSyncReturns } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { shippedTooling } from "./publish-gate.ts"

/** Packages the runtime smoke skips, with the reason. Every other package is smoked. */
export const excluded: Readonly<Record<string, string>> = {
  "@friday-friday/next":
    "its smoke stubs `next/*` through Node's module.registerHooks, which neither Bun nor Deno provide, and next itself targets Node — @friday-friday/next is Node-only"
}

interface Manifest {
  readonly name: string
}

export interface SmokeTarget {
  /** Absolute directory of the package. */
  readonly dir: string
  /** Root-relative label printed in the output (`packages/core`, `tooling/eslint-plugin`). */
  readonly label: string
  /** The package.json `name` — what `excluded` is keyed by. */
  readonly name: string
}

/** Every smokeable workspace entry (`packages/*` plus `shippedTooling`), resolved from a root dir. */
export const smokeTargets = (root: string): ReadonlyArray<SmokeTarget> => {
  const dirs = readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, "packages", d.name, "package.json")))
    .map((d) => `packages/${d.name}`)
    .concat(shippedTooling)
  return dirs.flatMap((label) => {
    const dir = join(root, label)
    // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest
    return [{ dir, label, name: manifest.name }]
  })
}

/** `bun` / `deno run -A` -> `bun` / `deno`: the runtime's label, printed before each package. */
export const runtimeLabel = (runtime: ReadonlyArray<string>): string => runtime[0] ?? ""

const output = (r: SpawnSyncReturns<string>): string => `${r.stdout}${r.stderr}`.trim()

/**
 * Runs `<runtime…> test/smoke.mjs` in every smoke target of `root`; prints `ok <runtime> <label>`
 * and `skip <name>: <reason>` lines; returns the failures (empty when everything passed).
 */
export const runRuntime = (root: string, runtime: ReadonlyArray<string>): ReadonlyArray<string> => {
  const label = runtimeLabel(runtime)
  const failures: Array<string> = []
  for (const target of smokeTargets(root)) {
    if (target.name in excluded) continue
    if (!existsSync(join(target.dir, "test", "smoke.mjs"))) {
      failures.push(`${target.label}: has no test/smoke.mjs (every smoked package needs one)`)
      continue
    }
    if (!existsSync(join(target.dir, "dist"))) {
      failures.push(`${target.label}: dist is missing (run \`pnpm run build\` first)`)
      continue
    }
    const child = spawnSync(runtime[0] ?? "", [...runtime.slice(1), "test/smoke.mjs"], {
      cwd: target.dir,
      encoding: "utf8"
    })
    if (child.error !== undefined) {
      failures.push(`${target.label}: could not run ${label}: ${child.error.message}`)
      continue
    }
    if (child.status !== 0) {
      const command = [...runtime, "test/smoke.mjs"].join(" ")
      failures.push(`${target.label}: \`${command}\` exited ${child.status ?? "?"}\n${output(child)}`)
      continue
    }
    console.log(`ok   ${label} ${target.label}`)
  }
  for (const [name, reason] of Object.entries(excluded)) console.log(`skip ${name}: ${reason}`)
  return failures
}

const usage = (code: number): never => {
  console.error(
    "usage: node tooling/gates/src/runtime-smoke.ts [--root <dir>] <runtime command…>   e.g. `bun` or `deno run -A`"
  )
  process.exit(code)
}

const main = (): void => {
  const args = process.argv.slice(2)
  const runtime: Array<string> = []
  let root = join(import.meta.dirname, "..", "..", "..")
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--root") {
      const value = args[i + 1]
      if (value === undefined) {
        console.error("usage: node tooling/gates/src/runtime-smoke.ts [--root <dir>] <runtime command…>")
        process.exit(1)
      }
      root = value
      i += 1
    } else if (arg !== undefined) runtime.push(arg)
  }
  if (runtime.length === 0) usage(1)
  const failures = runRuntime(root, runtime)
  if (failures.length > 0) {
    console.error(`\n${failures.join("\n\n")}`)
    process.exit(1)
  }
}

if (import.meta.main) main()
