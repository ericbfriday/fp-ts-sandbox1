# 2026-12-15 — Prisma's not-null violation (`P2011`) is not mapped; the same event under pg is `Err(NotNullViolation)`

**Status: proposed (awaiting Eric) at the time; decided 2026-12-15 — see below.** Nothing in the
tree changed when this was written: the facts below are read from the vendors' source and pinned
by `U` fixtures (`packages/db/test/_fixtures.ts`, `db.test.ts`), and every fix was a prototype a
script applied, measured and reverted. This note gathers what the db README's "Errors" bullet and
the plan's register row said, adds the prior art, and prices every option — including the
raw-query question the row left unpriced.

**Decision (2026-12-15).** Eric decided to map `P2011` and delegated two judgment calls — the
gate and raw queries. The agent's judgment: prototype A (with Prisma 6's column read) plus the
Neon `sourceError` walk (N, option 1 of `2026-12-14-db-neon-sourceerror.md`), with db's gate in
`.size-limit.json` at 1.1 kB (from 1 kB; the two fixes measure 1027 B min+gz together at the
landed tip), and raw queries' integrity violations stay defects — option 3 declined: a raw query
is where the app has stepped outside Prisma's types on purpose, the shapes were read from source
and not provoked when this was written (both generations' raw 23502 shapes were provoked later
the same day — see the `U` list below), and a default status map answers 500 for these tags anyway
(RFC-0001 §6).

## What was found (2026-12-15)

**Prisma 6.19.3** (prisma/prisma-engines at tag `6.19.3`; read first, provoked later the same
day by `packages/db/capture/capture-prisma-not-null.mjs` — both model-query shapes below arrived
exactly as read): SQLSTATE `23502`
becomes the user-facing error `P2011`, "Null constraint violation on the {constraint}"
(`libs/user-facing-errors/src/query_engine/mod.rs` 139–143), with the column PostgreSQL names in
`meta.constraint`, an array (`quaint/src/connector/postgres/error.rs` 73–76; a field list is
serialized untagged, `query_engine/mod.rs` 7–14): `["title"]`, or `[]` when PG names no column, as
for a domain's NOT NULL constraint (`quaint/src/error/mod.rs` 36–45;
`src/backend/executor/execExprInterp.c` 3813–3821 at `REL_16_STABLE`). `@prisma/client` 6.19.3
passes `meta` on, `modelName` added (`runtime/library.mjs`, bundled).

**Prisma 7.10.1**: `@prisma/adapter-pg`'s `case "23502"` names the kind `NullConstraintViolation`
but lifts a column only out of a `Key (…)` detail line, which a NOT NULL violation does not carry,
so `constraint` stays undefined (`dist/index.js` 436–452, 493–499); the client engine maps the kind
to `P2011` and renders the missing constraint "(not available)"
(`packages/client-engine-runtime/src/user-facing-error.ts` 159–160, 267–275). The column is in the
driver's `originalMessage` text and nowhere else.

**A raw query** is wrapped as `P2010` whatever the adapter mapped (the same file, 82–88): Prisma 6
keeps `{ code, message }` in `meta`, Prisma 7 the adapter's cause, with `originalCode` and the `kind`.

**What the mappers do with all that** (each line pinned by a test): `mapPgError` on pg's own
`23502` gives `NotNullViolation { column: "title" }` (captured 2026-11-17 against PostgreSQL 16.15);
`mapPrismaError` on `P2011` gives `null`, as it does on `P2010` wrapping `23502`, `23503` or `23505`.
`null` is the caller's cue to rethrow, so the boundary answers 500. The same database event — a row
that breaks a NOT NULL constraint — is a value to `mapPgError` and a defect to `mapPrismaError`, on a
model query and on a raw one.

What that costs a caller is narrower than it sounds. RFC-0001 §6 gives `NotNullViolation` no status
of its own ("everything else→`500` as `InternalDefect`"), so a default status map answers 500 either
way; the mapped value buys the branch (`NotNullViolation.is`, the column name under Prisma 6), not a
different answer. And a NOT NULL violation that reaches the database on a model query is more often
a bug than bad input, Prisma's generated input types refusing an omitted required field (`U`: not
checked against a generated client — checked later the same day for an explicit `null`: the
generated 6.19.3 client refuses it before any query, `PrismaClientValidationError`, see the `U`
list) — the argument for leaving it a defect.

## Why Prisma does this (read from the vendors' source)

Prisma gives the violation a code of its own instead of passing the SQLSTATE through. In Prisma 6
the Rust engine converts quaint's `NullConstraintViolation` variant-wise into its user-facing enum
and serializes it into `meta` (`libs/user-facing-errors/src/quaint.rs` 25–33; `lib.rs` 50–56), so
everything the driver knew is in `meta.constraint`. In Prisma 7 there is no engine:
`@prisma/adapter-pg` converts the driver error once, for model and raw queries alike
(`dist/index.js` 702), and its parser knows the shape of a unique key (`Key (a, b)=(…)`) but not of
a NOT NULL violation, whose detail is `Failing row contains …` or absent
(`src/backend/executor/execMain.c` 2073–2079 at `REL_16_STABLE`). So in the generation that matters
going forward the column is simply not on the error.

## Prior art: who classifies a not-null violation

Read on 2026-12-15 from each library's shipped code (`npm pack`; nothing installed or run); every
version is the registry's `latest` that day. What a caller receives for SQLSTATE `23502` from
PostgreSQL:

| library@version | what a caller gets | where |
|---|---|---|
| `@unthrown/drizzle@0.3.0` — the Design Report's pointer for "a fuller Drizzle integration" (§5.9) | a **value**: `NotNullViolation { column, table }` in the error channel, one of five `23xxx` tags (`PgQueryError`); every other failure, connection loss included, goes to the defect channel | `dist/session-B8fOq5ar.mjs` 76–82, 115–138, 192; `dist/db-DAB1wOSi.d.mts` 94 |
| `@mikro-orm/core@7.2.14` + `@mikro-orm/sql@7.2.14` | a thrown `NotNullConstraintViolationException`, carrying every own property of the driver error, `detail` and `hint` appended to the message | sql `dialects/postgresql/PostgreSqlExceptionConverter.js` 7–12, 15, 26–27 (the platform's default converter, `BasePostgreSqlPlatform.js` 9); core `exceptions.js` 4–13, 88–92 |
| `@effect/sql-pg@4.2.1` | a thrown tagged `SqlError` whose reason is `ConstraintError`, the catch-all for class 23 other than `23505` (which alone gets `UniqueViolation`); no column, no constraint name | `src/internal/sqlError.ts` 37–75 (55–60) |
| `sequelize@6.37.8` | a thrown generic `DatabaseError`: its `formatError` classifies `23503`, `23505` and `23P01` and has no `23502` case. Its own validator raises "notNull Violation" before the query | `lib/dialects/postgres/query.js` 242–311; `lib/instance-validator.js` 187–194 |
| `drizzle-orm@0.45.4` | the driver's error on `cause` of `DrizzleQueryError`; no classification (no `2350x` literal in the package) | `errors.js` 10–20; `pg-core/session.js` 38–42 |
| `typeorm@1.1.4` | a thrown generic `QueryFailedError`, with the driver's own properties copied onto it | `error/QueryFailedError.js` 9–26 |
| `kysely@0.29.9` | the driver's error, untouched | `dist/` (three error classes, none for a SQLSTATE) |
| `prisma-error-mapper@0.3.1` | not covered: it maps `P2002`, `P2015`, `P2025` and `P1012` | `dist/codes.js` 2–9 |

Six keyword searches of the registry the same day (first twelve results each) surfaced no other
Prisma-code mapper and no Result-oriented pg helper. None of these libraries reads `P2011`: for them
the question is pg's `23502`, which `mapPgError` already maps.

What the table says for this decision: every library that models integrity violations as *expected
outcomes* names a not-null violation — `@unthrown/drizzle` as a value with the column, MikroORM as a
class; Effect files it under a general constraint class; the rest leave it as the driver's error.
This repo already agrees with the first row for pg's `23502`; the gap is only that its Prisma mapper
does not. Two things in that row are not a model to copy: its errors are `Error` subclasses carrying
`table` and the driver's `detail` (made non-enumerable so that `JSON.stringify` skips it,
`session-B8fOq5ar.mjs` 22–38), where IDEA §4.2 keeps this repo's errors plain data with schema names
only; and it treats connection loss as a defect, where #88 made it `DbUnavailable`. A landed mapping
here would read one thing: the first string of `meta.constraint`.

## What the spec says

- **Design Report §5.9** names `23505`, `23503`, `P2002` and `P2025`, and says of the Prisma codes:
  "These codes come from Prisma's long-standing error reference and were not re-verified this pass."
  `NotNullViolation` — pg's `23502` — is an addition the implementation made under the report's
  intent (structural reads of driver codes), as are the connection codes (#88, #99).
- **IDEA §4** locks no db code (none of its eleven decisions names the mappers), so mapping `P2011`
  changes no locked decision. **IDEA §4.2** — errors are plain data, `cause` stays server-side —
  holds either way: a mapping would carry `column`, a schema name, and read nothing from a message.
- **The size gate is what blocks it, and the gate is tighter than the rule.** IDEA §8: "each adapter
  ≤ 2 kB excluding peers"; `CONTRIBUTING.md` ("Size budgets are hard: … adapters ≤ 2 kB of their own
  code") and `DEVELOPER.md` ("the report's adapter budget is '≤ 2 kB excluding peers'") repeat it.
  The root `.size-limit.json` gives `@friday-friday/db` **1 kB** — as it does `hono`, `trpc`,
  `tanstack-start`, `env`, `effect`, `query` and next's root entry. So db's entry is half the stated
  bar, and raising it to 1.1 kB stays inside every rule the repo writes down.
- **RFC-0001 §6**: "everything else→`500` as `InternalDefect`" — `NotNullViolation` has no default
  status, so a mapping changes the value the handler holds, not the answer a default status map gives.

## The prototypes (reverted edits; never in the tree)

Three edits, combinable. Each was applied by a script to `packages/db/src/index.ts` in a worktree at
`91f98d5`, built (`pnpm --filter @friday-friday/db run build`, after one full `pnpm run build`),
measured by `size-limit --json` with only db's entry (the budget's metric: minified and gzipped,
`@friday-friday/core` and `@friday-friday/schema` ignored; size-limit's kB is 1000 B), exercised on
fixtures, then reverted.

- **A — map `P2011`.** `PRISMA_CODE` gains `11` (`20(0[23]|1[01]|25|39)`); `prismaLocationOf` reads
  one more place (`?? firstOf(meta?.["constraint"])`); one branch before `P2025`:
  `if (code === "P2011") return NotNullViolation({ ...defined({ column: prismaLocationOf(node).field }), cause: e })`;
  `NotNullViolation` joins the return type. **A′** is the same without the location read.
- **B — raw queries' integrity violations.** The `P2010`/`P2039` branch returns whatever `mapPgError`
  makes of the wrapped error, instead of only `DbUnavailable`. For Prisma 7 a cause carrying
  `originalCode` is offered to it as `{ code, constraint: index, column: fields[0] }` (**B′**; **B**
  passes the code alone). `cause` is re-pointed at the thrown error with `Object.assign`: the
  factories take a `cause` but the result type declares none, so a spread with `cause` does not
  typecheck (TS2353).
- **N — the Neon fix**, option 1 of `2026-12-14-db-neon-sourceerror.md` verbatim (`findCoded` also
  descends into `sourceError`).

| variant | size-limit (min+gz) | vs db's 1 kB gate |
|---|---|---|
| today (`91f98d5`) | 995 B | 5 B under |
| N — the Neon fix (the Neon note's 1003 B, reproduced) | 1003 B | 3 B over |
| A′ — `P2011`, no column | 1013 B | 13 B over |
| A — `P2011`, with Prisma 6's column | 1017 B | 17 B over |
| A + N | 1027 B | 27 B over |
| B — raw integrity, no location | 1034 B | 34 B over |
| B′ — raw integrity, with Prisma 7's location | 1051 B | 51 B over |
| A + B | 1055 B | 55 B over |
| A + B′ | 1074 B | 74 B over |
| A + B′ + N | 1083 B | 83 B over |

What each maps, on the fixtures (the mapped value's `cause` is the thrown error throughout):

- A: Prisma 6's `P2011` → `NotNullViolation { column: "title" }`, or `NotNullViolation {}` when PG
  named no column; Prisma 7's → `NotNullViolation {}`. Raw queries are unchanged.
- B: `P2010` wrapping `23502`, `23505` or `23503` → `NotNullViolation {}`, `Conflict {}`,
  `ForeignKeyViolation {}` on both generations (Prisma 6's raw `meta` carries only `code` and
  `message`); B′ adds the constraint name on Prisma 7 (`Conflict { constraint: "users_email_key" }`).
- Unchanged under every variant: `P2010`/`P2039` wrapping `57P01` → `DbUnavailable` on both
  generations; `42P01` and `08P01` wrapped in `P2010` → `null`; Neon's message-only failures → `null`.
  N: Neon's fetch failure → `DbUnavailable`.

Typecheck and suite, as pinned (no expectation flipped): `tsc -p tsconfig.json` reports one error
under every variant that adds a mapping — the return-type pin `mapPrismaError: Conflict |
ForeignKeyViolation | NotFound | DbUnavailable | null` (`db.test-d.ts:25`, which `tsc` points at 27,7);
N alone typechecks. `vitest run packages/db` fails exactly the gap tests and nothing else: A fails
the `P2011` pin and the type pin, B′ the raw-`23502` pin and the type pin, N the Neon gap pin,
A + B′ + N four tests. Of the suite's 118 tests, 116, 116, 117 and 114 pass respectively, counted
from the real path; under a symlinked `/tmp/…` path vitest books the type pin as an unhandled error
instead — the same failures, and exit code 1 either way.

## Options, with their true cost

1. **Map `P2011` → `NotNullViolation` (A).** Parity with `mapPgError`: the same event gives the same
   tag under every driver this package reads. Prisma 6's column comes along; Prisma 7 has none to
   give. Cost: +22 B, and db's gate does not hold. It flips two pins, both written for that day: the
   `P2011` test in `db.test.ts` and the return type in `db.test-d.ts`.
2. **A′ — map it without the column.** +18 B, still over the gate, and it drops what Prisma 6 knows.
   No reason to prefer it.
3. **Map raw queries' integrity violations too (B or B′).** `P2010`/`P2039` wrapping `2350x` becomes
   that SQLSTATE's tag, as it already is for a connection failure. Cost: +39 B (B) or +56 B (B′)
   alone, +60 B or +79 B with A. It adds a second Prisma 7 read path (`originalCode`,
   `constraint: { index | fields }`) for shapes that are `U`, and a raw query is where the app has
   stepped outside Prisma's types on purpose. The plan's row asked the question; this is its price.
4. **Document only (today's state).** 995 B, no behavior change. The README, the TSDoc, the plan and
   five `U` fixtures say exactly what happens. The miss stays: under Prisma, `NotNullViolation.is`
   can never answer, and a handler written against pg's `NotNullViolation` rethrows under Prisma.
5. **Raise the gate.** Nothing else ships without this, and it is one number for both open db notes:
   A + N is 1027 B, so 1.05 kB covers both fixes with 23 B to spare; 1.1 kB covers everything measured
   (1083 B) with 17 B to spare. The stated rule allows 2 kB.
6. **Rejected: reading the column out of Prisma 7's `originalMessage`** (`null value in column "title"
   of relation "posts" …`). Codes are read, not messages (#99); the same text on any other error would
   map too.

## Decided (was: for Eric to decide)

- **Map `P2011` (A), or leave it documented (option 4)?**
- **If mapping, where does db's entry in `.size-limit.json` go** — 1.05 kB for the two fixes, or 1.1 kB
  to leave room for raw queries as well? The same number settles
  `2026-12-14-db-neon-sourceerror.md`; decide the two together.
- **Raw queries' integrity violations: map (B or B′), or stay defects?**
- The agent's recommendation, for what it is worth: A and N in one change, with the gate at 1.1 kB,
  and raw queries left as defects. A is parity with what `mapPgError` already promises and with the
  one prior art this package points at, for 22 B inside the stated bar; N restores a contract the
  README states. B buys a typed branch for shapes that were read, not provoked when written (both
  generations' raw 23502 shapes were provoked later that day), and that a default
  status map answers 500 anyway.

## Not verified (U)

- Nothing here was provoked when the note was written. Later the same day the capture harness's
  NOT NULL probe (`packages/db/capture/capture-prisma-not-null.mjs`, PostgreSQL 16.16) provoked
  the Prisma 6 shapes: both model-query `P2011` variants arrived exactly as read (`meta.constraint`
  `["name"]` through schema/DB drift — NOT NULL in the database, optional in `schema.prisma` —
  and `[]` through a NOT NULL domain), and a `null` handed from plain JavaScript to a REQUIRED
  field is refused by the generated client before any query (`PrismaClientValidationError`,
  "Argument `name` must not be null."; the probe counted 0 rows in the table afterwards). One
  reading was wrong: the raw `P2010`'s `meta.message` is PostgreSQL's DETAIL line ("Failing row
  contains …"), not the "null value in column …" primary message. Later still, the second
  standalone project (`packages/db/capture/prisma7/`, Prisma 7.10.1 + `@prisma/adapter-pg`
  7.10.1 over pg 8.23.1) provoked Prisma 7's shapes too: the model-query `P2011` (the adapter
  cause's `constraint` an own prop holding `undefined`, the "(not available)" message) and the
  raw `P2010` (kind `NullConstraintViolation`, the wrapper carrying the PRIMARY message — unlike
  Prisma 6's raw P2010) arrived exactly as read, and the required-field refusal is the same
  `PrismaClientValidationError` as on Prisma 6. Later still, a BEFORE INSERT trigger nulling a
  NOT NULL column the schema itself requires (schema and database in agreement, the create
  handing a valid name) was captured on both generations: P2011 as on the drift path — the
  refusal is about what the client's types allow, not about drift being the only route to the
  server-side violation. Still unprovoked (`U`): Prisma's `P1002`, the
  `meta.target` variants, and adapter-pg's `{ fields }` unique shape.
- The sizes are this machine's (Node 24.18.0, the repo's pinned tsdown and size-limit), one build per
  variant; the comparison with the gate, not the exact byte, is the decision input. The prototypes ran
  under Vitest on Node only — no Bun or Deno leg — and the example app was not rebuilt against them.
- The prior art was read, not run: no library was installed or executed. `@effect/sql-pg`'s reason
  classes were read from its own `classifySqlState`, not from `effect`'s `SqlError.ts`. The registry
  search covered six keyword queries, first twelve results each.
- "A NOT NULL violation on a model query is more often a bug than bad input" is a judgement. The
  generated 6.19.3 client was since checked for an explicit `null` (it refuses before any query,
  first bullet); whether refusals make the database-side violation rarer in practice is still a
  judgement.
- `@unthrown/drizzle@0.3.0` peers `drizzle-orm ^1.0.0-rc.5-0`, `pg ^8.16.0` and `unthrown ^5.10.0`
  (its `package.json`). This repo's captures used drizzle-orm 0.45.4; whether the two install
  together was not tried.
