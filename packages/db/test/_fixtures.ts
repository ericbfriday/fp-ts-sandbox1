/**
 * Real-shaped driver/ORM errors for the `@friday-friday/db` mapper tests.
 *
 * Every field below was captured (2026-11-17) by provoking the violation against a local
 * PostgreSQL 16.15 and dumping the thrown error's own properties. The package stays
 * vendor-free, so the shapes are rebuilt here as plain classes with the same own props:
 *
 * - `pg` 8.23.1 (`DatabaseError` from pg-protocol 1.16.1): `code`, `constraint`, `column`,
 *   `table`, `detail` (row values!) as own props.
 * - `postgres` (postgres-js) 4.1.1 (`PostgresError`): same SQLSTATE `code`, but snake_case
 *   `constraint_name` / `column_name` / `table_name`, plus `query` / `parameters`.
 * - `drizzle-orm` 0.45.4 (`DrizzleQueryError`, node-postgres and postgres-js sessions): no
 *   `code` of its own; the driver error sits on `cause`, and the message embeds the query
 *   and its params. Verified by running, so the old "0.44+ wraps on cause" U is resolved.
 * - Prisma 6.19.3 (Rust query engine, `PrismaClientKnownRequestError`): P2002 carries
 *   `meta.target` (field names), P2003 `meta.constraint`.
 * - Prisma 7.10.1 + `@prisma/adapter-pg` 7.10.1 (driver adapters): P2002/P2003 carry no
 *   `target`; the constraint is at `meta.driverAdapterError.cause.constraint`, which is
 *   `{ index }` when PG names the constraint or `{ fields }` when it does not (both
 *   captured 2026-12-15, see the unique-probe paragraphs below).
 *
 * Read, not provoked (2026-12-14, #120): two of #120's shapes came out of the vendors' shipped
 * code, not a server session. `@neondatabase/serverless` 1.2.2 (registry `latest`, `npm pack`
 * tarball) below: `index.d.ts` 834–854 and `index.js` 1263–1266 (`NeonDbError`'s own props, in
 * order), 1268 (the HTTP 400 body's key list), 1311–1317 (a fetch failure's original lands on
 * `sourceError`, `code` stays undefined); the WebSocket transport parses the server's
 * ErrorResponse into the bundled pg 8.8.0's `DatabaseError` (index.js 953–956) — the shape the pg
 * fixtures above already stand for. Prisma 6's `meta.target` shapes are read from the Rust query
 * engine at commit `c2990dca591cba766e3b7ef5d9e8a84796e47ab7` (`@prisma/engines-version`
 * 7.1.1-3, the engine of Prisma 6.19.3): `user-facing-errors/src/query_engine/mod.rs`
 * (`DatabaseConstraint`, `UniqueKeyViolation`) and `lib.rs` 50–56 (`meta` is `{ target }` and
 * nothing else), with quaint's postgres 23505 → field names or `CannotParse` and mysql
 * 1062 → the index name. The 2026-12-15 unique probe (`capture-prisma-unique.mjs`, below)
 * exercised the postgres 23505 branches: a trigger-raised 23505 with NO detail arrived as
 * `target: null` — the reading's `CannotParse` ({@link prisma6UniqueNullTarget}) — and an
 * expression index's
 * `Key (lower(email))=(…)` detail — the text this reading suspected would fail to parse —
 * parsed to the field name `lower(email)`. The `TypeError("fetch failed")` → socket chain is the Node 24.18.0
 * shape measured against a refused loopback port the same day.
 *
 * Read from source 2026-12-15, then provoked the same day (#120's harness gained a Prisma probe,
 * `packages/db/capture/capture-prisma-not-null.mjs`, against the same PostgreSQL 16.16). Prisma
 * 6.19.3 (prisma/prisma-engines at tag `6.19.3`): quaint turns SQLSTATE 23502 into
 * `NullConstraintViolation { constraint: DatabaseConstraint::fields(column) }`
 * (`quaint/src/connector/postgres/error.rs` 73–76); the query connector wraps that kind as the
 * user-facing error `P2011` (`query-engine/connectors/query-connector/src/error.rs` 22–26),
 * defined as "Null constraint violation on the {constraint}"
 * (`libs/user-facing-errors/src/query_engine/mod.rs` 139–143; 7–14 defines `DatabaseConstraint`,
 * serialized untagged — a field list is an array), and `meta` is that struct serialized
 * (`libs/user-facing-errors/src/lib.rs` 50–56). `@prisma/client` 6.19.3 hands `meta` on
 * unchanged, `modelName` added for a model query (`runtime/library.mjs`, bundled). All of that
 * arrived as read: `prisma6-not-null-column` (users.name text NOT NULL in the database, `String?`
 * in schema.prisma, an explicit null through the drift) threw P2011 with
 * `meta.constraint: ["name"]` and the "fields: (`name`)" message, and `prisma6-not-null-domain`
 * (the same through a column of the `email_domain` text domain with NOT NULL) threw P2011 with
 * `constraint: []` and "fields: ()" — the no-column reading below, live. When PG names no column,
 * Prisma 6's `meta.constraint` is `[]`, not `null`: quaint's `fields` constructor collects
 * whatever the iterator yields (`Option<String>` yields nothing) and always builds `Fields`
 * (`quaint/src/error/mod.rs` 36–45), the conversion into the user-facing enum is variant-wise
 * (`libs/user-facing-errors/src/quaint.rs` 25–33), and a field list is serialized as an array, an
 * empty one included (`query_engine/mod.rs` 7–14; its `Display` renders it `fields: ()`). PG 16
 * names no column when a domain's NOT NULL constraint is violated
 * (`src/backend/executor/execExprInterp.c` 3813–3821 and `utils/adt/domains.c` 150–157 at
 * `REL_16_STABLE`: `errdatatype`, no `errtablecol`); the row-constraint report does name it
 * (`executor/execMain.c` 2073–2079). The generated client refuses a null handed to a REQUIRED
 * field before any query (`prisma6-not-null-required-refused`:
 * `PrismaClientValidationError`, "Argument `name` must not be null.", no code, the probe counted
 * 0 rows after and measured queryEvents 0), so a model-query P2011 means a NOT NULL violation
 * reached the server although the client's types allowed the write — schema/DB drift, or
 * server-side logic such as a trigger; both are captured (`prisma6-not-null-column`,
 * `prisma6-not-null-trigger`). Prisma 7.10.1: `@prisma/adapter-pg`'s `case "23502"` names the kind
 * `NullConstraintViolation` but lifts a column list only out of a `Key (…)` detail, which a NOT
 * NULL violation does not carry (PostgreSQL 16 reports it with `Failing row contains …` or no
 * detail at all: `src/backend/executor/execMain.c` 2073–2079 at `REL_16_STABLE`), so
 * `constraint` is left undefined (`dist/index.js` 436–452,
 * 493–499; its one conversion site, 702, serves raw queries too); the client engine maps the
 * kind to `P2011` and renders a missing constraint as "(not available)"
 * (`packages/client-engine-runtime/src/user-facing-error.ts` 159–160, 267–275; a raw query is
 * wrapped as `P2010` with `{ driverAdapterError }`, 82–88), and `@prisma/client` 7.10.1 passes
 * `meta` through (`runtime/client.mjs`, bundled). The "Invalid `prisma.…()` invocation" prefix
 * is the client's, as in the captured fixtures. All of that arrived as read later the same day:
 * the probe's Prisma 7 half (`capture/prisma7/`: 7.10.1 + `@prisma/adapter-pg` 7.10.1 over
 * pg 8.23.1, a second generated client) provoked the model-query `P2011` —
 * `meta.driverAdapterError.cause.constraint` an own prop holding `undefined`, the "(not
 * available)" message — and its raw `P2010` (kind `NullConstraintViolation`; unlike Prisma 6,
 * the wrapper's Message carries the PRIMARY "null value in column …" message, exactly what this
 * paragraph read); the domain-typed column came out the same shape with PG's "domain email_domain
 * does not allow null values" as `originalMessage`. Adapter-pg's `{ fields }` unique shape,
 * read here too, arrived the same day from the unique probe
 * (`capture-prisma7-unique.mjs`: {@link prisma7UniqueByFields}, and its no-constraint sibling
 * {@link prisma7UniqueNoConstraint}). The raw-query reading was
 * wrong about one field: `prisma6-raw-not-null` ($executeRawUnsafe of an INSERT putting NULL
 * into users.name) arrived as P2010 with `meta.code` "23502" as read, but `meta.message` is
 * PostgreSQL's DETAIL line ("Failing row contains …"), not the "null value in column …" primary
 * message the reading had put in the fixture (PG sends both; no mapper reads the message, so no
 * mapping changed). Decided 2026-12-15
 * (`docs/decisions/2026-12-15-db-prisma-not-null.md`): the three model-query `P2011` shapes below
 * map to `NotNullViolation` — Prisma 6's with the column, the other two without — while the two
 * raw `P2010` shapes deliberately stay unmapped (raw queries' integrity violations stay defects).
 *
 * Connection failures (#88), captured 2026-11-19 on Node 24.22 against the same PostgreSQL
 * 16.15, from the same driver versions plus `@prisma/adapter-pg` 7.10.1 and a generated
 * Prisma 6.19.3 client:
 * - Node `net`: a refused connect is a plain `Error` with own `errno`, `code`, `syscall`,
 *   `address`, `port` (in that order); a failed DNS lookup has `hostname` instead of
 *   `address`/`port`. pg and drizzle-orm throw it as is (drizzle on `cause`); postgres-js
 *   throws the same object with its own `query`/`parameters`/`args`/`types` added.
 * - 57P01 (`pg_terminate_backend`, `pg_ctl -m fast stop`) and 57P03 (connecting during
 *   `pg_ctl -m smart stop`, or during crash recovery) arrive as FATAL ErrorResponses: pg
 *   `DatabaseError` / postgres-js `PostgresError`, same props as the integrity errors.
 * - Prisma 7 (adapter-pg): ECONNREFUSED and ENOTFOUND become `PrismaClientKnownRequestError`
 *   P1001, with the host and port only under `meta.driverAdapterError.cause`.
 * - Prisma 6 (Rust engine): an unreachable server is `PrismaClientInitializationError`;
 *   `errorCode` is "P1001" from `$connect()`, but `undefined` when the first query connects
 *   lazily (captured both).
 *
 * More connection failures (#99), captured 2026-11-19 with the same versions (scripts kept
 * outside the repo, as for #88):
 * - A server that accepts then resets (`socket.resetAndDestroy()`): pg and postgres-js throw
 *   Node's `ECONNRESET` socket error; Prisma 7 (adapter-pg) turns it into P1017.
 * - Dropped SYNs (`iptables -j DROP`, `tcp_syn_retries=1`): pg and postgres-js throw Node's
 *   `ETIMEDOUT`; Prisma 7 turns it into P1008.
 * - postgres-js's own codes: `CONNECT_TIMEOUT` (a server that accepts and never answers) and
 *   `CONNECTION_CLOSED` (the server drops the session mid-query, e.g. a sibling backend crash).
 * - pg's codeless errors: a bare `Error` with no own props but `message` ("Connection
 *   terminated unexpectedly", "timeout expired").
 * - 57P01 under Prisma: raw queries give P2010, Prisma 7 model queries P2039; the SQLSTATE is
 *   `meta.code` (Prisma 6) or `meta.driverAdapterError.cause.code` (Prisma 7).
 * - Prisma 6 model query hit by 57P01: `PrismaClientUnknownRequestError`, no code at all.
 *
 * Captured (#120, 2026-12-15): the harness gave the nine Prisma connection-failure shapes
 * above their run too - `capture/capture-prisma-connection.mjs` (Prisma 6) and
 * `capture/prisma7/capture-prisma7-connection.mjs` (adapter-pg), against the same PostgreSQL
 * 16.16. Each fixture below is a literal dump of its evidence entry now, and
 * `test/captured-fixtures.test.ts` holds it to the document (the fixtures carry the harness's
 * listener-less port 127.0.0.1:55437 where the old session's 10.0.0.5:5432 was). Four of the
 * nine reproduced the transcription field for field (`prisma6RawAdminShutdown`,
 * `prisma6ModelAdminShutdown`, `prisma7ConnectionClosed`, `prisma7TimedOut`); five differ in
 * own props, and the fixtures hold the captured form: the two
 * initialization errors own `retryable` (undefined) beside `errorCode`, the two Prisma 7 57P01
 * causes own `detail`/`column`/`hint` (undefined), and `prisma7Unreachable` drops the
 * `message: "DatabaseNotReachable"` prop the transcription had (the live `DriverAdapterError`
 * does not own it). Those own-prop claims hold in the shipped code, read 2026-12-16: Prisma
 * 6.19.3 `@prisma/client/runtime/library.js` line 21 and Prisma 7.10.1
 * `@prisma/client-runtime-utils/dist/index.mjs` lines 16-18 declare `retryable` a class field
 * on `PrismaClientInitializationError`; `@prisma/adapter-pg` 7.10.1 `dist/index.mjs` lines
 * 530-539 (the `default` branch of its SQLSTATE mapping) return `detail`/`column`/`hint`,
 * which the named branches do not; all six `PrismaClientInitializationError` entries in the
 * document hold `retryable` present and undefined. ETIMEDOUT (P1008) came from 192.0.2.1
 * (TEST-NET-1): the capture machine's loopback never drops SYNs - a port with no listener
 * on it is refused at once, and past a full accept backlog the kernel RESETS within
 * milliseconds (measured
 * 2026-12-16, a backlog-5 listener whose event loop never accepts: 5 of 300 connects completed
 * their handshake, 295 answered ECONNRESET, all within 11 ms; at a requested 511, the
 * default, three runs completed 128, 248 and 300 of 300, the excess reset each time) - and
 * a non-routable private address answers EHOSTUNREACH (10.255.255.1, measured), so the probe
 * targeted TEST-NET-1, whose SYNs
 * this machine's network silently drops; the socket connect retransmitted for ~75 s before
 * Node raised ETIMEDOUT.
 *
 * Captured (#120, 2026-12-15): the harness in `packages/db/capture` (throwaway arm64
 * container on the same machine: PostgreSQL 16.16, pg 8.23.1, postgres-js 4.3.0, drizzle-orm
 * 0.45.4; evidence in that directory's `captured-2026-12-15.json`) re-ran every provoked shape
 * above and added the missing ones. 57P02: PG 16.16 again sends it as a WARNING NoticeResponse
 * (same text and detail), pg again throws codeless "Connection terminated unexpectedly" and
 * postgres-js again CONNECTION_CLOSED - the FATAL ErrorResponse below stays unrealized. The
 * class-08 codes a server actually sends are captured: 08001 via `dblink_connect` failures and
 * 08003 via `dblink_disconnect` of an unregistered connection (dblink wraps a remote FATAL -
 * e.g. a nonexistent database or a failed password - into a LOCAL 08001 whose `detail` carries
 * the remote text); 08000/08004/08006/08007 remain unprovoked. A server-sent 08P01 is captured
 * from a raw socket speaking an invalid message type in the SASL phase (the drivers never send
 * one); an unsupported protocol MAJOR answers 0A000 feature_not_supported - not class 08 - an
 * unknown MINOR is negotiated via NegotiateProtocolVersion, and a bogus startup length closes
 * the socket silently. The NOT NULL violation of a DOMAIN's constraint is captured: PG names
 * no column, the live proof behind the Prisma-6 empty-`meta.constraint` reading below. A
 * postmaster SIGQUIT under an idle session followed by a query gives pg a bare codeless
 * client-state error while the 57P01 arrives as a WARNING notice. 16.15 -> 16.16 moved only
 * `line` numbers in that run (ri_triggers.c 2608->2663, execMain.c 2057->2073, postgres.c
 * 3328->3286, postmaster.c 2375->2373 and 2380->2378; the Bind 08P01 captured the day after
 * adds postgres.c 1731->1733); every other field reproduced byte for byte. One driver-version
 * drift: postgres-js 4.3.0's connection errors carry only `code`/`errno`/`syscall`/`address`/
 * `port`, and its SQL errors no `query`/`parameters` either - the props the 4.1.1 session saw
 * (#88/#99). The connection fixtures below held those 4.1.1 shapes until 2026-12-16, when they
 * became dumps of the 4.3.0 entries (the next paragraphs). The same run's Prisma probe (capture-prisma.mjs, Prisma
 * 6.19.3): a non-routable address (10.255.255.1 - the scenario id `prisma6-syns-dropped` keeps
 * its name as an evidence key, but on this network the address answers EHOSTUNREACH, measured
 * 2026-12-16, so that entry holds Prisma 6's P1001 answer to a refused route, not a SYN drop)
 * with `connect_timeout=2`, and an accept-then-reset listener, BOTH come out as the "Can't
 * reach database server" P1001 shapes below - the harness has produced neither P1008 nor P1017
 * from Prisma 6 - and P1002 stayed unprovoked (see {@link prisma6ReachedButTimedOut}); Prisma
 * 7's P1008/P1017 joined the document later the same day from the connection probe, and
 * Prisma 6's answers to truly dropped SYNs (TEST-NET-1, no connect timeout) the day after:
 * P1001 and its codeless lazy variant again, after ~5 s of the engine's own - a raw socket's
 * ETIMEDOUT takes ~75 s on that path, so the engine does not wait for the OS (see the
 * paragraph above).
 *
 * Shapes marked `U` below are hand-built from the vendor's docs or source and were not
 * provoked: the class-08 SQLSTATEs other than 08P01/08001/08003, the 57P02 ErrorResponse
 * (PG sends a WARNING notice instead - the ErrorResponse's exact fields stay a vendor-source
 * reconstruction), Prisma P1002, Neon's own fields, and Prisma 6's MySQL `meta.target` string
 * ({@link prisma6UniqueStringTarget}; the PostgreSQL `null` variant is captured, see
 * {@link prisma6UniqueNullTarget}, and adapter-pg's `{ fields }` unique shape too, see
 * {@link prisma7UniqueByFields}) — the 2026-12-15
 * paragraph's Prisma 6 and Prisma 7 P2011/P2010 shapes are all captured now (see those fixtures'
 * comments; the `capture/prisma7/` probe generated the second client).
 *
 * Since 2026-12-16 the Captured label is literal: EVERY fixture whose comment says Captured is
 * a dump of its entry in `capture/captured-2026-12-15.json` (97 entries) field for field —
 * `message`, `name`, and every own prop the capture recorded, the present-`undefined` ones and
 * pg's wire `length` included — and `test/captured-fixtures.test.ts` holds each one to the
 * document with `toStrictEqual` (38 pairs, plus the fetch failure compared through its
 * serialized `cause` chain). The one pin that is not an own-props dump:
 * {@link pgSaslProtocolViolation} is held field by field to the raw-tcp entry's parsed
 * ErrorResponse (S/V/C/M/F/L/R) because that entry records the wire response, not a driver
 * error object. The pass that made the nineteen non-Prisma fixtures literal also replaced the
 * 2026-11-17/19 Linux-session values with the harness's (this capture machine is macOS):
 * socket errnos -61/-60/-54 where the sessions had -111/-110/-104, the harness's addresses
 * (the refused 127.0.0.1:55434, the silent 127.0.0.1:55433, the backlog listener on
 * 127.0.0.1:55440 and the dropped-SYN target 192.0.2.1:5432) where five fixtures had
 * 10.0.0.5:5432, `db.invalid` for the DNS name, postgres-js 4.3.0's query-prop-free
 * connection errors where the 4.1.1 transcription carried `query`/`parameters`/`args`/`types`,
 * and the Bind 08P01's `line` 1733 where 16.15's had been 1731. The seven remaining
 * provoked-but-trimmed fixtures above (the 2026-11-17 integrity shapes and their postgres-js
 * twins) keep that trimmed form: their doc comments carry no Captured label, and no mapper
 * reads the fields a dump would add.
 */

/** Rebuilt pg-protocol `DatabaseError`: `name` is the protocol message name ("error"). */
class DatabaseError extends Error {
  constructor(message: string, fields: Record<string, string | number | undefined>) {
    super(message)
    this.name = "error"
    Object.assign(this, { severity: "ERROR", ...fields })
  }
}

/** Rebuilt postgres-js `PostgresError`. */
class PostgresError extends Error {
  constructor(message: string, fields: Record<string, unknown>) {
    super(message)
    this.name = "PostgresError"
    Object.assign(this, { severity_local: "ERROR", severity: "ERROR", ...fields })
  }
}

/** Rebuilt drizzle-orm `DrizzleQueryError`: the driver error is the `cause`. */
class DrizzleQueryError extends Error {
  readonly query: string
  readonly params: ReadonlyArray<unknown>
  constructor(query: string, params: ReadonlyArray<unknown>, cause: unknown) {
    super(`Failed query: ${query}\nparams: ${params.join(",")}`, { cause })
    this.query = query
    this.params = params
  }
}

/**
 * Rebuilt Prisma `PrismaClientInitializationError`: the P-code is `errorCode`, not `code`,
 * and the vendor always also assigns `retryable` (present but `undefined` in every captured
 * initialization error, 2026-12-15 - `capture-prisma-connection.mjs`).
 */
class PrismaClientInitializationError extends Error {
  readonly clientVersion: string
  readonly errorCode: string | undefined
  readonly retryable: boolean | undefined
  constructor(message: string, clientVersion: string, errorCode: string | undefined) {
    super(message)
    this.name = "PrismaClientInitializationError"
    this.clientVersion = clientVersion
    this.errorCode = errorCode
    this.retryable = undefined
  }
}

/** Rebuilt Prisma `PrismaClientKnownRequestError`. */
class PrismaClientKnownRequestError extends Error {
  readonly code: string
  readonly meta: Record<string, unknown>
  readonly clientVersion: string
  constructor(message: string, opts: { code: string; meta: Record<string, unknown>; clientVersion: string }) {
    super(message)
    this.name = "PrismaClientKnownRequestError"
    this.code = opts.code
    this.meta = opts.meta
    this.clientVersion = opts.clientVersion
  }
}

/**
 * Rebuilt `@neondatabase/serverless` `NeonDbError` (read from 1.2.2's shipped code, see the
 * header): a native `class … extends Error` whose every pg-style field is an OWN property — the
 * constructor assigns `name` first ("NeonDbError"), then the pg-style fields in the vendor's
 * declaration order, then `sourceError`, `undefined` when unset.
 */
class NeonDbError extends Error {
  constructor(message: string, fields: Record<string, unknown> = {}) {
    super(message)
    Object.assign(this, {
      name: "NeonDbError",
      severity: undefined,
      code: undefined,
      detail: undefined,
      hint: undefined,
      position: undefined,
      internalPosition: undefined,
      internalQuery: undefined,
      where: undefined,
      schema: undefined,
      table: undefined,
      column: undefined,
      dataType: undefined,
      constraint: undefined,
      file: undefined,
      line: undefined,
      routine: undefined,
      sourceError: undefined,
      ...fields
    })
  }
}

// --- pg (node-postgres) ---------------------------------------------------------------

export const pgUnique = (): Error =>
  new DatabaseError("duplicate key value violates unique constraint \"users_email_key\"", {
    code: "23505",
    detail: "Key (email)=(a@example.com) already exists.",
    schema: "public",
    table: "users",
    constraint: "users_email_key",
    file: "nbtinsert.c",
    line: "666",
    routine: "_bt_check_unique"
  })

export const pgForeignKey = (): Error =>
  new DatabaseError("insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\"", {
    code: "23503",
    detail: "Key (user_id)=(42) is not present in table \"users\".",
    schema: "public",
    table: "posts",
    constraint: "posts_user_id_fkey",
    file: "ri_triggers.c",
    line: "2663", // Captured 2663 on 16.16 (#120, 2026-12-15); the 16.15 capture had 2608
    routine: "ri_ReportViolation"
  })

export const pgNotNull = (): Error =>
  new DatabaseError("null value in column \"title\" of relation \"posts\" violates not-null constraint", {
    code: "23502",
    detail: "Failing row contains (2, 1, null).",
    schema: "public",
    table: "posts",
    column: "title",
    file: "execMain.c",
    line: "2073", // Captured 2073 on 16.16 (#120, 2026-12-15); the 16.15 capture had 2057
    routine: "ExecConstraints"
  })

export const pgUndefinedTable = (): Error =>
  new DatabaseError("relation \"nope\" does not exist", {
    code: "42P01",
    position: "15",
    file: "parse_relation.c",
    line: "1449",
    routine: "parserOpenTable"
  })

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture`): the NOT NULL
 * violation of a DOMAIN's constraint - the 23502 where PG names NO `column`, the live proof
 * behind Prisma 6's empty `meta.constraint` reading below. The message names the domain,
 * `dataType` carries it and `schema` is public. Two field variants came out, mapper-irrelevant:
 * as a bound parameter the server adds `where` "unnamed portal parameter $1" and reports
 * domains.c 153 / domain_check_input; as an inline literal there is no `where` and it reports
 * execExprInterp.c 3816 / ExecEvalConstraintNotNull. Literal dump of the bound-parameter
 * entry (`notnull-23502-domain::pg`) - every own prop the capture recorded, the
 * present-but-`undefined` ones included; the `name` own prop is the class's message-name
 * assignment. Pinned by `captured-fixtures.test.ts`. Maps to `NotNullViolation` with no column.
 */
export const pgNotNullDomain = (): Error =>
  new DatabaseError("domain email_domain does not allow null values", {
    length: 161,
    severity: "ERROR",
    code: "23502",
    detail: undefined,
    hint: undefined,
    position: undefined,
    internalPosition: undefined,
    internalQuery: undefined,
    where: "unnamed portal parameter $1",
    schema: "public",
    table: undefined,
    column: undefined,
    dataType: "email_domain",
    constraint: undefined,
    file: "domains.c",
    line: "153",
    routine: "domain_check_input"
  })

// --- postgres-js ----------------------------------------------------------------------

export const postgresJsUnique = (): Error =>
  new PostgresError("duplicate key value violates unique constraint \"users_email_key\"", {
    code: "23505",
    detail: "Key (email)=(a@example.com) already exists.",
    schema_name: "public",
    table_name: "users",
    constraint_name: "users_email_key",
    file: "nbtinsert.c",
    line: "666",
    routine: "_bt_check_unique",
    query: "insert into users values ($1, $2)",
    parameters: [2, "a@example.com"]
  })

export const postgresJsForeignKey = (): Error =>
  new PostgresError("insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\"", {
    code: "23503",
    detail: "Key (user_id)=(42) is not present in table \"users\".",
    schema_name: "public",
    table_name: "posts",
    constraint_name: "posts_user_id_fkey",
    file: "ri_triggers.c",
    line: "2663", // Captured 2663 on 16.16 (#120, 2026-12-15); the 16.15 capture had 2608
    routine: "ri_ReportViolation",
    query: "insert into posts values ($1, $2, $3)",
    parameters: [1, 42, "t"]
  })

export const postgresJsNotNull = (): Error =>
  new PostgresError("null value in column \"title\" of relation \"posts\" violates not-null constraint", {
    code: "23502",
    detail: "Failing row contains (2, 1, null).",
    schema_name: "public",
    table_name: "posts",
    column_name: "title",
    file: "execMain.c",
    line: "2073", // Captured 2073 on 16.16 (#120, 2026-12-15); the 16.15 capture had 2057
    routine: "ExecConstraints",
    query: "insert into posts (id, user_id) values ($1, $2)",
    parameters: [2, 1]
  })

// --- drizzle-orm (wraps the driver error on `cause`) ----------------------------------

export const drizzleWrapped = (driverError: Error, query: string, params: ReadonlyArray<unknown>): Error =>
  new DrizzleQueryError(query, params, driverError)

// --- Prisma 6 (Rust engine) -----------------------------------------------------------

export const prisma6Unique = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.create()` invocation:\n\n\nUnique constraint failed on the fields: (`email`)",
    { code: "P2002", meta: { modelName: "users", target: ["email"] }, clientVersion: "6.19.3" }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture`, scenario
 * `prisma6-unique-raised-plain`; the fields below are the evidence entry verbatim): on
 * PostgreSQL `meta.target` is `null` when the engine has nothing to parse — here a BEFORE
 * INSERT trigger on `users_required` raising `unique_violation` with a message and NO detail,
 * a 23505 with neither a constraint name nor `Key (…)` text (the source reading's
 * `CannotParse`, now provoked; the reading also predicted an expression index's
 * `Key (lower(email))=(…)` detail would not parse — it parsed, see the unique probe's
 * `prisma6-unique-expression` entry). The message renders the missing constraint as
 * "(not available)" where the reading had guessed the bare "{constraint}" template; the
 * mapper reads no message, so only the fixture text changed. Maps to `Conflict` with neither
 * field nor constraint.
 */
export const prisma6UniqueNullTarget = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users_required.create()` invocation:\n\n\nUnique constraint failed on the (not available)",
    { code: "P2002", meta: { modelName: "users_required", target: null }, clientVersion: "6.19.3" }
  )

/** `U` (same source read): MySQL's 1062 mapping is `DatabaseConstraint::Index` — a plain index-name string. */
export const prisma6UniqueStringTarget = (): Error =>
  new PrismaClientKnownRequestError("Unique constraint failed on the {constraint}", {
    code: "P2002",
    meta: { modelName: "users", target: "users_email_key" },
    clientVersion: "6.19.3"
  })

export const prisma6ForeignKey = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.posts.create()` invocation:\n\n\nForeign key constraint violated on the constraint: `posts_user_id_fkey`",
    { code: "P2003", meta: { modelName: "posts", constraint: "posts_user_id_fkey" }, clientVersion: "6.19.3" }
  )

export const prisma6NotFound = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.update()` invocation:\n\n\nAn operation failed because it depends on one or more records that were required but not found. No record was found for an update.",
    {
      code: "P2025",
      meta: { modelName: "users", cause: "No record was found for an update." },
      clientVersion: "6.19.3"
    }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture`, scenario
 * `prisma6-not-null-column`; the fields below are the evidence entry verbatim): a database
 * NOT NULL violation on a model query is P2011, and it maps to `NotNullViolation` with the
 * column. `meta.constraint` is the column PG names, as an array (`DatabaseConstraint::Fields`,
 * serialized untagged); the message's tail is the engine's
 * "Null constraint violation on the {constraint}" with `{constraint}` rendered as
 * `fields: (`name`)`. The provocation is schema/DB drift — `users.name` is text NOT NULL in the
 * database and `String?` in schema.prisma, the create hands an explicit null; the generated
 * client refuses a null handed to a REQUIRED field before any query, see
 * {@link prisma6NotNullRequiredRefused}.
 */
export const prisma6NotNull = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.create()` invocation:\n\n\nNull constraint violation on the fields: (`name`)",
    {
      code: "P2011",
      meta: { modelName: "users", constraint: ["name"] },
      clientVersion: "6.19.3"
    }
  )

/**
 * Captured (#120, 2026-12-15, same run, scenario `prisma6-not-null-domain`; the fields below
 * are the evidence entry verbatim): the same violation when PG names no column, as for a
 * domain's NOT NULL constraint — the probe's `dom` column is of the `email_domain` text domain
 * with NOT NULL, the null goes through it, and `meta.constraint` is an empty array with the
 * engine rendering `fields: ()`. Maps to `NotNullViolation` with no column.
 */
export const prisma6NotNullNoColumn = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.create()` invocation:\n\n\nNull constraint violation on the fields: ()",
    {
      code: "P2011",
      meta: { modelName: "users", constraint: [] },
      clientVersion: "6.19.3"
    }
  )

/**
 * Captured (#120, 2026-12-15, same run, scenario `prisma6-not-null-required-refused`): the same
 * column declared REQUIRED in schema.prisma and handed `null` from plain JavaScript is refused
 * by the generated client BEFORE any query — `PrismaClientValidationError`, no code, the args
 * echoed into the message with the `+` diff marker, and the probe counted 0 rows in the table
 * afterwards (queryEvents 0 — measured, not inferred). Maps to `null` (no P-code anywhere — a
 * validation error is not a database error). This was the decision note's unverified guess ("no
 * Prisma client was generated to check what its input types refuse"), now measured; a
 * model-query P2011 means a NOT NULL violation reached the server although the client's types
 * allowed the write — schema/DB drift (`prisma6-not-null-column`) or server-side logic such as
 * a trigger (`prisma6-not-null-trigger`), both captured. The probe's
 * required model maps to its own twin table (`users_required`): Prisma 6.19.3 rejects two models
 * `@@map`'d to ONE table, measured (`packages/db/capture/schema.prisma`).
 */
export const prisma6NotNullRequiredRefused = (): Error =>
  Object.assign(
    new Error(
      "\nInvalid `prisma.users_required.create()` invocation:\n\n{\n  data: {\n    email: \"not-null-required-probe@capture.invalid\",\n+   name: String\n  }\n}\n\nArgument `name` must not be null."
    ),
    { name: "PrismaClientValidationError", clientVersion: "6.19.3" }
  )

// --- Prisma 7 (driver adapters, @prisma/adapter-pg) -----------------------------------

// Deliberately a bare `{ name, cause }`: the live `DriverAdapterError` also carries the
// message "NullConstraintViolation", which nothing in `mapPrismaError` reads (codes are read,
// not messages) and the pin test's normalization drops as describeError's own field.
const driverAdapterError = (cause: Record<string, unknown>): Record<string, unknown> => ({
  name: "DriverAdapterError",
  cause
})

export const prisma7Unique = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.create()` invocation:\n\n\nUnique constraint failed on the constraint: `users_email_key`",
    {
      code: "P2002",
      meta: {
        driverAdapterError: driverAdapterError({
          originalCode: "23505",
          originalMessage: "duplicate key value violates unique constraint \"users_email_key\"",
          kind: "UniqueConstraintViolation",
          constraint: { index: "users_email_key" },
          table: "users"
        }),
        modelName: "users"
      },
      clientVersion: "7.10.1"
    }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture/prisma7`, scenario
 * `prisma7-unique-raised-detail`; the fields below are the evidence entry verbatim): the
 * `{ fields }` shape — a 23505 whose ErrorResponse names NO constraint but carries a parseable
 * `Key (email)=(…)` detail (here fabricated server-side by a BEFORE INSERT trigger on
 * `users_required` raising `unique_violation` with a detail and no constraint name);
 * adapter-pg parses the detail into the field list. The cause also carries `originalMessage`
 * (the RAISE default, "unique_violation") and `table` present holding `undefined` — both
 * absent from the source reading this fixture had stood for. Maps to `Conflict` with the
 * field.
 */
export const prisma7UniqueByFields = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users_required.create()` invocation:\n\n\nUnique constraint failed on the fields: (`email`)",
    {
      code: "P2002",
      meta: {
        modelName: "users_required",
        driverAdapterError: driverAdapterError({
          originalCode: "23505",
          originalMessage: "unique_violation",
          kind: "UniqueConstraintViolation",
          constraint: { fields: ["email"] },
          table: undefined
        })
      },
      clientVersion: "7.10.1"
    }
  )

/**
 * Captured (#120, 2026-12-15, same run, scenario `prisma7-unique-raised-plain`; the fields
 * below are the evidence entry verbatim): the same trigger provocation with a message and NO
 * detail — a 23505 with neither constraint name nor `Key (…)` text — leaves the adapter's
 * `constraint` an own prop holding `undefined` (`table` undefined too, `originalMessage` the
 * raise's message) and the engine rendering "(not available)". Maps to `Conflict` with
 * neither field nor constraint: the Prisma 7 branch the fixtures had not pinned.
 */
export const prisma7UniqueNoConstraint = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users_required.create()` invocation:\n\n\nUnique constraint failed on the (not available)",
    {
      code: "P2002",
      meta: {
        modelName: "users_required",
        driverAdapterError: driverAdapterError({
          originalCode: "23505",
          originalMessage: "email already registered (capture-unique-plain)",
          kind: "UniqueConstraintViolation",
          constraint: undefined,
          table: undefined
        })
      },
      clientVersion: "7.10.1"
    }
  )

export const prisma7ForeignKey = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.posts.create()` invocation:\n\n\nForeign key constraint violated on the constraint: `posts_user_id_fkey`",
    {
      code: "P2003",
      meta: {
        modelName: "posts",
        driverAdapterError: driverAdapterError({
          originalCode: "23503",
          originalMessage: "insert or update on table \"posts\" violates foreign key constraint \"posts_user_id_fkey\"",
          kind: "ForeignKeyConstraintViolation",
          constraint: { index: "posts_user_id_fkey" }
        })
      },
      clientVersion: "7.10.1"
    }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture/prisma7`, scenario
 * `prisma7-not-null-column`; the fields below are the evidence entry verbatim): the adapter
 * names the kind `NullConstraintViolation` but finds no column — it reads one only out of a
 * `Key (…)` detail — so `constraint` is an own prop holding `undefined` and no column reaches
 * `meta`; the engine renders the missing constraint as "(not available)". Maps to
 * `NotNullViolation` with no column (decided 2026-12-15). The domain-typed column
 * (`prisma7-not-null-domain`) came out the same shape, its cause carrying PG's "domain
 * email_domain does not allow null values" as `originalMessage` and still no constraint.
 */
export const prisma7NotNull = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.create()` invocation:\n\n\nNull constraint violation on the (not available)",
    {
      code: "P2011",
      meta: {
        modelName: "users",
        driverAdapterError: driverAdapterError({
          originalCode: "23502",
          originalMessage: "null value in column \"name\" of relation \"users\" violates not-null constraint",
          kind: "NullConstraintViolation",
          constraint: undefined
        })
      },
      clientVersion: "7.10.1"
    }
  )

export const prisma7NotFound = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.update()` invocation:\n\n\nAn operation failed because it depends on one or more records that were required but not found. No record was found for an update.",
    { code: "P2025", meta: { modelName: "users", operation: "an update" }, clientVersion: "7.10.1" }
  )

// --- connection failures (#88) --------------------------------------------------------

/** Built the way Node's `net` builds a socket error: an `Error` plus own `errno`/`code`/`syscall`/... */
const socketError = (message: string, fields: Record<string, unknown>): Error =>
  Object.assign(new Error(message), fields)

/**
 * Captured: `connect()` to a closed port (pg and drizzle throw this object unchanged).
 * Literal dump of `connect-refused::pg` (and of the same socket node that
 * `connect-refused::drizzle-pg`'s DrizzleQueryError carries on `cause`) - pinned by
 * `captured-fixtures.test.ts`. The capture machine is macOS: errno -61 where the 2026-11-19
 * Linux transcription had -111, the harness's listener-less port where it had 10.0.0.5:5432.
 */
export const socketRefused = (): Error =>
  socketError("connect ECONNREFUSED 127.0.0.1:55434", {
    errno: -61,
    code: "ECONNREFUSED",
    syscall: "connect",
    address: "127.0.0.1",
    port: 55434
  })

/**
 * Captured (#120, 2026-12-16): DNS lookup of an unknown host - a pg connect to the RFC 2606
 * reserved TLD name `db.invalid`, whose non-resolution the probe (`capture-connection.mjs`,
 * scenario `connect-dns-not-found`) asserts with a raw `dns.lookup` first. Literal dump of the
 * entry; pinned by `captured-fixtures.test.ts`. Same shape as the 2026-11-19 transcription
 * (errno -3008 included); only the name changed.
 */
export const dnsNotFound = (): Error =>
  socketError("getaddrinfo ENOTFOUND db.invalid", {
    errno: -3008,
    code: "ENOTFOUND",
    syscall: "getaddrinfo",
    hostname: "db.invalid"
  })

/**
 * Captured (#120, 2026-12-16, #99): `connect()` whose SYNs are dropped - a pg connect to
 * 192.0.2.1 (TEST-NET-1) with no connect timeout; the probe (`capture-connection.mjs`,
 * scenario `connect-syns-dropped`) asserts the address stays dark for ~1.5 s first and the
 * socket connect retransmitted ~75 s before Node raised ETIMEDOUT (measured). Literal dump of
 * the entry; pinned by `captured-fixtures.test.ts`. The capture machine is macOS: errno -60
 * where the 2026-11-19 Linux transcription had -110.
 */
export const socketTimedOut = (): Error =>
  socketError("connect ETIMEDOUT 192.0.2.1:5432", {
    errno: -60,
    code: "ETIMEDOUT",
    syscall: "connect",
    address: "192.0.2.1",
    port: 5432
  })

/**
 * Captured: a refused connect through postgres-js. Literal dump of
 * `connect-refused::postgres-js`; pinned by `captured-fixtures.test.ts`. NOT the
 * transcription the fixture carried until 2026-12-16 (4.1.1 rethrew the socket error with the
 * pending `query`/`parameters`/`args`/`types` attached): postgres-js 4.3.0 throws the bare
 * socket error, byte for byte the pg shape above.
 */
export const postgresJsRefused = (): Error =>
  socketError("connect ECONNREFUSED 127.0.0.1:55434", {
    errno: -61,
    code: "ECONNREFUSED",
    syscall: "connect",
    address: "127.0.0.1",
    port: 55434
  })

/**
 * Captured: `pg_terminate_backend` / `pg_ctl -m fast stop` while a query runs (pg). Literal
 * dump of `admin-shutdown-57P01::pg` - every own prop the capture recorded, the
 * present-but-`undefined` ones included (`name` is the class's message-name assignment);
 * pinned by `captured-fixtures.test.ts`.
 */
export const pgAdminShutdown = (): Error =>
  new DatabaseError("terminating connection due to administrator command", {
    length: 116,
    severity: "FATAL",
    code: "57P01",
    detail: undefined,
    hint: undefined,
    position: undefined,
    internalPosition: undefined,
    internalQuery: undefined,
    where: undefined,
    schema: undefined,
    table: undefined,
    column: undefined,
    dataType: undefined,
    constraint: undefined,
    file: "postgres.c",
    line: "3286", // Captured 3286 on 16.16 (#120, 2026-12-15); the 16.15 capture had 3328
    routine: "ProcessInterrupts"
  })

/**
 * Captured: the same 57P01 through postgres-js. Literal dump of
 * `admin-shutdown-57P01::postgres-js`, pinned by `captured-fixtures.test.ts` - and NOT the
 * transcription the fixture carried until 2026-12-16: the 4.1.1 session's error owned the
 * pending `query`/`parameters`, the harness's 4.3.0 (through a reserved connection's
 * `unsafe()`) throws the bare PostgresError with the server fields only, which is what the
 * entry records.
 */
export const postgresJsAdminShutdown = (): Error =>
  new PostgresError("terminating connection due to administrator command", {
    severity_local: "FATAL",
    severity: "FATAL",
    code: "57P01",
    file: "postgres.c",
    line: "3286", // Captured 3286 on 16.16 (#120, 2026-12-15); the 16.15 capture had 3328
    routine: "ProcessInterrupts"
  })

/**
 * `U` (the ErrorResponse's fields stay a vendor-source reconstruction): re-captured (#120,
 * 2026-12-15, PostgreSQL 16.16, `packages/db/capture`) by crashing a sibling backend with
 * `kill -SEGV` - PG 16.16 again sent 57P02 as a WARNING NoticeResponse (severity WARNING,
 * code 57P02, this message, and the detail text below prefixed "The postmaster has commanded
 * this server process to roll back the current transaction and exit,"), pg again threw a
 * codeless "Connection terminated unexpectedly" (unmapped, see pgTerminatedUnexpectedly) and
 * postgres-js again CONNECTION_CLOSED. No FATAL ErrorResponse is sent to the clients; this
 * shape is what a driver would throw if one ever arrived, and maps to DbUnavailable like its
 * captured class-08 siblings.
 */
export const pgCrashShutdown = (): Error =>
  new DatabaseError("terminating connection because of crash of another server process", {
    severity: "FATAL",
    code: "57P02",
    detail: "The postmaster has commanded this server process to roll back the current transaction and exit.",
    file: "postgres.c",
    line: "2962",
    routine: "quickdie"
  })

/**
 * Captured: connecting while the server is in smart shutdown (pg). Literal dump of
 * `cannot-connect-shutdown-57P03::pg` - every own prop the capture recorded, the
 * present-but-`undefined` ones included (`name` is the class's message-name assignment);
 * pinned by `captured-fixtures.test.ts`.
 */
export const pgCannotConnectNow = (): Error =>
  new DatabaseError("the database system is shutting down", {
    length: 106,
    severity: "FATAL",
    code: "57P03",
    detail: undefined,
    hint: undefined,
    position: undefined,
    internalPosition: undefined,
    internalQuery: undefined,
    where: undefined,
    schema: undefined,
    table: undefined,
    column: undefined,
    dataType: undefined,
    constraint: undefined,
    file: "postmaster.c",
    line: "2373", // Captured 2373 on 16.16 (#120, 2026-12-15); the 16.15 capture had 2375
    routine: "ProcessStartupPacket"
  })

/**
 * Captured: connecting during crash recovery (postgres-js shape of the same 57P03). Literal
 * dump of `cannot-connect-recovery-57P03::postgres-js`; pinned by `captured-fixtures.test.ts`.
 */
export const postgresJsCannotConnectNow = (): Error =>
  new PostgresError("the database system is in recovery mode", {
    severity_local: "FATAL",
    severity: "FATAL",
    code: "57P03",
    file: "postmaster.c",
    line: "2378", // Captured 2378 on 16.16 (#120, 2026-12-15); the 16.15 capture had 2380
    routine: "ProcessStartupPacket"
  })

/**
 * `U`: the class-08 SQLSTATEs still not provoked (08000, 08004, 08006, 08007); message text
 * from PG's errcodes.txt. 08001 and 08003 WERE captured on 2026-12-15 (#120, via dblink) -
 * see {@link pgDblinkConnectFailure} and {@link pgDblinkConnectionNotAvailable}.
 */
export const pgConnectionException = (code: string): Error =>
  new DatabaseError(`connection exception ${code}`, { severity: "FATAL", code })

/**
 * Captured (#120, 2026-12-16, PostgreSQL 16.16, scenario `bind-parameter-count-08P01`,
 * `capture/capture-connection.mjs`): 08P01 from a Bind with the wrong parameter count, a
 * client bug (stays unmapped). Literal dump of the entry - every own prop the capture
 * recorded, the present-but-`undefined` ones included (`name` is the class's message-name
 * assignment); pinned by `captured-fixtures.test.ts`. The provocation: `client.query({
 * text: "select $1::int as x", values: [1, 2] })` - pg parses the unnamed statement and binds
 * both values, and the server counts one. 16.15's 1731 moved to 1733 on 16.16.
 */
export const pgProtocolViolation = (): Error =>
  new DatabaseError("bind message supplies 2 parameters, but prepared statement \"\" requires 1", {
    length: 137,
    severity: "ERROR",
    code: "08P01",
    detail: undefined,
    hint: undefined,
    position: undefined,
    internalPosition: undefined,
    internalQuery: undefined,
    where: undefined,
    schema: undefined,
    table: undefined,
    column: undefined,
    dataType: undefined,
    constraint: undefined,
    file: "postgres.c",
    line: "1733",
    routine: "exec_bind_message"
  })

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture`): a server-sent 08001 -
 * `dblink_connect` to a server that is not there (dead port inside the container). The ERROR
 * is raised by the LOCAL server; a remote FATAL (a nonexistent database, a failed password) is
 * wrapped the same way, with the remote text on `detail`. Literal dump of
 * `dblink-connect-dead-port::pg` - every own prop the capture recorded, the
 * present-but-`undefined` ones included (`name` is the class's message-name assignment);
 * pinned by `captured-fixtures.test.ts`. Maps to DbUnavailable.
 */
export const pgDblinkConnectFailure = (): Error =>
  new DatabaseError("could not establish connection", {
    length: 235,
    severity: "ERROR",
    code: "08001",
    detail:
      "connection to server at \"127.0.0.1\", port 55434 failed: Connection refused\n\tIs the server running on that host and accepting TCP/IP connections?",
    hint: undefined,
    position: undefined,
    internalPosition: undefined,
    internalQuery: undefined,
    where: undefined,
    schema: undefined,
    table: undefined,
    column: undefined,
    dataType: undefined,
    constraint: undefined,
    file: "dblink.c",
    line: "384",
    routine: "dblink_connect"
  })

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture`): a server-sent 08003 -
 * `dblink_disconnect` of a never-registered connection (every other dblink function falls back
 * to parsing the name as a connstr and answers 08001 instead, also captured). Literal dump of
 * `dblink-disconnect-never-registered::pg` - every own prop the capture recorded, the
 * present-but-`undefined` ones included (`name` is the class's message-name assignment);
 * pinned by `captured-fixtures.test.ts`. Maps to DbUnavailable.
 */
export const pgDblinkConnectionNotAvailable = (): Error =>
  new DatabaseError("connection \"never_registered_conn\" not available", {
    length: 114,
    severity: "ERROR",
    code: "08003",
    detail: undefined,
    hint: undefined,
    position: undefined,
    internalPosition: undefined,
    internalQuery: undefined,
    where: undefined,
    schema: undefined,
    table: undefined,
    column: undefined,
    dataType: undefined,
    constraint: undefined,
    file: "dblink.c",
    line: "198",
    routine: "dblink_conn_not_avail"
  })

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture`): a server-sent 08P01 -
 * a raw socket (no driver involved) sent an invalid frontend message type in the SASL phase.
 * The drivers never send one, so a driver never DELIVERS this: what reaches a caller for the
 * client's own protocol bug is the closed socket (the Bind-mismatch shape above is the pg
 * driver's own delivery of a server ErrorResponse). Also captured, for the record: an
 * unsupported protocol MAJOR answers 0A000 feature_not_supported (NOT class 08), an
 * unknown MINOR is negotiated via NegotiateProtocolVersion and a bogus startup packet length closes
 * the socket with no response at all. Stays unmapped like every 08P01 (a client bug). The pin
 * (`captured-fixtures.test.ts`) holds each field of this dump to the raw-tcp entry's parsed
 * ErrorResponse (`protocol-invalid-message-type-after-startup`: S/V/C/M/F/L/R) - that entry
 * holds the wire response, not a driver error object, so the comparison is field by field.
 */
export const pgSaslProtocolViolation = (): Error =>
  new DatabaseError("expected SASL response, got message type 126", {
    severity: "FATAL",
    code: "08P01",
    file: "auth-sasl.c",
    line: "95",
    routine: "CheckSASLAuth"
  })

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma7-unreachable-query`,
 * `capture/prisma7/capture-prisma7-connection.mjs`): the first query against a port with NO
 * listener - ECONNREFUSED -> DatabaseNotReachable -> P1001, the host and port only under
 * `meta.driverAdapterError.cause`. The fields below are the evidence entry verbatim;
 * `test/captured-fixtures.test.ts` holds them to the document.
 */
export const prisma7Unreachable = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.findMany()` invocation:\n\n\nCan't reach database server at 127.0.0.1:55437",
    {
      code: "P1001",
      meta: {
        modelName: "users",
        driverAdapterError: {
          name: "DriverAdapterError",
          cause: { kind: "DatabaseNotReachable", host: "127.0.0.1", port: 55437 }
        }
      },
      clientVersion: "7.10.1"
    }
  )

/**
 * Captured (#120, 2026-12-16, #99): ECONNRESET at connect - a pg connect to a listener that
 * never accepts once its accept queue is saturated; the probe (`capture-connection.mjs`,
 * scenario `connect-backlog-reset`) holds a forked, event-loop-blocked listener (backlog 5)
 * and keeps its handshaked connects open until the kernel resets the overflow, then connects.
 * The kernel is not uniform: it also lets that connect through at times (4 of 12 measured
 * attempts; which way a round goes varies between runs), and pg then fails on its first write
 * instead (`write EPIPE` - captured as {@link socketWriteEpipe}, not a mapped code), so the
 * probe repeats the provocation until pg's connect is the one reset (within 0-1 ms of the
 * saturation). Literal dump of the entry; pinned by
 * `captured-fixtures.test.ts`. The capture machine is macOS: errno -54 where the 2026-11-19
 * Linux transcription had -104, the harness's listener port where it had 10.0.0.5:5432.
 */
export const socketReset = (): Error =>
  socketError("connect ECONNRESET 127.0.0.1:55440", {
    errno: -54,
    code: "ECONNRESET",
    syscall: "connect",
    address: "127.0.0.1",
    port: 55440
  })

/**
 * Captured (#120, 2026-12-16): `write EPIPE` out of pg's `connect()` - the let-through
 * outcome of the same saturated never-accepting listener as {@link socketReset}
 * (`capture-connection.mjs`, scenario `connect-backlog-epipe`): after the resets had begun
 * the kernel completed this connect's handshake, and pg's first write answered EPIPE. No
 * `address`/`port` own props on this one. A socket code no mapper reads - unmapped, and
 * whether it should count as a connection failure is the maintainer's call. Literal dump of
 * the entry; pinned by `captured-fixtures.test.ts`.
 */
export const socketWriteEpipe = (): Error =>
  socketError("write EPIPE", {
    errno: -32,
    code: "EPIPE",
    syscall: "write"
  })

/**
 * postgres-js's own connection errors carry a string `errno` equal to `code` - and nothing
 * else: the 4.3.0 the harness runs (`connect-timeout::postgres-js`,
 * `crash-57P02::postgres-js`) owns no `syscall` and none of the 4.1.1
 * `query`/`parameters`/`args`/`types` the transcription had added.
 */
const postgresJsConnectionError = (code: string, message: string, address: string, port: number): Error =>
  socketError(message, { code, errno: code, address, port })

/**
 * Captured (#99): `connect_timeout` against a server that accepts and never answers. Literal
 * dump of `connect-timeout::postgres-js` (the silent listener is capture.mjs's 55433); pinned
 * by `captured-fixtures.test.ts`.
 */
export const postgresJsConnectTimeout = (): Error =>
  postgresJsConnectionError("CONNECT_TIMEOUT", "write CONNECT_TIMEOUT 127.0.0.1:55433", "127.0.0.1", 55433)

/**
 * Captured (#99): the session dropped mid-query (here: another backend crashed). Literal dump
 * of `crash-57P02::postgres-js` (the harness's own 55432); pinned by
 * `captured-fixtures.test.ts`.
 */
export const postgresJsConnectionClosed = (): Error =>
  postgresJsConnectionError("CONNECTION_CLOSED", "write CONNECTION_CLOSED 127.0.0.1:55432", "127.0.0.1", 55432)

/**
 * Captured (#99): pg's codeless errors are bare `Error`s, nothing but the message to read.
 * `pgTerminatedUnexpectedly` is a literal dump of `crash-57P02::pg` (a sibling backend SEGV'd
 * while the session slept - PG sent the 57P01 as a WARNING notice and dropped the socket) and
 * `pgTimeoutExpired` of `connect-timeout::pg` (a listener that accepts and stays silent); the
 * pin covers both (`captured-fixtures.test.ts`).
 */
export const pgTerminatedUnexpectedly = (): Error => new Error("Connection terminated unexpectedly")
export const pgTimeoutExpired = (): Error => new Error("timeout expired")

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, `packages/db/capture`): the postmaster SIGQUIT
 * under an IDLE session, then a query. pg answers with this bare codeless client-state error -
 * the 57P01 arrives only as a WARNING NoticeResponse ("terminating connection due to immediate
 * shutdown command", postgres.c 2976 quickdie). Literal dump of
 * `server-killed-idle-then-query::pg`, pinned by `captured-fixtures.test.ts`. Stays unmapped
 * like every codeless pg error; postgres-js gave CONNECTION_CLOSED for the same provocation
 * (captured above).
 */
export const pgClientNotQueryable = (): Error =>
  new Error("Client has encountered a connection error and is not queryable")

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma7-connection-reset`,
 * `capture/prisma7/capture-prisma7-connection.mjs`): a listener that accepts the TCP
 * connection and then resets it - ECONNRESET -> ConnectionClosed -> P1017. The fields below
 * are the evidence entry verbatim; `test/captured-fixtures.test.ts` holds them to the
 * document.
 */
export const prisma7ConnectionClosed = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.users.findMany()` invocation:\n\n\nServer has closed the connection.",
    {
      code: "P1017",
      meta: { modelName: "users", driverAdapterError: driverAdapterError({ kind: "ConnectionClosed" }) },
      clientVersion: "7.10.1"
    }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma7-timed-out`,
 * `capture/prisma7/capture-prisma7-connection.mjs`): the first query against 192.0.2.1
 * (TEST-NET-1); this machine's network silently drops the SYNs, so the socket connect
 * retransmits
 * until Node's ETIMEDOUT (~75 s, measured on the capture machine) - SocketTimeout -> P1008.
 * The fields below are the evidence entry verbatim; `test/captured-fixtures.test.ts` holds
 * them to the document.
 */
export const prisma7TimedOut = (): Error =>
  new PrismaClientKnownRequestError("\nInvalid `prisma.users.findMany()` invocation:\n\n\nOperation has timed out", {
    code: "P1008",
    meta: { modelName: "users", driverAdapterError: driverAdapterError({ kind: "SocketTimeout" }) },
    clientVersion: "7.10.1"
  })

/**
 * Prisma 7's adapter error for a PG ErrorResponse: the SQLSTATE is both `originalCode` and
 * `code`, and adapter-pg's default mapping always sets `detail`/`column`/`hint` too (present
 * but `undefined` when the server sent none, as captured for 57P01 - see the two fixtures
 * below that use this helper).
 */
const prisma7Postgres = (code: string, message: string): Record<string, unknown> =>
  driverAdapterError({
    originalCode: code,
    originalMessage: message,
    kind: "postgres",
    code,
    severity: "FATAL",
    message,
    detail: undefined,
    column: undefined,
    hint: undefined
  })

const terminating = "terminating connection due to administrator command"

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma6-raw-admin-shutdown`,
 * `capture/capture-prisma-connection.mjs`): `$queryRawUnsafe('select pg_sleep(8)')` on a
 * `connection_limit=1` pool whose single connection's backend pid is read first, then
 * `pg_terminate_backend`'d - the raw P2010 carrying `meta.code`. The fields below are the
 * evidence entry verbatim; `test/captured-fixtures.test.ts` holds them to the document.
 */
export const prisma6RawAdminShutdown = (): Error =>
  new PrismaClientKnownRequestError(
    `\nInvalid \`prisma.$queryRawUnsafe()\` invocation:\n\n\nRaw query failed. Code: \`57P01\`. Message: \`FATAL: ${terminating}\``,
    { code: "P2010", meta: { code: "57P01", message: `FATAL: ${terminating}` }, clientVersion: "6.19.3" }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma7-raw-admin-shutdown`,
 * `capture/prisma7/capture-prisma7-connection.mjs`): the same raw query through the driver
 * adapters - P2010, kind `postgres`, and unlike Prisma 6 the wrapper's Message slot has no
 * "FATAL:" prefix. The fields below are the evidence entry verbatim;
 * `test/captured-fixtures.test.ts` holds them to the document.
 */
export const prisma7RawAdminShutdown = (): Error =>
  new PrismaClientKnownRequestError(
    `\nInvalid \`prisma.$queryRawUnsafe()\` invocation:\n\n\nRaw query failed. Code: \`57P01\`. Message: \`${terminating}\``,
    { code: "P2010", meta: { driverAdapterError: prisma7Postgres("57P01", terminating) }, clientVersion: "7.10.1" }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma7-model-admin-shutdown`,
 * `capture/prisma7/capture-prisma7-connection.mjs`): `users.findMany()` blocked by a
 * control-connection `lock table users in access exclusive mode` (a findMany is too fast to
 * catch mid-flight otherwise), then the same pooled connection's backend
 * `pg_terminate_backend`'d - P2039, kind `postgres`. The fields below are the evidence entry
 * verbatim; `test/captured-fixtures.test.ts` holds them to the document.
 */
export const prisma7ModelAdminShutdown = (): Error =>
  new PrismaClientKnownRequestError(
    `\nInvalid \`prisma.users.findMany()\` invocation:\n\n\nDatabase error. Code: \`57P01\`. Message: \`${terminating}\``,
    {
      code: "P2039",
      meta: { modelName: "users", driverAdapterError: prisma7Postgres("57P01", terminating) },
      clientVersion: "7.10.1"
    }
  )

/** P2010 wrapping a SQLSTATE that is not a connection failure (shape as above; 42P01 from PG). */
export const prisma7RawUndefinedTable = (): Error =>
  new PrismaClientKnownRequestError("Raw query failed. Code: `42P01`. Message: `relation \"nope\" does not exist`", {
    code: "P2010",
    meta: { driverAdapterError: prisma7Postgres("42P01", "relation \"nope\" does not exist") },
    clientVersion: "7.10.1"
  })

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma6-raw-not-null`): a raw query's
 * NOT NULL violation arrives as P2010 wrapping `meta.code` "23502", as the source reading had
 * it — but the reading got one field wrong: `meta.message` is PostgreSQL's DETAIL line ("Failing
 * row contains …"), NOT the "null value in column … violates not-null constraint" primary
 * message the reading had put here (PG sends both; pg's own fixtures carry each in its field).
 * The mappers never read messages, so no mapping changed; deliberately unmapped all the same:
 * raw queries' integrity violations stay defects (decided 2026-12-15,
 * `docs/decisions/2026-12-15-db-prisma-not-null.md`). The invocation echo names the method the
 * caller used; the probe called `$executeRawUnsafe`.
 */
export const prisma6RawNotNull = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.$executeRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `23502`. Message: `Failing row contains (999999, raw-not-null-probe@capture.invalid, null, capture-domain-default).`",
    {
      code: "P2010",
      meta: {
        code: "23502",
        message: "Failing row contains (999999, raw-not-null-probe@capture.invalid, null, capture-domain-default)."
      },
      clientVersion: "6.19.3"
    }
  )

/**
 * Captured (#120, 2026-12-15, same run, scenario `prisma7-raw-not-null`; the fields below are
 * the evidence entry verbatim): a raw query is wrapped as P2010 whatever the adapter mapped, so
 * the cause carries the kind `NullConstraintViolation` (`originalCode` 23502) rather than the
 * `kind: "postgres"` + `code` pair of an unrecognized SQLSTATE (the captured pair above). The
 * shape arrived as read — including the wrapper's `Message:` slot carrying the PRIMARY
 * "null value in column …" message, unlike Prisma 6's raw P2010, whose slot holds PG's DETAIL
 * line — while the invocation echo names the method the probe called (`$executeRawUnsafe`).
 * Deliberately unmapped, as on Prisma 6: raw queries' integrity violations stay defects
 * (decided 2026-12-15).
 */
export const prisma7RawNotNull = (): Error =>
  new PrismaClientKnownRequestError(
    "\nInvalid `prisma.$executeRawUnsafe()` invocation:\n\n\nRaw query failed. Code: `23502`. Message: `null value in column \"name\" of relation \"users\" violates not-null constraint`",
    {
      code: "P2010",
      meta: {
        driverAdapterError: driverAdapterError({
          originalCode: "23502",
          originalMessage: "null value in column \"name\" of relation \"users\" violates not-null constraint",
          kind: "NullConstraintViolation",
          constraint: undefined
        })
      },
      clientVersion: "7.10.1"
    }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma6-model-admin-shutdown`,
 * `capture/capture-prisma-connection.mjs`): `users.findMany()` blocked by a control
 * connection's `lock table users in access exclusive mode`, then the same pooled
 * connection's backend `pg_terminate_backend`'d - no code, the SQLSTATE only in the Rust
 * debug text, so it stays unmapped. The fields below are the evidence entry verbatim;
 * `test/captured-fixtures.test.ts` holds them to the document.
 */
export const prisma6ModelAdminShutdown = (): Error =>
  Object.assign(
    new Error(
      `\nInvalid \`prisma.users.findMany()\` invocation:\n\n\nError occurred during query execution:\nConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "57P01", message: "${terminating}", severity: "FATAL", detail: None, column: None, hint: None }), transient: false })`
    ),
    { name: "PrismaClientUnknownRequestError", clientVersion: "6.19.3" }
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma6-unreachable-connect`,
 * `capture/capture-prisma-connection.mjs`): `$connect()` to a port with NO listener (the
 * probe asserts the raw connect refuses first) - the P1001 InitializationError, `errorCode`
 * set and the vendor's `retryable` own prop left undefined. The fields below are the
 * evidence entry verbatim; `test/captured-fixtures.test.ts` holds them to the document.
 */
export const prisma6UnreachableOnConnect = (): Error =>
  new PrismaClientInitializationError(
    "Can't reach database server at `127.0.0.1:55437`\n\nPlease make sure your database server is running at `127.0.0.1:55437`.",
    "6.19.3",
    "P1001"
  )

/**
 * Captured (#120, 2026-12-15, PostgreSQL 16.16, scenario `prisma6-unreachable-query`,
 * `capture/capture-prisma-connection.mjs`): the first query's lazy connect to the same
 * refused port, which leaves `errorCode` undefined. The fields below are the evidence entry
 * verbatim; `test/captured-fixtures.test.ts` holds them to the document.
 */
export const prisma6UnreachableOnQuery = (): Error =>
  new PrismaClientInitializationError(
    "\nInvalid `prisma.users.findMany()` invocation:\n\n\nCan't reach database server at `127.0.0.1:55437`\n\nPlease make sure your database server is running at `127.0.0.1:55437`.",
    "6.19.3",
    undefined
  )

/**
 * `U`: P1002 still not provoked. Attempted per the docs (#120, 2026-12-15, `packages/db/capture`'s
 * capture-prisma.mjs, Prisma 6.19.3 against a TCP listener that accepts and never answers, with
 * `connect_timeout=2` in the URL): the first query gave the codeless lazy-connect shape (see
 * {@link prisma6UnreachableOnQuery}) and `$connect()` gave P1001 - "reached" never turned P1002.
 * Message from Prisma's error reference, as before. Maps to DbUnavailable by the P-code.
 */
export const prisma6ReachedButTimedOut = (): Error =>
  new PrismaClientInitializationError(
    "The database server at `10.0.0.5`:`5432` was reached but timed out. Please try again.",
    "6.19.3",
    "P1002"
  )

// --- Neon serverless (@neondatabase/serverless 1.2.2, HTTP transport; read from source) ------

/** The HTTP 400 body copy of PG's unique violation: pg-style keys, SQLSTATE on `code` (index.js 1268). */
export const neonUnique = (): Error =>
  new NeonDbError("duplicate key value violates unique constraint \"users_email_key\"", {
    severity: "ERROR",
    code: "23505",
    detail: "Key (email)=(a@b.c) already exists.",
    schema: "public",
    table: "users",
    constraint: "users_email_key"
  })

/** The HTTP 400 body copy of 57P01: same key list, no constraint. */
export const neonAdminShutdown = (): Error =>
  new NeonDbError("terminating connection due to administrator command", {
    severity: "FATAL",
    code: "57P01",
    file: "postgres.c",
    line: "3286", // Captured 3286 on 16.16 (#120, 2026-12-15); the 16.15 capture had 3328
    routine: "ProcessInterrupts"
  })

/**
 * Captured: `fetch` throws a `TypeError("fetch failed")` whose `cause` is the socket error -
 * the same own props as the captured {@link socketRefused} (measured on Node 24.18.0 against
 * a refused loopback port, 2026-12-14; re-provoked 2026-12-16 by capture-connection.mjs's
 * `fetch-refused` scenario, whose entry this fixture now literally dumps - the cause IS
 * `socketRefused()`, byte for byte the entry's chain node, port 55434 included). Pinned by
 * `captured-fixtures.test.ts`, which reaches the chain the way the document serializes it.
 */
export const fetchFailedTypeError = (): TypeError => new TypeError("fetch failed", { cause: socketRefused() })

/**
 * `U` (built from index.js 1311–1317, not provoked): Neon's HTTP transport catches a throwing
 * `fetch` and throws `new NeonDbError(\`Error connecting to database: ${G}\`)` with the original
 * on `sourceError` — `cause` stays unset and `code` undefined. The walk reads `sourceError`, so
 * this maps to `DbUnavailable` (decided 2026-12-15,
 * `docs/decisions/2026-12-14-db-neon-sourceerror.md`).
 */
export const neonFetchFailure = (): Error =>
  new NeonDbError("Error connecting to database: TypeError: fetch failed", { sourceError: fetchFailedTypeError() })

/** Any other non-2xx: message only, every field left undefined (index.js sets none on this path). */
export const neonServerFailure = (): Error => new NeonDbError("Server error (HTTP status 502): Bad Gateway")
