/**
 * The T3 Env interop recipe of the module doc (`packages/env/src/index.ts`), run for real against
 * the `@t3-oss/env-core` dev-only fixture (pinned exactly at 0.13.11; DEVELOPER.md's supply-chain
 * policy).
 *
 * What the recipe promises: `createFinalSchema` hands `createEnv` a Standard Schema whose
 * `validate` runs `parseEnv`, so a failed env reaches `onValidationError` as the value-free issues
 * parseEnv built, and the recipe reports them by THROW — `Error("Invalid environment variables: [...]")`
 * — not as a Result (`createEnv` has no Result lane). Without the wiring, T3 Env 0.13.11 validates
 * the raw vendor schemas itself and its default failure lane writes every raw vendor issue to
 * `console.error` before throwing a bare `Error("Invalid environment variables")` (its dist
 * `index.js`, the `onValidationError` default and the `parsed.issues` branch): vendor issue text
 * can echo a value, valibot's url issue reads `Invalid URL: Received "hunter2-secret"` — pinned
 * below, so the console assertions are load-bearing.
 */
import { type EnvLike, parseEnv } from "@friday-friday/env"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { createEnv } from "@t3-oss/env-core"
import * as v from "valibot"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

const UrlField = z.string().url()
const EnvSchema = z.object({ DATABASE_URL: UrlField })
const ValibotField = v.pipe(v.string(), v.url())
const ValibotSchema = v.object({ DATABASE_URL: ValibotField })
const SECRET = "hunter2-secret"

/**
 * The module doc's recipe, over any Standard Schema vendor: `createFinalSchema` routes validation
 * through `parseEnv`, `onValidationError` throws with its issues. The doc block pins the zod
 * spelling; the schemas are parameters here so the echo case below can use the vendor whose raw
 * issues really echo the value. `field` is the `server` entry (the doc block's
 * `z.string().url()`), as in the doc.
 */
const recipe = (
  schema: StandardSchemaV1<EnvLike, { DATABASE_URL: string }>,
  field: StandardSchemaV1,
  runtimeEnv: Record<string, string | undefined>
): { readonly DATABASE_URL: string } =>
  createEnv({
    server: { DATABASE_URL: field }, // the shape: which variables exist, and where
    runtimeEnv,
    createFinalSchema: (): StandardSchemaV1<EnvLike, { DATABASE_URL: string }> => ({
      "~standard": {
        version: 1,
        vendor: "friday-friday",
        validate: (value) => {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Standard Schema's validate takes `unknown`; it is the runtimeEnv record
          const r = parseEnv(schema, value as EnvLike)
          return r.ok ? { value: r.value } : { issues: r.error.issues }
        }
      }
    }),
    // without this hook T3 Env's default writes the raw issues and throws its bare Error
    onValidationError: (issues) => {
      throw new Error(`Invalid environment variables: ${JSON.stringify(issues)}`)
    }
  })

/**
 * Runs `run` with the seven console output methods T3 0.13.11 could print through spied into
 * `calls` (`debug`, `dir`, `error`, `info`, `log`, `trace`, `warn`; restored before returning), so a
 * test can assert nothing was written and nothing echoed a value.
 */
const withSpiedConsole = (
  run: () => unknown
): { readonly thrown: unknown; readonly calls: ReadonlyArray<ReadonlyArray<unknown>> } => {
  const calls: Array<Array<unknown>> = []
  const capture = (...args: Array<unknown>): void => {
    calls.push(args)
  }
  const spies = [
    vi.spyOn(console, "debug").mockImplementation(capture),
    vi.spyOn(console, "dir").mockImplementation(capture),
    vi.spyOn(console, "error").mockImplementation(capture),
    vi.spyOn(console, "info").mockImplementation(capture),
    vi.spyOn(console, "log").mockImplementation(capture),
    vi.spyOn(console, "trace").mockImplementation(capture),
    vi.spyOn(console, "warn").mockImplementation(capture)
  ]
  try {
    return { thrown: run(), calls }
  } catch (error) {
    return { thrown: error, calls }
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
}

/** The lane the recipe promises: a throw whose message carries only the name-only issues. */
const expectRecipeThrow = (thrown: unknown): void => {
  expect(thrown).toBeInstanceOf(Error)
  if (!(thrown instanceof Error)) throw new Error("expected a throw")
  expect(thrown.message.startsWith("Invalid environment variables: ")).toBe(true)
  expect(thrown.message).not.toContain("Invalid URL") // the vendor's why stays out too
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse is `any`; the message is this recipe's own throw
  const issues = JSON.parse(thrown.message.replace("Invalid environment variables: ", "")) as Array<{
    message: string
    path: ReadonlyArray<string | number>
  }>
  expect(issues).toEqual([{ message: "DATABASE_URL is invalid", path: ["DATABASE_URL"] }])
}

describe("the T3 Env interop recipe", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("a valid env resolves to the schema's output", () => {
    const env = recipe(EnvSchema, UrlField, { DATABASE_URL: "postgres://localhost/app" })
    // env: { readonly DATABASE_URL: string } — typed from createFinalSchema's output
    expect(env.DATABASE_URL).toBe("postgres://localhost/app")
  })

  it("a failed env (zod) never reaches console, and reports the name-only issues by throw", () => {
    const { calls, thrown } = withSpiedConsole(() => recipe(EnvSchema, UrlField, { DATABASE_URL: SECRET }))
    expect(calls).toEqual([]) // T3's default lane would console.error here
    expect(JSON.stringify(calls)).not.toContain(SECRET)
    expectRecipeThrow(thrown)
  })

  it("a failed env (valibot) fails the same way: the vendor's value-echoing issue stays off the log", () => {
    const { calls, thrown } = withSpiedConsole(() => recipe(ValibotSchema, ValibotField, { DATABASE_URL: SECRET }))
    expect(calls).toEqual([])
    expect(JSON.stringify(calls)).not.toContain(SECRET)
    expectRecipeThrow(thrown)
  })

  // The premise the two tests above lean on, pinned so a vendor change cannot silently void them:
  // valibot's raw url issue echoes the value, so T3 Env's default failure lane would print the
  // secret to console.error if the recipe's createFinalSchema wiring were removed.
  it("valibot's raw issue echoes the secret (what the recipe's lane keeps off the log)", () => {
    const raw = v.safeParse(ValibotSchema, { DATABASE_URL: SECRET })
    expect(raw.success).toBe(false)
    if (!raw.success) {
      expect(JSON.stringify(raw.issues)).toContain(SECRET)
    }
  })
})
