// The Prisma 6 connection-failure probe (#120): gives the hand-transcribed Prisma 6
// connection fixtures (#88/#99, captured 2026-11-19 by scripts kept outside the repo) harness
// entries in the SAME evidence document. Six scenarios:
// - `prisma6-unreachable-connect`: `$connect()` to a loopback port with NO listener (the probe
//   first asserts the raw connect is REFUSED, so a foreign listener cannot silently turn the
//   scenario into a pass) - the P1001 InitializationError.
// - `prisma6-unreachable-query`: the same URL through the first query, whose lazy connect
//   leaves `errorCode` undefined.
// - `prisma6-timed-out-connect` / `prisma6-timed-out-query`: the same pair against 192.0.2.1
//   (TEST-NET-1, RFC 5737) with NO connect timeout in the URL - the probe first asserts the
//   address is still DARK (a raw connect neither connects nor errors for ~1.5 s), since a
//   network that answers TEST-NET-1 would silently turn these into something else. This is
//   the harness's first truly-dropped-SYN provocation of Prisma 6: the older
//   capture-prisma.mjs `prisma6-syns-dropped` scenario targeted 10.255.255.1, which this
//   network answers with EHOSTUNREACH (measured 2026-12-16), so what that entry holds is
//   Prisma 6's answer to a refused route, not to dropped SYNs. Measured 2026-12-16: the
//   engine gave up on its own after ~5 s and answered P1001 (and the codeless lazy variant
//   from the query) - a raw socket on this path waits ~75 s for the OS ETIMEDOUT, so the
//   engine does not wait for the OS, and P1002 never surfaced. Wall-clock durations are
//   printed to stderr, never recorded (they would break byte-identical reruns).
// - `prisma6-raw-admin-shutdown`: `$queryRawUnsafe('select pg_sleep(8)')` on a
//   `connection_limit=1` pool whose single connection's backend pid is read first, then
//   `pg_terminate_backend`'d from a control connection - the raw P2010 with `meta.code`.
// - `prisma6-model-admin-shutdown`: `users.findMany()` on the same single connection, blocked
//   by the control's `lock table users in access exclusive mode` (a findMany is too fast to
//   catch otherwise), then terminated - PrismaClientUnknownRequestError, no code.
// Sibling of capture-prisma.mjs (same record/arrival conventions, same evidence document,
// entries keyed `<id>::prisma6`); a separate script so each probe's phase name says what it
// provoked. A fresh client per scenario, so a terminated connection cannot leak into the
// next one. Every address/port is fixed: reruns produce byte-identical entries.
//
//   prisma generate                                        # once, after pnpm install
//   CAPTURE_DATABASE_URL=... node --conditions=@friday-friday/source capture-prisma-connection.mjs --out captured-<date>.json
//
// Run AFTER capture.mjs's queries phase on the same container: the model scenarios need the
// `users` table (this probe adds the drift columns the generated client's model expects,
// idempotently, like the NOT NULL/unique probes do).
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import net from "node:net"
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
const POOL_ONE_URL = `${LIVE_URL}?connection_limit=1`
const REFUSED_URL = `postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55437/capture`
const REFUSED_PORT = 55437
const TIMED_OUT_URL = `postgresql://postgres:fp-db-capture-throwaway-not-a-secret@192.0.2.1:5432/capture`

const pgOptions = { host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Run one probe; a hang becomes a recorded harness-timeout. Wall-clock duration to stderr. */
const HARNESS_TIMEOUT = Symbol("harness-timeout")
const guarded = async (label, timeoutMs, run) => {
  const start = Date.now()
  const result = await Promise.race([run(), sleep(timeoutMs).then(() => HARNESS_TIMEOUT)])
  if (result === HARNESS_TIMEOUT) {
    console.error(`[harness-timeout] ${label} after ${timeoutMs}ms`)
    return undefined
  }
  console.error(`[timing] ${label} settled after ${Date.now() - start}ms`)
  return result
}

const record = (id, arrived, liveError) => ({
  id,
  driver: "prisma6",
  arrived,
  mapPrismaError: liveError !== null ? describeMapped(mapPrismaError(liveError), liveError) : null,
  mapDbError: liveError !== null ? describeMapped(mapDbError(liveError), liveError) : null
})

const arrival = (caught) =>
  caught === undefined ? { kind: "harness-timeout" } : caught === null ? { kind: "no-error" } : { kind: "throw", error: describeError(caught) }

/** A fresh client per scenario: a terminated connection cannot leak into the next one. */
const runClient = async (url, action) => {
  const client = new PrismaClient({ datasourceUrl: url, log: [] })
  try {
    await action(client)
    return null
  } catch (error) {
    return error
  } finally {
    await client.$disconnect().catch(() => {})
  }
}

/** One pg query outside Prisma (the terminate and the model-query lock). */
const pgQuery = async (text, params = []) => {
  const client = new PgClient(pgOptions)
  await client.connect()
  try {
    return await client.query(text, params)
  } finally {
    await client.end().catch(() => {})
  }
}

/** The backend pid of this client's single pooled connection (connection_limit=1). */
const pooledPid = async (client) => {
  const rows = await client.$queryRawUnsafe("select pg_backend_pid() as pid")
  return rows[0].pid
}

// Preconditions, not scenarios: REFUSED_PORT must refuse a raw connect, so the two
// unreachable scenarios cannot silently pass against a foreign listener; 192.0.2.1 must be
// DARK (a raw connect neither answers nor errors for ~1.5 s), so the timed-out scenarios
// cannot silently record a network that answers TEST-NET-1.
{
  const refusal = await new Promise((resolve) => {
    const socket = net.connect(REFUSED_PORT, "127.0.0.1")
    socket.once("error", (e) => resolve(e.code))
    socket.once("connect", () => {
      socket.destroy()
      resolve("connected")
    })
    setTimeout(() => resolve("still-hanging"), 3_000).unref()
  })
  if (refusal !== "ECONNREFUSED") {
    console.error(`[precondition] 127.0.0.1:${REFUSED_PORT} did not refuse (${refusal}) - refusing to record`)
    process.exit(1)
  }
}
{
  const darkness = await new Promise((resolve) => {
    const socket = net.connect(5432, "192.0.2.1")
    const done = (what) => {
      socket.destroy()
      resolve(what)
    }
    socket.once("error", (e) => done(`answered ${e.code} (${e.syscall})`))
    socket.once("connect", () => done("connected"))
    setTimeout(() => done("still-pending"), 1_500).unref()
  })
  if (darkness !== "still-pending") {
    console.error(`[precondition] 192.0.2.1:5432 was not dark after 1.5s (${darkness}) - refusing to record`)
    process.exit(1)
  }
}

// Idempotent drift DDL over the queries phase's `users` (the generated model expects the
// `name`/`dom` columns; without them every findMany fails with a missing-column error
// before the provoked failure - measured on the unique probes' first runs).
await pgQuery(`do $$ begin
    if not exists (select 1 from pg_type where typname = 'email_domain') then
      create domain email_domain as text not null;
    end if;
  end $$`)
await pgQuery("alter table users add column if not exists name text not null default 'capture-not-null-probe'")
await pgQuery("alter table users add column if not exists dom email_domain default 'capture-domain-default'")

const entries = []

// 1. $connect() to a refused port: the P1001 InitializationError (`errorCode` set).
{
  const caught = await guarded("prisma6-unreachable-connect", 30_000, () =>
    runClient(REFUSED_URL, (client) => client.$connect())
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-unreachable-connect", arrival(caught), liveError),
    note: "$connect() to 127.0.0.1:55437, a port with NO listener (the probe asserts the raw connect is refused first) - PrismaClientInitializationError with errorCode P1001"
  })
}

// 2. the first query's lazy connect to the same refused port: `errorCode` undefined.
{
  const caught = await guarded("prisma6-unreachable-query", 30_000, () =>
    runClient(REFUSED_URL, (client) => client.users.findMany())
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-unreachable-query", arrival(caught), liveError),
    note: "users.findMany() on a fresh client over the same refused URL - the lazy connect gives the same InitializationError but leaves errorCode undefined"
  })
}

// 3. $connect() against TEST-NET-1 with no connect timeout: the harness's first
//    truly-dropped-SYN provocation of Prisma 6 (see the header). Measured 2026-12-16: the
//    engine gave up on its own after ~5 s and answered P1001 - a raw socket on this path
//    waits ~75 s for the OS ETIMEDOUT, so the engine does not wait for the OS.
{
  const caught = await guarded("prisma6-timed-out-connect", 150_000, () =>
    runClient(TIMED_OUT_URL, (client) => client.$connect())
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-timed-out-connect", arrival(caught), liveError),
    note: "$connect() against 192.0.2.1:5432 (TEST-NET-1) with no connect timeout in the URL; the probe asserts the address is dark (a raw connect still pending after 1.5s) first - the SYNs are silently dropped on this machine's network, and the engine gave up on its own after ~5s, answering P1001 while a raw socket on this path still waits ~75s for the OS ETIMEDOUT (measured 2026-12-16)"
  })
}

// 4. the first query against the same dark address, whose lazy connect fails.
{
  const caught = await guarded("prisma6-timed-out-query", 150_000, () =>
    runClient(TIMED_OUT_URL, (client) => client.users.findMany())
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-timed-out-query", arrival(caught), liveError),
    note: "users.findMany() on a fresh client over the same dark TEST-NET-1 address with no connect timeout - the lazy connect against dropped SYNs answered the same codeless way after ~5s of the engine's own (a raw socket on this path waits ~75s for the OS ETIMEDOUT, measured 2026-12-16)"
  })
}

// 5. $queryRawUnsafe mid pg_sleep, terminated: the raw P2010 carrying `meta.code` 57P01.
{
  const caught = await guarded("prisma6-raw-admin-shutdown", 60_000, async () =>
    runClient(POOL_ONE_URL, async (client) => {
      const pid = await pooledPid(client)
      // catch attached at creation: the 57P01 lands while the terminate is still awaited
      // (an unhandled rejection crashes the harness - measured on capture.mjs); the
      // outcome is re-thrown so runClient records it as the scenario's error
      const sleepOutcome = client.$queryRawUnsafe("select pg_sleep(8)").catch((error) => error)
      await sleep(800)
      await pgQuery("select pg_terminate_backend($1)", [pid])
      const outcome = await sleepOutcome
      if (outcome instanceof Error) throw outcome
      return outcome
    })
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-raw-admin-shutdown", arrival(caught), liveError),
    note: "$queryRawUnsafe('select pg_sleep(8)') on a connection_limit=1 pool; the backend pid is read on that single connection first, then pg_terminate_backend'd from a control connection"
  })
}

// 6. users.findMany() blocked by a lock, terminated: PrismaClientUnknownRequestError,
//    no code - the SQLSTATE survives only in the Rust debug text. A findMany completes in
//    milliseconds, so the control connection holds `lock table users in access exclusive
//    mode` to keep it waiting, and the same pooled connection's pid is terminated.
{
  const caught = await guarded("prisma6-model-admin-shutdown", 60_000, async () =>
    runClient(POOL_ONE_URL, async (client) => {
      const pid = await pooledPid(client)
      const control = new PgClient(pgOptions)
      await control.connect()
      try {
        await control.query("begin")
        await control.query("lock table users in access exclusive mode")
        // catch attached at creation (see the raw scenario); re-thrown for runClient
        const findOutcome = client.users.findMany().catch((error) => error)
        await sleep(1000)
        await control.query("select pg_terminate_backend($1)", [pid])
        const error = await findOutcome
        await control.query("rollback")
        if (error instanceof Error) throw error
        return error
      } finally {
        await control.end().catch(() => {})
      }
    })
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma6-model-admin-shutdown", arrival(caught), liveError),
    note: "users.findMany() blocked by a control-connection `lock table users in access exclusive mode` (a findMany is too fast to catch mid-flight otherwise), then the same pooled connection's backend is pg_terminate_backend'd"
  })
}

const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null
const doc = {
  ...previous,
  capturedAt: new Date().toISOString(),
  phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), "prisma6-connection"])],
  prisma: { prisma: "6.19.3", "@prisma/client": "6.19.3", engine: "c2990dca591cba766e3b7ef5d9e8a84796e47ab7" }
}
const byKey = new Map((doc.scenarios ?? []).map((s) => [`${s.id}::${s.driver}`, s]))
for (const entry of entries) byKey.set(`${entry.id}::${entry.driver}`, entry)
doc.scenarios = [...byKey.values()]

const json = `${JSON.stringify(doc, null, 2)}\n`
writeFileSync(outPath, json)
console.log(JSON.stringify(entries, null, 2))
process.exit(0)
