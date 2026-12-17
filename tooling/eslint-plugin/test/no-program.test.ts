/**
 * Without `parserOptions`, typescript-eslint's parser supplies parserServices whose
 * `program` is `null` — not `undefined` — and the nullish case must mean "no type
 * information", not a crash: `services()` once let the null through and the type-aware
 * rules died with `TypeError: Cannot read properties of null (reading 'getTypeChecker')`
 * at the first type query (ESLint exits 2). The repo's own config always supplies a
 * program through `projectService`, so only a consumer without `parserOptions` hit it.
 * `no-try-around-redirect` reads imports and scope, not types, so it still reports with
 * no program at all. ESLint's `Linter` (RuleTester cannot express a configured parser
 * without `parserOptions`) pins all four behaviors.
 */
import plugin from "@friday-friday/eslint-plugin"
import { Linter } from "eslint"
import tseslint from "typescript-eslint"
import { describe, expect, it } from "vitest"

const linter = new Linter()

// The parser is configured; `parserOptions` deliberately is not — that is the whole point.
const config: Array<Linter.Config> = [
  {
    files: ["**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    plugins: { "@friday-friday": plugin },
    rules: {
      "@friday-friday/must-use-result": "error",
      "@friday-friday/no-try-around-redirect": "error",
      "@friday-friday/no-instanceof-tagged-error": "error",
      "@friday-friday/no-inferred-required-error-props": "error"
    }
  }
]

describe("the rules under a parser with no program", () => {
  it("must-use-result reports nothing for a discarded Result instead of crashing", () => {
    const messages = linter.verify("import { ok } from \"@friday-friday/core\"\nok(1)\n", config, "no-program.ts")
    expect(messages).toEqual([])
  })

  it("no-instanceof-tagged-error reports nothing for instanceof against a factory instead of crashing", () => {
    const messages = linter.verify(
      "import { NotFound } from \"@friday-friday/core\"\ndeclare const e: unknown\nif (e instanceof NotFound) {}\n",
      config,
      "no-program.ts"
    )
    expect(messages).toEqual([])
  })

  it("no-inferred-required-error-props reports nothing for a props-less build instead of crashing", () => {
    const messages = linter.verify(
      "import { taggedError } from \"@friday-friday/core\"\ntaggedError(\"ValidationFailure\")()\n",
      config,
      "no-program.ts"
    )
    expect(messages).toEqual([])
  })

  it("no-try-around-redirect still reports: it needs only the import and the scope", () => {
    const messages = linter.verify(
      "import { redirect } from \"next/navigation\"\n" +
        "function f() { try { redirect(\"/x\") } catch (e) { console.error(e) } }\n",
      config,
      "no-program.ts"
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.ruleId).toBe("@friday-friday/no-try-around-redirect")
    expect(messages[0]?.messageId).toBe("noTryAround")
  })
})
