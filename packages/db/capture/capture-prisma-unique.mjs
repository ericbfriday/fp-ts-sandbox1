// The Prisma UNIQUE probe (#120): provokes the P2002 location shapes the fixtures had only
// read from the vendors' source - Prisma 6's `meta.target: null` (the engine's CannotParse,
// read 2026-12-14 from quaint's postgres 23505 path) and, in the Prisma 7 sibling under
// `prisma7/`, adapter-pg's `{ fields }` constraint. PostgreSQL named a constraint for each
// ordinary unique violation the harness has produced, so the unusual shapes need unusual
// sources, all server-side:
// an EXPRESSION unique index (PG's detail is then `Key (lower(email))=(…)` - the text the
// Rust engine's detail parser may fail on) and BEFORE INSERT triggers raising
// `unique_violation` themselves, once with a parseable DETAIL and no constraint, once with a
// message and NO detail. Sibling of capture-prisma-not-null.mjs (same
// record/describeError/describeMapped conventions, same evidence document, entries keyed
// `<id>::<driver>`); a separate script so each probe's phase name says what it provoked.
//
//   prisma generate                                        # once, after pnpm install
//   CAPTURE_DATABASE_URL=... node --conditions=@friday-friday/source capture-prisma-unique.mjs --out captured-<date>.json
//
// Run AFTER capture.mjs's queries phase on the same container: it creates the `users` table
// and seeds the row this probe's control duplicates (`a@example.com`). The expression index
// and the base row it violates are created here, idempotently; the trigger scenarios create
// their trigger on `users_required` (the twin table from schema.prisma), record, and drop it
// again. All DDL is idempotent; reruns produce the same entries (fixed probe emails under
// `.invalid`, explicit row ids in the messages that echo them, the control duplicates a row
// the queries phase seeds).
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

// Idempotent DDL over what the queries phase made: the drift columns the generated clients'
// models expect (`name`, `dom` - String?/String? in schema.prisma, so any users.create fails
// with P2022 before the unique violation unless the columns exist; measured on this probe's
// first run), the expression unique index whose detail text carries a function call, the base
// row the expression scenario duplicates, and the `users_required` twin table the trigger
// scenarios need (the NOT NULL probe's creation - this probe runs without it, so it creates
// the same table itself, as the Prisma 7 NOT NULL probe does for the drift columns).
const prepare = async () => {
  await pgQuery(`do $$ begin
      if not exists (select 1 from pg_type where typname = 'email_domain') then
        create domain email_domain as text not null;
      end if;
    end $$`)
  await pgQuery("alter table users add column if not exists name text not null default 'capture-not-null-probe'")
  await pgQuery("alter table users add column if not exists dom email_domain default 'capture-domain-default'")
  await pgQuery("create unique index if not exists users_email_lower_key on users (lower(email))")
  await pgQuery("insert into users (email) values ('unique-base@capture.invalid') on conflict (email) do nothing")
  await pgQuery(`create table if not exists users_required (
      id serial primary key,
      email text not null unique,
      name text not null
    )`)
}

const rowKeys = async (table, email) =>
  (await pgQuery(`select count(*)::int as n from ${table} where email = $1`, [email])).rows[0].n

// Fixed probe emails (the evidence must rerun byte-identical); `.invalid` is reserved. The
// expression scenario duplicates `unique-base@capture.invalid` in another letter case: the
// table's own unique constraint does not fire, only the `lower(email)` index does.
const EMAIL_EXPRESSION = "UNIQUE-BASE@capture.invalid"
const EMAIL_RAISED_DETAIL = "unique-raised-probe@capture.invalid"
const EMAIL_RAISED_PLAIN = "unique-raised-plain-probe@capture.invalid"

const entries = []
await prepare()

// 1. an expression unique index: PG's detail is `Key (lower(email))=(…)` - the text the Rust
//    engine's detail parser may fail on (the source reading's CannotParse -> `target: null`)
{
  const caught = await guarded("prisma6-unique-expression", 30_000, async () =>
    runClient((client) => client.users.create({ data: { email: EMAIL_EXPRESSION } }))
  )
  const liveError = caught ?? null
  entries.push({
    ...record(
      "prisma6-unique-expression",
      { ...arrival(caught), dbRowsAfter: await rowKeys("users", EMAIL_EXPRESSION) },
      liveError
    ),
    note: "users has a unique index on lower(email) (this probe's DDL) and a base row unique-base@capture.invalid; the create hands the same address in another letter case, so PG's detail is \"Key (lower(email))=(unique-base@capture.invalid) already exists.\" - a function call where the engine's detail parser expects a plain field list"
  })
}

// 2. a BEFORE INSERT trigger raising unique_violation with a DETAIL that parses (`Key
//    (email)=(…)`) and NO constraint: server-side logic, so PG names no constraint at all -
//    what the engine makes of a parseable detail it was given secondhand. The trigger is
//    dropped afterwards so the probe leaves no refusing side effect behind.
{
  await pgQuery(
    `create or replace function capture_raise_unique_detail() returns trigger language plpgsql as $trigger_body$ begin raise unique_violation using detail = 'Key (email)=(unique-raised-probe@capture.invalid) already exists.'; end $trigger_body$`
  )
  await pgQuery("drop trigger if exists capture_raise_unique_detail on users_required")
  await pgQuery("create trigger capture_raise_unique_detail before insert on users_required for each row execute function capture_raise_unique_detail()")
  const outcome = await guarded("prisma6-unique-raised-detail", 30_000, async () =>
    runClientCounting((client) => client.users_required.create({ data: { email: EMAIL_RAISED_DETAIL, name: "was-valid" } }))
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
      "prisma6-unique-raised-detail",
      { ...arrived, dbRowsAfter: await rowKeys("users_required", EMAIL_RAISED_DETAIL) },
      liveError
    ),
    note: "a BEFORE INSERT trigger on users_required executes raise unique_violation using detail = 'Key (email)=(…) already exists.' - a 23505 with a parseable detail and NO constraint name; the trigger drops itself after recording"
  })
  await pgQuery("drop trigger if exists capture_raise_unique_detail on users_required")
  await pgQuery("drop function if exists capture_raise_unique_detail()")
}

// 3. the same trigger raising unique_violation with a message and NO detail: the engine has
//    nothing to parse - the source reading's other CannotParse source.
{
  await pgQuery(
    `create or replace function capture_raise_unique_plain() returns trigger language plpgsql as $trigger_body$ begin raise unique_violation using message = 'email already registered (capture-unique-plain)'; end $trigger_body$`
  )
  await pgQuery("drop trigger if exists capture_raise_unique_plain on users_required")
  await pgQuery("create trigger capture_raise_unique_plain before insert on users_required for each row execute function capture_raise_unique_plain()")
  const outcome = await guarded("prisma6-unique-raised-plain", 30_000, async () =>
    runClientCounting((client) => client.users_required.create({ data: { email: EMAIL_RAISED_PLAIN, name: "was-valid" } }))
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
      "prisma6-unique-raised-plain",
      { ...arrived, dbRowsAfter: await rowKeys("users_required", EMAIL_RAISED_PLAIN) },
      liveError
    ),
    note: "the same trigger shape raising unique_violation with a message and NO detail - a 23505 with neither constraint nor detail for the engine's parser; the trigger drops itself after recording"
  })
  await pgQuery("drop trigger if exists capture_raise_unique_plain on users_required")
  await pgQuery("drop function if exists capture_raise_unique_plain()")
}

// 4. control: the ordinary unique violation on users.email, the row the queries phase seeds -
//    the shape captured on 2026-11-17 (target ["email"]); reaching it proves the probe talked
//    to the same server the scenarios ran on.
{
  const caught = await guarded("prisma6-unique-control", 30_000, async () =>
    runClient((client) => client.users.create({ data: { email: "a@example.com" } }))
  )
  const liveError = caught ?? null
  entries.push({
    ...record(
      "prisma6-unique-control",
      { ...arrival(caught), dbRowsAfter: await rowKeys("users", "a@example.com") },
      liveError
    ),
    note: "the ordinary duplicate insert against users.email unique (the row the queries phase seeds) - expected the 2026-11-17 shape (meta.target [\"email\"]); dbRowsAfter is the seeded row still alone"
  })
}

const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null
const doc = {
  ...previous,
  capturedAt: new Date().toISOString(),
  phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), "prisma6-unique"])],
  prisma: { prisma: "6.19.3", "@prisma/client": "6.19.3", engine: "c2990dca591cba766e3b7ef5d9e8a84796e47ab7" }
}
const byKey = new Map((doc.scenarios ?? []).map((s) => [`${s.id}::${s.driver}`, s]))
for (const entry of entries) byKey.set(`${entry.id}::${entry.driver}`, entry)
doc.scenarios = [...byKey.values()]

const json = `${JSON.stringify(doc, null, 2)}\n`
writeFileSync(outPath, json)
console.log(JSON.stringify(entries, null, 2))
process.exit(0)
