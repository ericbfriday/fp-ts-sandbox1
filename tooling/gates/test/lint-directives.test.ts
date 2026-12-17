/**
 * The lint-directive facts `DEVELOPER.md` ("Lint directives") and `AGENTS.md` state, pinned against
 * the linters `pnpm run lint` runs (ADR-0003): ESLint fails an `eslint-disable-next-line` it cannot
 * use and never reads an `oxlint-` one; oxlint honors either prefix for its own rules and silently
 * ignores an id it does not know; and for both, a `disable-next-line` covers exactly the next line,
 * so two stacked ones cannot both reach the code. Measured on 2026-12-14 and 15 (oxlint 1.93.0,
 * ESLint 10.15.0), when the docs that said otherwise were corrected: a linter upgrade that changes
 * one of them now fails `pnpm test` instead of leaving the docs wrong.
 *
 * Each tool runs once, as its real binary, over one probe, with a minimal config: `no-console` and
 * `no-var` as errors, and for ESLint the repo's own `reportUnusedDisableDirectives: "error"`. No
 * type awareness — that is what makes the lint step slow, and it plays no part in how directives
 * work. ESLint reads its probe from stdin, so no file lands inside the repo.
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const root = join(import.meta.dirname, "..", "..", "..")
const scratch = mkdtempSync(join(tmpdir(), "lint-directives-test-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** A CLI package's script: what its `.bin` shim (a shell script here, not JS) runs with node. */
const binOf = (packageJson: string): string => {
  // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
  const pkg = JSON.parse(readFileSync(packageJson, "utf8")) as { readonly bin: Readonly<Record<string, string>> }
  return join(dirname(packageJson), Object.values(pkg.bin)[0] ?? "")
}
const eslintBin = binOf(join(root, "tooling", "eslint-plugin", "node_modules", "eslint", "package.json"))
const oxlintBin = binOf(join(root, "node_modules", "oxlint", "package.json"))
const rules = { "no-console": "error", "no-var": "error" }
writeFileSync(
  join(scratch, "eslint.config.mjs"),
  `export default [
  {
    files: ["**/*.ts"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: ${JSON.stringify(rules)},
    linterOptions: { reportUnusedDisableDirectives: "error" }
  }
]
`
)
writeFileSync(join(scratch, "oxlint.json"), `${JSON.stringify({ rules })}\n`)

/**
 * One report on a probe: its line, the rule it names (`null` for a complaint about a directive),
 * and whether it is an error — a warning would not fail `pnpm run lint`, but it is not what the
 * docs call an error either.
 */
interface Hit {
  readonly line: number
  readonly rule: string | null
  readonly severity: "error" | "warning"
  readonly message: string
}

const at = (hits: ReadonlyArray<Hit>, line: number): ReadonlyArray<Hit> => hits.filter((hit) => hit.line === line)
/** The one error expected on `line`; its message is checked separately, by what it contains. */
const report = (line: number, rule: string | null) => ({ line, rule, severity: "error", message: expect.any(String) })

/**
 * Each probe's line numbers are the comments beside it. `console.log(…)` violates `no-console`,
 * `var` violates `no-var`; a line with both is what "a line that needs one of each" means. Each
 * recipe's line is one statement, the form dprint keeps on one line, so its comment stays put.
 */
const eslintProbe = [
  "// eslint-disable-next-line no-such-rule", // 1: a rule ESLint does not have
  "console.log(1)", // 2
  "// eslint-disable-next-line no-console", // 3: nothing on line 4 violates it
  "// eslint-disable-next-line no-console", // 4: stacked under line 3
  "console.log(2)", // 5
  "// oxlint-disable-next-line no-console", // 6
  "console.log(3)", // 7
  "console.log(4) // eslint-disable-line no-console", // 8
  "// eslint-disable-next-line no-var", // 9: stacked, the upper one
  "// eslint-disable-next-line no-console", // 10: the lower one
  "var a = 1; console.log(a)", // 11
  "// oxlint-disable-next-line no-console", // 12: one of each: oxlint's above …
  "var b = console.log(2) // eslint-disable-line no-var" // 13: … ESLint's at the end
].join("\n")

const oxlintProbe = [
  "// oxlint-disable-next-line no-such-rule", // 1: an id oxlint does not know
  "console.log(1)", // 2
  "// eslint-disable-next-line no-console", // 3: the other prefix
  "console.log(2)", // 4
  "// oxlint-disable-next-line no-console, no-var", // 5: two ids on one line
  "var a = 1; console.log(a)", // 6
  "// oxlint-disable-next-line no-console", // 7: stacked, the upper one
  "// oxlint-disable-next-line no-var", // 8: the lower one
  "var b = 2; console.log(b)", // 9
  "// eslint-disable-next-line no-var", // 10: stacked, the upper one
  "// oxlint-disable-next-line no-console", // 11: the lower one
  "var c = 3; console.log(c)", // 12
  "// oxlint-disable-next-line no-console", // 13: one of each: oxlint's above …
  "console.log(4) // eslint-disable-line no-var" // 14: … ESLint's at the end
].join("\n")

let eslint: ReadonlyArray<Hit> = []
let oxlintHits: ReadonlyArray<Hit> = []

/**
 * A tool's JSON report. Its exit status alone cannot tell "problems found" from a crash: oxlint
 * exits 1 for a fatal error too (a config it cannot parse, a binary that is not there), so a
 * reply that is not JSON fails here, with what the tool said.
 */
const reportOf = (run: { readonly stdout: string; readonly stderr: string }, tool: string): string => {
  expect(run.stdout.trimStart(), `${tool} printed no report:\n${run.stderr}`).toMatch(/^[{[]/)
  return run.stdout
}

beforeAll(() => {
  const run = spawnSync(
    process.execPath,
    [
      eslintBin,
      "--config",
      join(scratch, "eslint.config.mjs"),
      "--no-config-lookup",
      "--format",
      "json",
      "--stdin",
      "--stdin-filename",
      "packages/core/src/lint-directive-probe.ts"
    ],
    { cwd: root, input: eslintProbe, encoding: "utf8" }
  )
  // 1 is "linted, problems found": the probes are built to have problems.
  expect(run.status, run.stderr).toBe(1)
  // oxlint-disable-next-line no-unsafe-type-assertion -- ESLint documents this output shape
  const reports = JSON.parse(reportOf(run, "ESLint")) as ReadonlyArray<{
    readonly messages: ReadonlyArray<{
      readonly ruleId: string | null
      readonly line: number
      readonly message: string
      readonly severity: number
    }>
  }>
  // ESLint's JSON numbers severities: 1 is a warning, 2 an error.
  eslint = reports.flatMap((file) =>
    file.messages.map((m) => ({
      line: m.line,
      rule: m.ruleId,
      severity: m.severity === 2 ? "error" : "warning",
      message: m.message
    }))
  )

  writeFileSync(join(scratch, "probe.ts"), oxlintProbe)
  const oxc = spawnSync(process.execPath, [
    oxlintBin,
    "--config",
    join(scratch, "oxlint.json"),
    "-f",
    "json",
    join(scratch, "probe.ts")
  ], {
    cwd: root,
    encoding: "utf8"
  })
  expect(oxc.status, oxc.stderr).toBe(1)
  // oxlint-disable-next-line no-unsafe-type-assertion -- oxlint documents this output shape
  const out = JSON.parse(reportOf(oxc, "oxlint")) as {
    readonly diagnostics: ReadonlyArray<{
      readonly code: string
      readonly message: string
      readonly severity: string
      readonly labels: ReadonlyArray<{ readonly span: { readonly line: number } }>
    }>
  }
  // A diagnostic's code names its rule in parentheses, as `eslint(no-console)`.
  oxlintHits = out.diagnostics.map((d) => ({
    line: d.labels[0]?.span.line ?? 0,
    rule: /\((.+)\)/.exec(d.code)?.[1] ?? d.code,
    severity: d.severity === "warning" ? "warning" : "error",
    message: d.message
  }))
})

describe("ESLint: an eslint-disable-next-line it cannot use is an error, and an oxlint- one is not read", () => {
  it("fails a directive that names a rule it does not have, and that directive silences nothing", () => {
    expect(at(eslint, 1)).toEqual([report(1, "no-such-rule")])
    expect(at(eslint, 1)[0]?.message).toContain("Definition for rule 'no-such-rule' was not found")
    expect(at(eslint, 2)).toEqual([report(2, "no-console")])
  })

  it("fails a directive it does not need (the config's reportUnusedDisableDirectives)", () => {
    expect(at(eslint, 3)).toEqual([report(3, null)])
    expect(at(eslint, 3)[0]?.message).toContain("Unused eslint-disable directive")
  })

  it("does not read oxlint- directives: the rule fires and nothing is said about the directive", () => {
    expect(at(eslint, 7)).toEqual([report(7, "no-console")])
  })

  it("covers exactly the next line: of two stacked directives the lower one works and the upper is unused", () => {
    expect(at(eslint, 9)).toEqual([report(9, null)])
    expect(at(eslint, 9)[0]?.message).toContain("Unused eslint-disable directive")
    expect(at(eslint, 11)).toEqual([report(11, "no-var")])
  })

  it("honors a disable-line at the end of the code line", () => {
    expect(at(eslint, 8)).toEqual([])
  })

  it("for a line that needs one of each, silences its own rule when its disable-line ends the line", () => {
    expect(at(eslint, 13)).toEqual([report(13, "no-console")])
  })

  it("reports nothing else on the probe", () => {
    expect(eslint.map((hit) => [hit.line, hit.rule])).toEqual([
      [1, "no-such-rule"],
      [2, "no-console"],
      [3, null],
      [7, "no-console"],
      [9, null],
      [11, "no-var"],
      [13, "no-console"]
    ])
  })
})

describe("oxlint: either prefix for its own rules, and an unknown id is silently ignored", () => {
  it("ignores an id it does not know: the rule still fires and nothing is said about the directive", () => {
    expect(at(oxlintHits, 2)).toEqual([report(2, "no-console")])
  })

  it("honors an eslint-disable-next-line for its own rules", () => {
    expect(at(oxlintHits, 4)).toEqual([])
  })

  it("takes several ids on one line", () => {
    expect(at(oxlintHits, 6)).toEqual([])
  })

  it("covers exactly the next line: of two stacked directives the lower one works and the upper does not reach the code", () => {
    expect(at(oxlintHits, 9)).toEqual([report(9, "no-console")])
  })

  it("the same whichever prefix each carries", () => {
    expect(at(oxlintHits, 12)).toEqual([report(12, "no-var")])
  })

  it("for a line that needs one of each, silences its own rule from the line above", () => {
    expect(at(oxlintHits, 14)).toEqual([])
  })

  it("reports nothing else on the probe", () => {
    expect(oxlintHits.map((hit) => [hit.line, hit.rule])).toEqual([
      [2, "no-console"],
      [9, "no-console"],
      [12, "no-var"]
    ])
  })
})
