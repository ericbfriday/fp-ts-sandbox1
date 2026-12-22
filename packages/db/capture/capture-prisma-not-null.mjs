// The Prisma NOT NULL probe (#120): provokes the P2011 model-query shapes and the P2010
// raw-query shape that the fixtures had only read from the vendors' source, against the
// same compose.yaml PostgreSQL as capture.mjs. Sibling of capture-prisma.mjs (same
// record/describeError/describeMapped conventions, same evidence document, entries keyed
// `<id>::<driver>`); a separate script because one generated client follows ONE schema and
// the P1002 probe's listeners must not re-run over committed evidence.
//
//   prisma generate                                        # once, after pnpm install
//   CAPTURE_DATABASE_URL=... node --conditions=@friday-friday/source capture-prisma-not-null.mjs --out captured-<date>.json
//
// Run AFTER capture.mjs's queries phase on the same container: it creates the `users`
// table and the `email_domain` domain this probe alters and uses. The probe then ALTERs
// `users` itself (schema/DB drift: `name text NOT NULL` + `dom email_domain`, both NOT NULL
// in the database and optional in schema.prisma's model - the drift that lets the client
// send the NULL) and creates the `users_required` twin table (Prisma 6.19.3 rejects two
// models @@map'd to ONE table - measured; see schema.prisma). The sixth scenario shows the
// OTHER path to a model-query P2011: schema and database in agreement, a BEFORE INSERT
// trigger nulling the column server-side. All ALTERs are idempotent; reruns produce the
// same entries (fixed probe emails; the control deletes its row first; the refused/control
// and trigger scenarios count Prisma "query" log events as queryEvents - refused 0 is the
// measured proof the refusal happens before any query).
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { PrismaClient } from "@prisma/client"
import { Client as PgClient } from "pg"
import { mapDbError, mapPrismaError } from "../src/index.ts"
import { DATABASE, HOST, PASSWORD, PORT, USER } from "./lib/drivers.mjs"
import { describeError, describeMapped } from "./lib/serialize.mjs"

const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(`--${name}`)
  return index !== -1 ? argv[index + 1] : undefined
}
const outPath = flag("out") ?? "captured-2026-12-15.json"

const LIVE_URL = `postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture`
const pgOptions = { host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Run one probe; a hang becomes a recorded harness-timeout. */
const HARNESS_TIMEOUT = Symbol("harness-timeout")
const guarded = async (label, timeoutMs, run) => {
  const result = await Promise.race([run(), sleep(timeoutMs).then(() => HARNESS_TIMEOUT)])
  if (result === HARNESS_TIMEOUT) {
    console.error(`[harness-timeout] ${label} after ${timeoutMs}ms`)
    return undefined
  }
  return result
}

const record = (id, arrived, liveError) => ({
  id,
  driver: "prisma6",
  arrived,
  mapPrismaError: liveError !== null ? describeMapped(mapPrismaError(liveError), liveError) : null,
  mapDbError: liveError !== null ? describeMapped(mapDbError(liveError), liveError) : null
})

const runClient = async (action) => {
  const client = new PrismaClient({ datasourceUrl: LIVE_URL, log: [] })
  try {
    await action(client)
    return null
  } catch (error) {
    return error
  } finally {
    await client.$disconnect().catch(() => {})
  }
}

/** Like runClient, but counts the Prisma "query" log events the action emits (queryEvents). */
const runClientCounting = async (action) => {
  const client = new PrismaClient({ datasourceUrl: LIVE_URL, log: [{ emit: "event", level: "query" }] })
  let queryEvents = 0
  client.$on("query", () => {
    queryEvents += 1
  })
  try {
    await action(client)
    return { error: null, queryEvents }
  } catch (error) {
    return { error, queryEvents }
  } finally {
    await client.$disconnect().catch(() => {})
  }
}

const arrival = (caught) =>
  caught === undefined ? { kind: "harness-timeout" } : caught === null ? { kind: "no-error" } : { kind: "throw", error: describeError(caught) }

/** One pg query outside Prisma (DDL prep and row-count checks). */
const pgQuery = async (text, params = []) => {
  const client = new PgClient(pgOptions)
  await client.connect()
  try {
    return await client.query(text, params)
  } finally {
    await client.end().catch(() => {})
  }
}

// Idempotent ALTERs/CREATE over what the queries phase made: the drift columns on `users`
// and the twin table for the required model (constraint names match the model's maps).
const prepare = async () => {
  await pgQuery(`do $$ begin
      if not exists (select 1 from pg_type where typname = 'email_domain') then
        create domain email_domain as text not null;
      end if;
    end $$`)
  // NOT NULL with a default so ADD COLUMN works on the seeded table; an explicit NULL
  // still violates it (that is the drift a client sends). The dom column needs a default
  // too - a domain-typed column added to a table with rows rewrites them to NULL and the
  // DOMAIN's NOT NULL rejects that (measured: the probe's first run died on exactly that
  // ALTER, 23502 via ExecEvalConstraintNotNull) - and stays nullable at column level so a
  // NULL insert is judged by the domain, not by a column constraint.
  await pgQuery("alter table users add column if not exists name text not null default 'capture-not-null-probe'")
  await pgQuery("alter table users add column if not exists dom email_domain default 'capture-domain-default'")
  await pgQuery(`create table if not exists users_required (
      id serial primary key,
      email text not null unique,
      name text not null
    )`)
}

const rowKeys = async (table, email) =>
  (await pgQuery(`select count(*)::int as n from ${table} where email = $1`, [email])).rows[0].n

// Fixed probe emails (the evidence must rerun byte-identical); `.invalid` is reserved.
const EMAIL_COLUMN = "not-null-column-probe@capture.invalid"
const EMAIL_DOMAIN = "not-null-domain-probe@capture.invalid"
const EMAIL_REQUIRED = "not-null-required-probe@capture.invalid"
const EMAIL_CONTROL = "not-null-control-probe@capture.invalid"
const EMAIL_TRIGGER = "not-null-trigger-probe@capture.invalid"

const entries = []
await prepare()

// 1. drift: NOT NULL in the database, optional in schema.prisma - the realistic NULL path
{
  const caught = await guarded("prisma6-not-null-column", 30_000, async () =>
    runClient((client) => client.users.create({ data: { email: EMAIL_COLUMN, name: null } }))
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-not-null-column", { ...arrival(caught), dbRowsAfter: await rowKeys("users", EMAIL_COLUMN) }, liveError),
    note: "users.name is text NOT NULL in the database (added by this probe's ALTER) and String? in schema.prisma; the create hands an explicit null"
  })
}

// 2. the same NULL through the column whose type is the NOT NULL domain
{
  const caught = await guarded("prisma6-not-null-domain", 30_000, async () =>
    runClient((client) => client.users.create({ data: { email: EMAIL_DOMAIN, dom: null } }))
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-not-null-domain", { ...arrival(caught), dbRowsAfter: await rowKeys("users", EMAIL_DOMAIN) }, liveError),
    note: "users.dom is of type email_domain (a text domain with NOT NULL, created by the queries phase); PostgreSQL names no column for a domain's violation"
  })
}

// 3. the same column REQUIRED in schema.prisma, null from plain JavaScript: refused by the
// client, or sent? (users_required is the twin table the required model maps to) The query
// event count measures "before any query" instead of inferring it from the empty table.
{
  const outcome = await guarded("prisma6-not-null-required-refused", 30_000, async () =>
    runClientCounting((client) => client.users_required.create({ data: { email: EMAIL_REQUIRED, name: null } }))
  )
  const liveError = outcome?.error ?? null
  const arrived =
    outcome === undefined
      ? { kind: "harness-timeout" }
      : outcome.error === null
        ? { kind: "no-error", queryEvents: outcome.queryEvents }
        : { kind: "throw", error: describeError(outcome.error), queryEvents: outcome.queryEvents }
  entries.push({
    ...record(
      "prisma6-not-null-required-refused",
      { ...arrived, dbRowsAfter: await rowKeys("users_required", EMAIL_REQUIRED) },
      liveError
    ),
    note: "users_required.name is String in schema.prisma and its twin table has name text NOT NULL; a PrismaClientValidationError with queryEvents 0 means the client refused before any query, a P2011 means the null reached PostgreSQL"
  })
}

// 4. control: the same insert with valid values succeeds and the row reads back
{
  let controlRow = null
  const outcome = await guarded("prisma6-not-null-control", 30_000, async () =>
    runClientCounting(async (client) => {
      await client.users.deleteMany({ where: { email: EMAIL_CONTROL } }) // rerun-stable
      await client.users.create({ data: { id: 999998, email: EMAIL_CONTROL, name: "capture-ok", dom: EMAIL_CONTROL } })
      controlRow = await client.users.findUnique({ where: { email: EMAIL_CONTROL } })
    })
  )
  const liveError = outcome?.error ?? null
  const arrived =
    outcome === undefined
      ? { kind: "harness-timeout" }
      : outcome.error === null
        ? { kind: "no-error", row: controlRow, queryEvents: outcome.queryEvents, dbRowsAfter: await rowKeys("users", EMAIL_CONTROL) }
        : { kind: "throw", error: describeError(outcome.error), queryEvents: outcome.queryEvents }
  entries.push({
    ...record("prisma6-not-null-control", arrived, liveError),
    note: "the same insert with name: \"capture-ok\" and a non-null dom succeeds; row is the client's read-back by email, dbRowsAfter the pg row count afterwards, queryEvents the Prisma query log events the action emitted"
  })
}

// 5. raw query inserting NULL into the NOT NULL column ($executeRawUnsafe: an inline NULL,
// no parameter-type inference in the way; explicit id so the "Failing row contains" text
// the error carries reruns byte-identical)
{
  const caught = await guarded("prisma6-raw-not-null", 30_000, async () =>
    runClient((client) =>
      client.$executeRawUnsafe(`insert into users (id, email, name) values (999999, 'raw-not-null-probe@capture.invalid', null)`)
    )
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-raw-not-null", arrival(caught), liveError),
    note: "$executeRawUnsafe of an INSERT that puts NULL into users.name (text NOT NULL)"
  })
}

// 6. the OTHER path to a model-query P2011: schema and database in AGREEMENT (name String /
// name text NOT NULL), a BEFORE INSERT trigger nulls the column server-side - the client's
// types allowed the write, the server still refused it. The trigger is dropped afterwards so
// the probe leaves no row-nullifying side effect behind.
{
  await pgQuery(
    `create or replace function capture_nullify_name() returns trigger language plpgsql as $trigger_body$ begin new.name := null; return new; end $trigger_body$`
  )
  await pgQuery("drop trigger if exists capture_nullify_name on users_required")
  await pgQuery("create trigger capture_nullify_name before insert on users_required for each row execute function capture_nullify_name()")
  const outcome = await guarded("prisma6-not-null-trigger", 30_000, async () =>
    runClientCounting((client) => client.users_required.create({ data: { email: EMAIL_TRIGGER, name: "was-valid" } }))
  )
  const liveError = outcome?.error ?? null
  const arrived =
    outcome === undefined
      ? { kind: "harness-timeout" }
      : outcome.error === null
        ? { kind: "no-error", queryEvents: outcome.queryEvents }
        : { kind: "throw", error: describeError(outcome.error), queryEvents: outcome.queryEvents }
  entries.push({
    ...record(
      "prisma6-not-null-trigger",
      { ...arrived, dbRowsAfter: await rowKeys("users_required", EMAIL_TRIGGER) },
      liveError
    ),
    note: "schema and database agree on users_required.name; a BEFORE INSERT trigger sets NEW.name := null server-side and the create hands a valid name - a P2011 here is server-side logic, not drift"
  })
  await pgQuery("drop trigger if exists capture_nullify_name on users_required")
  await pgQuery("drop function if exists capture_nullify_name()")
}

const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null
const doc = {
  ...previous,
  capturedAt: new Date().toISOString(),
  phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), "prisma6-not-null"])],
  prisma: { prisma: "6.19.3", "@prisma/client": "6.19.3", engine: "c2990dca591cba766e3b7ef5d9e8a84796e47ab7" }
}
const byKey = new Map((doc.scenarios ?? []).map((s) => [`${s.id}::${s.driver}`, s]))
for (const entry of entries) byKey.set(`${entry.id}::${entry.driver}`, entry)
doc.scenarios = [...byKey.values()]

const json = `${JSON.stringify(doc, null, 2)}\n`
writeFileSync(outPath, json)
console.log(JSON.stringify(entries, null, 2))
process.exit(0)
