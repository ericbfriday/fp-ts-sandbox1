/**
 * #124: a factory re-exported through a barrel file is flagged on the consumer side, through a
 * namespace member and a direct named import. This is the one case RuleTester cannot pin (its
 * test cases are single files); the fixtures under fixtures/cross-file/ are typechecked by the
 * plugin tsconfig (they sit under test/), so the program here is real.
 */
import { ESLint } from "eslint"
import { join } from "node:path"
import tseslint from "typescript-eslint"
import { describe, expect, it, vi } from "vitest"
import plugin from "../src/index.ts"

// Building the fixture's type-aware program takes seconds on a cold machine (see rules.test.ts).
vi.setConfig({ testTimeout: 30_000 })

const fixtureDir = join(import.meta.dirname, "fixtures", "cross-file")

describe("no-instanceof-tagged-error across files", () => {
  it("flags a factory through a barrel re-export, namespace or named", async () => {
    const eslint = new ESLint({
      cwd: fixtureDir,
      overrideConfigFile: true,
      overrideConfig: [{
        files: ["*.ts"],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { projectService: true, tsconfigRootDir: fixtureDir }
        },
        plugins: { "@friday-friday": plugin },
        rules: { "@friday-friday/no-instanceof-tagged-error": "error" }
      }]
    })
    const results = await eslint.lintFiles(["consumer.ts"])
    expect(results).toHaveLength(1)
    expect(results[0]!.messages.map((message) => message.ruleId)).toEqual([
      "@friday-friday/no-instanceof-tagged-error",
      "@friday-friday/no-instanceof-tagged-error"
    ])
  })
})
