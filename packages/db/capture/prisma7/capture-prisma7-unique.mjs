// The Prisma 7 UNIQUE probe (#120): the same four scenarios as
// ../capture-prisma-unique.mjs, through the driver adapters this time - Prisma 7.10.1 +
// @prisma/adapter-pg 7.10.1 over pg 8.23.1, a SECOND generated client in this standalone
// project (one generated client follows ONE schema; ../schema.prisma stays on the
// prisma-client-js generator for the Prisma 6 probe). Target shape: adapter-pg's `{ fields }`
// constraint (read from its convertDriverError source, not provoked before this) - a 23505
// whose ErrorResponse names no constraint but carries a parseable `Key (…)` detail, which the
// raised-detail trigger fabricates. Same conventions: entries keyed `<id>::prisma7` upserted
// into the ONE evidence document at --out; a scenario that throws nothing is recorded as
// no-error, a hang past its guard as harness-timeout.
//
//   pnpm install && prisma generate                        # once; output stays in generated/
//   CAPTURE_DATABASE_URL=... node --conditions=@friday-friday/source capture-prisma7-unique.mjs --out ../captured-<date>.json
//
// Run AFTER the queries phase on the same container, like the Prisma 6 probe: the expression
// index and its base row are (re-)created here too, idempotently, and the trigger scenarios
// create and drop their own triggers on users_required.
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { PrismaPg } from "@prisma/adapter-pg"
import { Client as PgClient } from "pg"
import { mapDbError, mapPrismaError } from "../../src/index.ts"
import { DATABASE, HOST, PASSWORD, PORT, USER } from "../lib/drivers.mjs"
import { describeError, describeMapped } from "../lib/serialize.mjs"
import { PrismaClient } from "./generated/client/client.ts"

const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(`--${name}`)
  return index !== -1 ? argv[index + 1] : undefined
}
const outPath = flag("out") ?? "../captured-2026-12-15.json"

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
  driver: "prisma7",
  arrived,
  mapPrismaError: liveError !== null ? describeMapped(mapPrismaError(liveError), liveError) : null,
  mapDbError: liveError !== null ? describeMapped(mapDbError(liveError), liveError) : null
})

const runClient = async (action) => {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: LIVE_URL }) })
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
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString: LIVE_URL }),
    log: [{ emit: "event", level: "query" }]
  })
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

// Idempotent: the same DDL the Prisma 6 unique probe sets up (both probes may run, in either
// order, on one container) - the drift columns the models expect (any users.create fails with
// a missing-column error before the unique violation unless they exist), the expression index
// and its base row, and the `users_required` twin table (the NOT NULL probe's creation; this
// probe runs without it too).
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

// Fixed probe emails (the evidence must rerun byte-identical); `.invalid` is reserved.
const EMAIL_EXPRESSION = "UNIQUE-BASE@capture.invalid"
const EMAIL_RAISED_DETAIL = "prisma7-unique-raised-probe@capture.invalid"
const EMAIL_RAISED_PLAIN = "prisma7-unique-raised-plain-probe@capture.invalid"

const entries = []
await prepare()

// 1. an expression unique index: PG's detail is `Key (lower(email))=(…)`; the adapter reads a
//    column list out of that detail or falls back - what it makes of a function call is the
//    question this scenario answers.
{
  const caught = await guarded("prisma7-unique-expression", 30_000, async () =>
    runClient((client) => client.users.create({ data: { email: EMAIL_EXPRESSION } }))
  )
  const liveError = caught ?? null
  entries.push({
    ...record(
      "prisma7-unique-expression",
      { ...arrival(caught), dbRowsAfter: await rowKeys("users", EMAIL_EXPRESSION) },
      liveError
    ),
    note: "users has a unique index on lower(email) (this probe's DDL) and a base row unique-base@capture.invalid; the create hands the same address in another letter case, so PG's detail is \"Key (lower(email))=(unique-base@capture.invalid) already exists.\" and PG names the index users_email_lower_key"
  })
}

// 2. a BEFORE INSERT trigger raising unique_violation with a DETAIL that parses (`Key
//    (email)=(…)`) and NO constraint: server-side logic, so PG names no constraint - the
//    source of adapter-pg's `{ fields }` shape per its source reading. The trigger is dropped
//    afterwards so the probe leaves no refusing side effect behind.
{
  await pgQuery(
    `create or replace function capture_raise_unique_detail() returns trigger language plpgsql as $trigger_body$ begin raise unique_violation using detail = 'Key (email)=(prisma7-unique-raised-probe@capture.invalid) already exists.'; end $trigger_body$`
  )
  await pgQuery("drop trigger if exists capture_raise_unique_detail on users_required")
  await pgQuery("create trigger capture_raise_unique_detail before insert on users_required for each row execute function capture_raise_unique_detail()")
  const outcome = await guarded("prisma7-unique-raised-detail", 30_000, async () =>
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
      "prisma7-unique-raised-detail",
      { ...arrived, dbRowsAfter: await rowKeys("users_required", EMAIL_RAISED_DETAIL) },
      liveError
    ),
    note: "a BEFORE INSERT trigger on users_required executes raise unique_violation using detail = 'Key (email)=(…) already exists.' - a 23505 with a parseable detail and NO constraint name; the trigger drops itself after recording"
  })
  await pgQuery("drop trigger if exists capture_raise_unique_detail on users_required")
  await pgQuery("drop function if exists capture_raise_unique_detail()")
}

// 3. the same trigger raising unique_violation with a message and NO detail: nothing for the
//    adapter's detail parser to read and no constraint name either.
{
  await pgQuery(
    `create or replace function capture_raise_unique_plain() returns trigger language plpgsql as $trigger_body$ begin raise unique_violation using message = 'email already registered (capture-unique-plain)'; end $trigger_body$`
  )
  await pgQuery("drop trigger if exists capture_raise_unique_plain on users_required")
  await pgQuery("create trigger capture_raise_unique_plain before insert on users_required for each row execute function capture_raise_unique_plain()")
  const outcome = await guarded("prisma7-unique-raised-plain", 30_000, async () =>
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
      "prisma7-unique-raised-plain",
      { ...arrived, dbRowsAfter: await rowKeys("users_required", EMAIL_RAISED_PLAIN) },
      liveError
    ),
    note: "the same trigger shape raising unique_violation with a message and NO detail - a 23505 with neither constraint nor detail; the trigger drops itself after recording"
  })
  await pgQuery("drop trigger if exists capture_raise_unique_plain on users_required")
  await pgQuery("drop function if exists capture_raise_unique_plain()")
}

// 4. control: the ordinary unique violation on users.email, the row the queries phase seeds -
//    expected the captured 2026-11-17 shape (constraint { index: "users_email_key" }), which
//    proves the probe reached the server.
{
  const caught = await guarded("prisma7-unique-control", 30_000, async () =>
    runClient((client) => client.users.create({ data: { email: "a@example.com" } }))
  )
  const liveError = caught ?? null
  entries.push({
    ...record(
      "prisma7-unique-control",
      { ...arrival(caught), dbRowsAfter: await rowKeys("users", "a@example.com") },
      liveError
    ),
    note: "the ordinary duplicate insert against users.email unique (the row the queries phase seeds) - expected the 2026-11-17 shape (constraint { index: \"users_email_key\" }); dbRowsAfter is the seeded row still alone"
  })
}

const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null
const doc = {
  ...previous,
  capturedAt: new Date().toISOString(),
  phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), "prisma7-unique"])],
  prisma7: { prisma: "7.10.1", "@prisma/client": "7.10.1", "@prisma/adapter-pg": "7.10.1", pg: "8.23.1" }
}
const byKey = new Map((doc.scenarios ?? []).map((s) => [`${s.id}::${s.driver}`, s]))
for (const entry of entries) byKey.set(`${entry.id}::${entry.driver}`, entry)
doc.scenarios = [...byKey.values()]

const json = `${JSON.stringify(doc, null, 2)}\n`
writeFileSync(outPath, json)
console.log(JSON.stringify(entries, null, 2))
process.exit(0)
