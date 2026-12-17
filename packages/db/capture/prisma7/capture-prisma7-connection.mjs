// The Prisma 7 connection-failure probe (#120): the driver-adapters half of
// ../capture-prisma-connection.mjs - Prisma 7.10.1 + @prisma/adapter-pg 7.10.1 over
// pg 8.23.1, a SECOND generated client in this standalone project. Five scenarios:
// - `prisma7-unreachable-query`: users.findMany() against a loopback port with NO listener
//   (the probe first asserts the raw connect is REFUSED) - ECONNREFUSED -> P1001 with the
//   host/port under meta.driverAdapterError.cause.
// - `prisma7-connection-reset`: a listener that accepts, then resets - ECONNRESET -> P1017.
// - `prisma7-timed-out`: users.findMany() against 192.0.2.1 (TEST-NET-1, RFC 5737): this
//   machine's network silently drops those SYNs, so the socket connect retransmits until
//   Node's ETIMEDOUT (~75 s, measured) - kind SocketTimeout -> P1008. The probe first
//   asserts the address is DARK (a raw connect still pending after ~1.5 s), since a network
//   that answers TEST-NET-1 would silently record something else. Loopback cannot produce
//   ETIMEDOUT here: a port with no listener on it is refused at once, and past a full
//   accept backlog the kernel RESETS within milliseconds (measured with a backlog-5 listener whose event loop
//   never accepts: 5 of 300 connects completed their handshake, 295 got ECONNRESET, all
//   within 11 ms; at a requested 511, the default, three runs completed 128, 248 and
//   300 of 300, the excess reset each time) - never a dropped SYN. A non-routable private address is
//   no better (10.255.255.1 answers EHOSTUNREACH on this network, measured), and the podman
//   port-forward holds no hanging path either: with the postgres container stopped, a raw
//   connect to the published 127.0.0.1:55432 answered ECONNREFUSED in ~1 ms (measured
//   2026-12-16).
// - `prisma7-raw-admin-shutdown`: $queryRawUnsafe('select pg_sleep(8)') on a max:1 pg pool
//   whose single connection's backend pid is read first, then pg_terminate_backend'd from
//   a control connection - the raw P2010 with kind postgres.
// - `prisma7-model-admin-shutdown`: users.findMany() blocked by the control's `lock table
//   users in access exclusive mode` (a findMany is too fast to catch otherwise), then the
//   same pid terminated - P2039, kind postgres.
// Same conventions as ../capture-prisma-connection.mjs: entries keyed `<id>::prisma7`
// upserted into the ONE evidence document at --out; a fresh client (and pool) per
// scenario; every address/port fixed, so reruns produce byte-identical entries.
//
//   pnpm install && prisma generate                        # once; output stays in generated/
//   CAPTURE_DATABASE_URL=... node --conditions=@friday-friday/source capture-prisma7-connection.mjs --out ../captured-<date>.json
//
// Run AFTER the queries phase on the same container, like the other Prisma probes: the
// model scenarios need the `users` table (the probe adds the drift columns the model
// expects, idempotently, like the NOT NULL/unique probes do).
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import net from "node:net"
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
const REFUSED_URL = `postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55437/capture`
const RESET_URL = `postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55439/capture`
const DARK_URL = `postgresql://postgres:fp-db-capture-throwaway-not-a-secret@192.0.2.1:5432/capture`
const REFUSED_PORT = 55437
const RESET_PORT = 55439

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

const arrival = (caught) =>
  caught === undefined ? { kind: "harness-timeout" } : caught === null ? { kind: "no-error" } : { kind: "throw", error: describeError(caught) }

/** A fresh client (and pool) per scenario: a killed connection cannot leak into the next one. */
const runClient = async (url, action) => {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 1 }) })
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

/** The backend pid of this client's single pooled connection (adapter pool max:1). */
const pooledPid = async (client) => {
  const rows = await client.$queryRawUnsafe("select pg_backend_pid() as pid")
  return (Array.isArray(rows) ? rows : rows.rows)[0].pid
}

// Preconditions, not scenarios: REFUSED_PORT must refuse a raw connect, so the unreachable
// scenario cannot silently pass against a foreign listener; 192.0.2.1 must be DARK (a raw
// connect neither answers nor errors for ~1.5 s), so the timed-out scenario cannot silently
// record a network that answers TEST-NET-1.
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
// `name`/`dom` columns; without them the findMany fails with a missing-column error before
// the provoked failure - measured on the unique probes' first runs).
await pgQuery(`do $$ begin
    if not exists (select 1 from pg_type where typname = 'email_domain') then
      create domain email_domain as text not null;
    end if;
  end $$`)
await pgQuery("alter table users add column if not exists name text not null default 'capture-not-null-probe'")
await pgQuery("alter table users add column if not exists dom email_domain default 'capture-domain-default'")

const entries = []

// 1. the first query against a refused port: ECONNREFUSED -> DatabaseNotReachable -> P1001.
{
  const caught = await guarded("prisma7-unreachable-query", 30_000, () =>
    runClient(REFUSED_URL, (client) => client.users.findMany())
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma7-unreachable-query", arrival(caught), liveError),
    note: "users.findMany() against 127.0.0.1:55437, a port with NO listener (the probe asserts the raw connect is refused first) - ECONNREFUSED, DatabaseNotReachable, P1001"
  })
}

// 2. a server that accepts, then resets: ECONNRESET -> ConnectionClosed -> P1017.
{
  const resetter = await new Promise((resolve) => {
    const server = net.createServer((socket) => socket.resetAndDestroy?.())
    server.listen(RESET_PORT, "127.0.0.1", () => resolve(server))
  })
  try {
    const caught = await guarded("prisma7-connection-reset", 30_000, () =>
      runClient(RESET_URL, (client) => client.users.findMany())
    )
    const liveError = caught ?? null
    entries.push({
      ...record("prisma7-connection-reset", arrival(caught), liveError),
      note: "users.findMany() against 127.0.0.1:55439, a listener that accepts the TCP connection and then resets it - ECONNRESET, ConnectionClosed, P1017"
    })
  } finally {
    resetter.close()
  }
}

// 3. dropped SYNs: 192.0.2.1 is TEST-NET-1 (RFC 5737); this machine's network drops those
//    SYNs silently, so the socket connect retransmits until Node times it out with
//    ETIMEDOUT (~75 s) - SocketTimeout -> P1008.
{
  const caught = await guarded("prisma7-timed-out", 150_000, () =>
    runClient(DARK_URL, (client) => client.users.findMany())
  )
  const liveError = caught ?? null
  entries.push({
    ...record("prisma7-timed-out", arrival(caught), liveError),
    note: "users.findMany() against 192.0.2.1:5432 (TEST-NET-1): the network drops the SYNs, the socket connect retransmits until Node's ETIMEDOUT (~75 s, measured on this machine) - SocketTimeout, P1008"
  })
}

// 4. $queryRawUnsafe mid pg_sleep, terminated: the raw P2010, kind postgres, code 57P01.
{
  const caught = await guarded("prisma7-raw-admin-shutdown", 60_000, async () =>
    runClient(LIVE_URL, async (client) => {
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
    ...record("prisma7-raw-admin-shutdown", arrival(caught), liveError),
    note: "$queryRawUnsafe('select pg_sleep(8)') on a max:1 adapter-pg pool; the backend pid is read on that single connection first, then pg_terminate_backend'd from a control connection"
  })
}

// 5. users.findMany() blocked by a lock, terminated: P2039, kind postgres, code 57P01.
{
  const caught = await guarded("prisma7-model-admin-shutdown", 60_000, async () =>
    runClient(LIVE_URL, async (client) => {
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
    ...record("prisma7-model-admin-shutdown", arrival(caught), liveError),
    note: "users.findMany() blocked by a control-connection `lock table users in access exclusive mode`, then the same pooled connection's backend is pg_terminate_backend'd - P2039, kind postgres"
  })
}

const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null
const doc = {
  ...previous,
  capturedAt: new Date().toISOString(),
  phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), "prisma7-connection"])],
  prisma7: { prisma: "7.10.1", "@prisma/client": "7.10.1", "@prisma/adapter-pg": "7.10.1", pg: "8.23.1" }
}
const byKey = new Map((doc.scenarios ?? []).map((s) => [`${s.id}::${s.driver}`, s]))
for (const entry of entries) byKey.set(`${entry.id}::${entry.driver}`, entry)
doc.scenarios = [...byKey.values()]

const json = `${JSON.stringify(doc, null, 2)}\n`
writeFileSync(outPath, json)
console.log(JSON.stringify(entries, null, 2))
process.exit(0)
