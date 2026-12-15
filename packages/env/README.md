# @friday-friday/env

Environment variables as data: `parseEnv` runs a Standard Schema over `process.env` (or `import.meta.env`, or a fixture) and returns `Result<T, ValidationFailure>` whose issue messages are built from the variable name only — a failed startup names the variable, and no value or derived copy of a secret can reach the failure, so it is safe to log or stringify.

<!-- llms - `@friday-friday/env` — `parseEnv(schema, env?)`: Standard Schema over `process.env`/`import.meta.env`; ValidationFailure field errors built from the variable name only (`NAME is missing`/`NAME is invalid`, so no value or derived copy of a secret is echoed), blank values count as unset; a bad environment is `Err` data and never a throw — only a defect throws, as `Panic` (a vendor `validate` that throws: `Panic(cause)`; a schema that validates asynchronously — any `validate` that answers with a promise — gives `Panic` naming `parseAsync`, because `parseEnv` validates synchronously). T3 Env (`@t3-oss/env-core`) interop documented. -->

## Try it

```ts
import { parseEnv } from "@friday-friday/env"
import { z } from "zod" // any Standard Schema vendor

const Env = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url()
})

const good = parseEnv(Env, { DATABASE_URL: "postgres://localhost/app", PORT: "5433" })
// good: Result<{ PORT: number; DATABASE_URL: string }, ValidationFailure>
// -> Ok({ PORT: 5433, DATABASE_URL: "postgres://localhost/app" })  (values arrive as strings; the schema coerces)

const bad = parseEnv(Env, { DATABASE_URL: "sk_live_SECRET", PORT: " " })
// the blank PORT counts as unset, so the default applies — and the secret is never echoed:
// -> Err({ _tag: "ValidationFailure", issues: [{ message: "DATABASE_URL is invalid", path: ["DATABASE_URL"] }] })
// with DATABASE_URL absent instead, the message reads "DATABASE_URL is missing"
```

Call it at module load — `parseEnv(Env)` reads the live `process.env` — and branch on `r.ok` instead of catching: the Result is plain data, so a bad env can be surfaced, logged, or defaulted without a throw at import time. Every value arrives as a `string`, so schemas coerce numbers themselves (`z.coerce.number()`) and parse booleans strictly — never `z.coerce.boolean()`, which is JS truthiness (`"false"` becomes `true`); use `z.stringbool().default(false)` (Zod 4) or a Valibot picklist+transform, both tested recipes.

## Install

```sh
pnpm add @friday-friday/env @friday-friday/schema @friday-friday/core zod
```

Schema and core are peers (ADR-0006: one copy per app). Your Standard Schema vendor stays your own dependency (`zod` in the example).

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                    | range         | floor tested by CI |
| ----------------------- | ------------- | ------------------ |
| `@friday-friday/schema` | `workspace:^` | workspace          |
| `@friday-friday/core`   | `workspace:^` | workspace          |

No vendor peer: any Standard Schema V1 schema works (Node >= 24 per `engines`). Zod ^4.6.7, Valibot ^1.5.0 and ArkType ^2.2.9 are dev-only test fixtures; the CI peer-floor matrix has no row for this package because it has no vendor peer. `@t3-oss/env-core` 0.13.11 is a dev-only fixture too — never a dependency or peer: it compiles the T3 interop recipe (module doc, `packages/env/src/index.ts`) under `pnpm run docs:check` and runs it in `packages/env/test/t3-env.test.ts`. The pin is exact so a range cannot re-resolve the recipe's checked facts (what T3 Env logs, what it throws) onto a version nobody verified; a re-pin re-checks them against the shipped source (DEVELOPER.md's supply-chain policy also requires a version at least 24 h old).

## Errors

| tag                 | props                                                   | `/wire` status            | owner                   |
| ------------------- | ------------------------------------------------------- | ------------------------- | ----------------------- |
| `ValidationFailure` | `issues` (required: `ReadonlyArray<{ message, path }>`) | 422 (RFC-0001 §6 default) | `@friday-friday/schema` |

`parseEnv` produces no other tag: a bad env never throws — it resolves `Err`. Only a defect throws, never as an `Err`. `parseEnv` validates synchronously (through schema's `parse`), so either of these throws at import time: a vendor `validate` that throws gives `Panic(cause)`; a schema that validates asynchronously — any `validate` that answers with a promise — gives `Panic` naming `parseAsync`. A vendor may also answer a throwing check or transform with a promise (zod 4.6.7 does), which reads as the second case: schema's `parse` names that possibility in the Panic and silences the refused native Promise's rejection, so a throwing transform in an env schema fails startup with that readable Panic — not with the vendor's error as an unhandled rejection behind it (the original itself is only on `parseAsync`'s `Panic(cause)`; decision 2026-12-15).

## API

- `parseEnv<S extends StandardSchemaV1>(schema, env?): Result<StandardSchemaV1.InferOutput<S>, ValidationFailure>` — validate `env` (default: the live `process.env`, `{}` where no `process` global exists) after blank values are dropped; `Ok(output)` with the schema's coerced values, or `Err(ValidationFailure)` whose messages read `NAME is missing` / `NAME is invalid` / `env is invalid` (a root-level issue, e.g. an object-level `refine`).
- `envRecord(overrides?: EnvLike): EnvLike` — the provided record, else the live `process.env`, else `{}`; exported for tests and custom sources.
- Type `EnvLike` — any string-keyed record: `process.env`, `import.meta.env`, a test fixture. Vite's boolean `DEV`/`PROD` members cannot be expressed in it `U`; at runtime non-string values are tolerated (tested).
- The runtime surface is exactly `parseEnv` and `envRecord` — `ok`/`err` come from core, not re-exported (#34).

## When not to use this

- Client/server splitting and per-environment schema selection: T3 Env owns that — `@t3-oss/env-core`, or `@t3-oss/env-nextjs`; its `clientPrefix` is enforced at a type level and at runtime. How it reports failures (checked against its shipped source at 0.13.11): every raw vendor issue is written with `console.error`, then `Error("Invalid environment variables")` is thrown — the issues reach the log, not the error, and vendor issue text can echo a value (the first trap below). `createEnv` has no `validation` option: to validate through `parseEnv`, return a Standard Schema from its `createFinalSchema` option whose `validate` calls `parseEnv`, and throw from `onValidationError` — the issues it receives are then built from variable names only. The recipe lives in the module doc (`packages/env/src/index.ts`): `pnpm run docs:check` compiles it against the fixture, and `packages/env/test/t3-env.test.ts` runs it — a failed env throws the name-only issues, and nothing raw (nothing of a value) reaches the console. T3 Env calls `createFinalSchema` on the client too, where the server variables are absent, so branch on the `isServer` argument it is given or keep the hook in a server-only module (T3 Env's own default validates only the client and shared variables there). Interop is documented, not competed (Design Report §5.9).
- Need the vendor's why (`expected >= 1024`, a custom `refine` message) while debugging: `parseEnv` deliberately discards vendor text; run the schema through `parse` from `@friday-friday/schema` locally, and give cross-field checks a field path so the failure names a variable.
- Config beyond env-shaped records: nothing here is a config framework — bring your own schema and record.
- Blank-as-unset would be wrong for a variable that may legitimately be empty: use `.default("")` (or `.default(" ")`) so an unset still lands on a value.

## Traps absorbed

- Vendors echo the received value (`… but received "sk_live_…"`), and a transform in the pipe (`trim`, `toUpperCase`, `parseJson`) makes them echo a derived copy that no value match can catch — issue messages are rebuilt from the variable name and whether it was set, so no value, trim, case change, or JSON-path echo can leak (Design Report §5.9; #49, #56).
- A path segment below the variable name is data (a `record` key inside a JSON-valued variable), so the path stops at the name (#56).
- `FOO=` in a .env file arrives as `""` and vendors treat it as a value; `z.coerce.number()` turns `""`/`" "` into `0` — blank and whitespace-only values are dropped before validation, so `.optional()` gives `undefined`, `.default(x)` applies, a required variable set to `""` fails as missing, and surrounding whitespace on a real value is kept (#34, #56).
- Edge runtimes have no `process` global: the default source is `{}`, never a `TypeError` (#34).
- `z.coerce.boolean()` is JS truthiness (`"false"` becomes `true`): strict-boolean recipes (`z.stringbool()`, a Valibot picklist+transform) are documented in the module header and tested (#34).
- The Result is plain data, so a bad env can be surfaced, logged, or defaulted at startup without a throw at import time (Design Report §5.9).
- The record you pass is never mutated: blank values are filtered into a copy, so a test fixture keeps its `FOO: ""` (tested). T3 Env's `emptyStringAsUndefined` goes the other way: off by default, and when on it deletes exact `""` from the record itself and leaves whitespace as a value (0.13.11, probed).
- Redacting normalized copies of each value was tried and rejected: transforms are open-ended (base64, split, slice), so no list of derived forms is complete and each form costs bytes — building the message from the name alone is the only closed-form answer (#49 → #56; module header).

## Further

[../../GLOSSARY.md](../../GLOSSARY.md) · [RFC-0001](../../docs/spec/rfc-0001-core.md) §2 (`ValidationFailure`), §6 (422 default) · [ADR-0005](../../docs/adr/0005-core-owns-the-fixed-vocabulary.md) (schema owns the tag) · [ADR-0006](../../docs/adr/0006-suite-packages-are-peer-dependencies.md) (peers) · [`@friday-friday/schema`](../schema) (the `parse` underneath) · [`@friday-friday/next`](../next) (`action` applies the same `ValidationFailure` shape to FormData) · end-to-end usage: [`../../examples/next-app`](../../examples/next-app)
