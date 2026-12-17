# @friday-friday/db

Maps PostgreSQL driver and ORM throws (pg, postgres-js, drizzle-orm, Prisma 6/7) onto tagged
errors by reading their error shapes structurally — so a duplicate key becomes `Err(Conflict)`
and a dead database becomes `Err(DbUnavailable)`, without importing any vendor.

<!-- llms - `@friday-friday/db` — DB error mappers: `mapPgError` (SQLSTATE 23505 -> Conflict, 23503 -> ForeignKeyViolation, 23502 -> NotNullViolation; class 08 except 08P01, 57P01-57P03, socket codes ECONNREFUSED/ECONNRESET/ENOTFOUND/ETIMEDOUT and postgres-js CONNECT_TIMEOUT/CONNECTION_CLOSED -> DbUnavailable; pg's codeless bare-`Error` messages are not read), `mapPrismaError` (P2002 -> Conflict, P2003 -> ForeignKeyViolation, P2011 (model query) -> NotNullViolation, P2025 -> NotFound, P1001/P1002/P1008/P1017 and P2010/P2039 wrapping a connection SQLSTATE -> DbUnavailable, read from `code` or `errorCode`; a raw query's integrity violation deliberately stays unmapped; Prisma 6's codeless lazy-connect error is read by its "Can't reach database server" text on `PrismaClientInitializationError` only), `mapDbError` (Prisma then PG). `Conflict`, `NotFound`, `DbUnavailable` are core's factories (ADR-0005); db declares only `ForeignKeyViolation`/`NotNullViolation`. Structural reads up to 5 hops down `cause` (drizzle wrappers map), zero vendor imports; props carry schema names only, driver detail and hosts stay on server-only `cause` (`DbUnavailable` has no props; `/wire` sends it as tag + 503). -->

## Try it

```ts
import { type Result } from "@friday-friday/core"
import { tryAsync } from "@friday-friday/core/async"
import { mapDbError, type MappedDbError } from "@friday-friday/db"

type User = { readonly id: string; readonly email: string }

// The mappers read error shapes structurally: a plain object with the driver's own props is
// enough (a real pg DatabaseError looks like this), and no driver package is imported.
const duplicateEmail = {
  code: "23505", // SQLSTATE unique_violation
  constraint: "users_email_key",
  detail: "Key (email)=(a@example.com) already exists." // row values — never copied to a prop
}

mapDbError(duplicateEmail) // Conflict { constraint: "users_email_key" } — core's tag (ADR-0005)
mapDbError({ code: "23502", column: "title" }) // NotNullViolation { column: "title" } — db's own tag
mapDbError(new TypeError("boom")) // null — not a driver error; the caller's defect lane decides

// Wired into a save path: a recognized throw becomes the typed Err of your Result; an
// unrecognized one stays a defect (tryAsync's catch returning undefined rethrows a Panic).
const insert = (email: string): Promise<User> =>
  email === "a@example.com" ? Promise.reject(duplicateEmail) : Promise.resolve({ id: "u_1", email })

const save = (email: string): Promise<Result<User, MappedDbError>> =>
  tryAsync(() => insert(email), { catch: (cause) => mapDbError(cause) ?? undefined })

await save("a@example.com") // err(Conflict { constraint: "users_email_key" }) — detail stayed on cause
await save("grace@example.com") // ok({ id: "u_1", email: "grace@example.com" })
// save: Promise<Result<User, MappedDbError>>
```

## Install

```sh
pnpm add @friday-friday/db @friday-friday/core
```

_Not on npm yet — 0.x, unpublished; see the repository README for status._

## Compatibility

| peer                  | range         | floor tested by CI   |
| --------------------- | ------------- | -------------------- |
| `@friday-friday/core` | `workspace:^` | workspace (ADR-0006) |

No vendor peer exists — the package imports zero driver or ORM code, at runtime or compile time.
Its knowledge of driver shapes is captured live in `test/_fixtures.ts`: pg 8.23.1 (pg-protocol
1.16.1), postgres-js (postgres) 4.1.1 and 4.3.0, drizzle-orm 0.45.4, Prisma 6.19.3 (Rust engine)
and Prisma 7.10.1 + `@prisma/adapter-pg` 7.10.1, provoked against PostgreSQL 16 on Node 24. Where
the evidence comes from: every fixture whose comment says Captured is a literal dump of its
entry in `capture/captured-2026-12-15.json` (97 entries, keyed `<id>::<driver>`), and
`test/captured-fixtures.test.ts` holds each one to that document with `toStrictEqual` — the pg
integrity shapes of 2026-11-17 keep their trimmed session form (their comments carry no
Captured label; no mapper reads the fields a dump would add), the Prisma shapes were
provisioned by the capture directory's own probes (2026-12-15/16), and the twenty other
fixtures that say Captured — pg, postgres-js, drizzle and node: the connection failures, the
dblink class-08 errors and a domain's NOT NULL — pin to harness entries: fourteen that
`capture.mjs`'s phases recorded on 2026-12-15, and six that `capture/capture-connection.mjs`
added on 2026-12-16 (the DNS lookup, dropped SYNs, the backlog reset and the `write EPIPE`
of a connect the kernel lets through, the Bind mismatch and the refused `fetch`). They carry the harness's loopback
values and macOS socket errnos (-61/-60/-54) where the 2026-11-17/19 Linux sessions had
10.0.0.5:5432 and -111/-110/-104, and the postgres-js connection errors carry no
`query`/`parameters` props, which postgres-js 4.3.0 no longer adds (the 4.1.1 session had
them). Those
versions are evidence, not CI pins: a driver that changes its error shape is a new capture, not
a red matrix, so re-verify before relying on a shape across a driver upgrade. The capture
harness — a throwaway PostgreSQL 16 in a container plus a script that provokes every scenario —
lives in [`capture/`](capture/) (issue #120): run it before trusting a shape across an upgrade.

## Errors

| tag                   | props                    | `/wire` status                                       | owner                                                                          |
| --------------------- | ------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| `Conflict`            | `field?`, `constraint?`  | 409                                                  | core (ADR-0005) — produced from unique violations (pg `23505`, Prisma `P2002`) |
| `ForeignKeyViolation` | `constraint?`, `column?` | 500 `InternalDefect` unless your status map names it | `@friday-friday/db` (pg `23503`, Prisma `P2003`)                               |
| `NotNullViolation`    | `column?`, `constraint?` | 500 `InternalDefect` unless your status map names it | `@friday-friday/db` (pg `23502`; Prisma `P2011`, model query)                  |
| `NotFound`            | `resource?`, `id?`       | 404                                                  | core — produced from Prisma `P2025`                                            |
| `DbUnavailable`       | none                     | 503 (tag + status only, ADR-0005/#87)                | core — produced from connection failures                                       |

`MappedDbError` is the union of the five rows above; the three fixed tags are core's factories,
so core's `is()` guards narrow db's errors soundly (the type tests pin that db exports none of
them). Honesty about the shapes:

- `U` — read from vendor source, not provoked: the class-08 SQLSTATEs other than
  `08P01`/`08001`/`08003` (`08001` and `08003` captured 2026-12-15, #120 — `dblink_connect` to a dead
  port and `dblink_disconnect` of an unknown connection; `08000`/`08004`/`08006`/`08007` still unseen
  from a server); the `57P02` ErrorResponse (PG 16.15 and 16.16 both send it as a WARNING notice while
  the drivers throw codeless — captured twice now); Prisma `P1002` (attempted 2026-12-15 per the docs —
  a listener that accepts and never answers with `connect_timeout=2` — and Prisma 6.19.3 still answered
  P1001 or its codeless lazy shape, so `P1002` keeps its docs-sourced message; both of those
  shapes are harness-captured since the same day's connection probe, which gave all nine
  #88/#99 Prisma connection-failure fixtures their entries —
  `capture/capture-prisma-connection.mjs` and `capture/prisma7/capture-prisma7-connection.mjs`,
  pinned by `test/captured-fixtures.test.ts`); and Prisma 6's
  MySQL `meta.target` string (no MySQL here — the PostgreSQL `null` variant was provoked the
  same day's unique probe, see the unique-violation bullet below). Also, since 2026-12-14: Neon's serverless driver (pg-style SQLSTATE fields on
  both transports; a fetch failure's original sits on `sourceError`, which the walk also reads, so a
  lost connection maps to `DbUnavailable` like every other driver's —
  `docs/decisions/2026-12-14-db-neon-sourceerror.md`, decided 2026-12-15).
- Deliberately unmapped — pg's codeless "Connection terminated unexpectedly" / "timeout expired"
  (a bare `Error`: an app's `new Error` with the same text is indistinguishable); a Prisma 6
  model query cut off by `57P01` (`PrismaClientUnknownRequestError`, no code — captured 2026-12-15,
  `prisma6-model-admin-shutdown` via `capture-prisma-connection.mjs`); `08P01`
  protocol_violation (a client bug — retrying cannot help); postgres-js `CONNECTION_ENDED` /
  `CONNECTION_DESTROYED` (client-side state, not a dead server: a query submitted while
  `sql.end()` is in progress, or one raised only around pool destroy — jobs waiting or arriving
  once the `end({ timeout })` timer has fired, and queries on a connection closed while closing;
  a user abort/cancel is SQLSTATE `57014`, not either code — `U`, read from postgres-js 4.1.1's
  pool.js/connection.js/query.js, not provoked at runtime); socket codes other than
  `ECONNREFUSED` / `ECONNRESET` / `ENOTFOUND` / `ETIMEDOUT` (e.g. `EPIPE` — captured
  2026-12-16 as the backlog overflow's let-through outcome, `socketWriteEpipe`; whether it
  should count as a connection failure is an open call); a Prisma 6
  `PrismaClientInitializationError` whose text is not "Can't reach database server" (e.g. bad
  credentials).
- Prisma's not-null violation — mapped since 2026-12-15
  (`docs/decisions/2026-12-15-db-prisma-not-null.md`): a database NOT NULL violation on a Prisma
  **model** query is `P2011` in both generations (read 2026-12-15 from the vendors' source at
  Prisma 6.19.3 and 7.10.1; both generations' shapes are captured as of the same day's later
  runs against PostgreSQL 16.16 — Prisma 6 via `packages/db/capture/capture-prisma-not-null.mjs`:
  `meta.constraint` `["name"]` through schema/DB drift and `[]` through a NOT NULL domain, Prisma
  7 via `capture/prisma7/`: `meta.driverAdapterError.cause.constraint` an own prop holding
  `undefined` and the "(not available)" message) and maps to `NotNullViolation`. Prisma 6's engine
  turns SQLSTATE `23502` into `P2011` with the column PG names in `meta.constraint` (an array; an
  empty one when PG names none, as when a domain's NOT NULL constraint is violated), so the
  column comes along; Prisma 7's `@prisma/adapter-pg` names the
  kind `NullConstraintViolation` but lifts a column only out of a `Key (…)` detail line, which a
  NOT NULL violation does not carry, so no column reaches `meta` and the tag carries none. The
  generated client refuses a null handed to a REQUIRED field before any query (captured: the
  client's own `PrismaClientValidationError`, no code, no row written; on Prisma 6 no query
  event either; on Prisma 7 a failed query emits none, so there the error's class is the
  proof), so a model-query `P2011` means a
  NOT NULL violation reached the server although the client's types allowed the write —
  schema/DB drift or server-side logic such as a trigger; both are captured
  (`…-not-null-column`, `…-not-null-trigger`).
  Deliberately not mapped: a **raw** query's integrity violations (`P2010` wrapping
  `23502`/`23503`/`23505`) stay `null` — the caller's defect lane (pinned in `test/db.test.ts`);
  so does such a SQLSTATE under `P2039`, a pair no source read produced.
  A raw query is where the app has stepped outside Prisma's types on purpose, and a default
  status map answers 500 for these tags anyway (RFC-0001 §6). Both generations' raw `P2010`
  wrapping 23502 are captured (2026-12-15): Prisma 6's `meta.message` is PG's DETAIL line, not
  the "null value in column …" primary message the source reading had assumed, while Prisma 7's
  carries that primary message, as read. With this mapping and the Neon
  `sourceError` walk in, the package measures
  1027 B min+gz of its 1.1 kB gate.
- Prisma's unique-violation location — captured 2026-12-15 (`packages/db/capture`'s unique
  probes, `capture-prisma-unique.mjs` + `prisma7/capture-prisma7-unique.mjs`, against
  PostgreSQL 16.16). PostgreSQL named a constraint for each ordinary unique violation the
  harness has produced, so the probe used unusual sources: a unique index on `lower(email)`,
  and BEFORE INSERT triggers raising `unique_violation` themselves. What arrived: Prisma 6's
  engine parses PG's `detail` —
  the trigger-raised 23505 with a parseable `Key (email)=(…)` detail gave `meta.target:
  ["email"]` and one with NO detail gave `target: null` (the message rendering "(not
  available)"), so `prismaLocationOf`'s null branch is measured; the expression index's
  `Key (lower(email))=(…)` detail — the text the vendor-source reading suspected would not
  parse — parsed to `["lower(email)"]`. Adapter-pg answered `{ index: "users_email_lower_key" }`
  for the expression index (PG names it), `{ fields: ["email"] }` for the trigger's parseable
  detail (no constraint name to prefer), and left `constraint` an own prop holding `undefined`
  when there was neither. The MySQL plain-string `target` stays `U` (no MySQL here).

## API

- `mapPgError(e: unknown): Conflict | ForeignKeyViolation | NotNullViolation | DbUnavailable | null` —
  reads the SQLSTATE on `code` (pg and postgres-js shapes, Node socket codes, postgres-js
  connection codes), on the error or up to 5 hops down `cause` (drizzle wrappers map; Neon's
  fetch-failure `sourceError` too).
- `mapPrismaError(e: unknown): Conflict | ForeignKeyViolation | NotNullViolation | NotFound | DbUnavailable | null` —
  reads the P-code on `code` or `errorCode`; `P2011` (not null, model query) → `NotNullViolation`;
  `P2010`/`P2039` map only when the wrapped SQLSTATE is a connection failure — a raw query's
  integrity violation deliberately stays unmapped; the one message read is Prisma 6's
  codeless lazy-connect text, and only on `PrismaClientInitializationError`.
- `mapDbError(e: unknown): MappedDbError | null` — Prisma first, then PG (one codebase can carry
  both vocabularies). Every mapper returns `null` for anything it does not recognize, and the original
  throw rides on the mapped error's `cause` for server-side logging. They read codes — one
  message read, named above — and import no driver.
- `ForeignKeyViolation` / `NotNullViolation` — db's only factories (value + type twin); props are
  schema names (`constraint`, `column`), never row values or driver detail.
- `MappedDbError` — the union of all five tags; dispatch on `_tag`.

## When not to use this

- It maps errors. It is not a query builder, driver, pool, or retry layer; it opens no
  connections and never re-runs a query.
- The vocabulary is PostgreSQL's (SQLSTATE + Prisma P-codes + Node socket codes). Other
  databases' codes are not recognized and return `null`. For fuller Drizzle integration (query
  glue, not error mapping) the Design Report points at `@unthrown/drizzle` (§5.9) — this
  package is deliberately not that. Its 0.3.0 peers, read from its `package.json` on 2026-12-15,
  are drizzle-orm at ^1.0.0-rc.5-0, pg at ^8.16.0 and unthrown at ^5.10.0. Whether it installs
  alongside the drizzle-orm 0.45.4 this package's captures used was not tried (`U`).
- It runs server-side by nature: the driver errors it reads exist behind your data layer, and
  the mapped error's `cause` must stay there (every sanitizer drops it — RFC-0001 §5.3).

## Traps absorbed

- ORM wrappers hiding the driver error — the code is read on the error or up to 5 hops down
  `cause` (Neon's fetch-failure `sourceError` read too), so drizzle-orm's `DrizzleQueryError`
  maps (Design Report §5.9; #35/#48).
- Row values leaking to clients — props carry schema names only; `detail` ("Key (email)=…"),
  messages and query parameters stay on the server-only `cause`, which every sanitizer drops
  (IDEA §4.2, RFC-0001 §5.3; pinned by a leak-scanning test over every captured shape).
- Hosts and DSNs leaking through connection failures — `DbUnavailable` carries no props and
  `/wire` sends tag + 503 only (ADR-0005, #87; the test greps the 503 problem body).
- One tag meaning several shapes across packages — db produces core's `Conflict` / `NotFound` /
  `DbUnavailable` factories so every package's guard agrees (ADR-0005, #88; a test greps that db
  exports none of them).
- Message-text matching mapping your own app errors too — codes are read, not messages; the
  single exception (Prisma 6's codeless lazy-connect "Can't reach database server") is scoped to
  one class name, and tests pin that the same text elsewhere stays unmapped (#99).
- A dead database surfacing as a crash or an unmapped `Error` — connection failures map to
  `Err(DbUnavailable)`, a data value your handler can answer with a 503 (#88, #99).

## Further

GLOSSARY: [adapter tag](../../GLOSSARY.md), [infrastructure tag](../../GLOSSARY.md),
[triage](../../GLOSSARY.md) · Spec: [RFC-0001 §2](../../docs/spec/rfc-0001-core.md) (error
taxonomy), [§5–§6](../../docs/spec/rfc-0001-core.md) (wire, problem bodies) ·
[ADR-0005](../../docs/adr/0005-core-owns-the-fixed-vocabulary.md) (the fixed vocabulary, `U`
policy) · Captured shapes: [packages/db/test/_fixtures.ts](../db/test/_fixtures.ts) · Siblings:
[`@friday-friday/core`](../core), [`@friday-friday/http`](../http) (client-side `reconstruct`)
