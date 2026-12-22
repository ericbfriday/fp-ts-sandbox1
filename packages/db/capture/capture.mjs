/**
 * Driver-shape capture for `@friday-friday/db` (issue #120).
 *
 *   node --conditions=@friday-friday/source capture.mjs --phase <name> [--out captured.json] [--drivers pg,postgres-js]
 *
 * Provokes each scenario against the compose.yaml PostgreSQL 16 (NEVER started by this
 * script - the invoking shell does `compose up -d --wait`, and restarts it between the
 * phases that stop or crash the server), records exactly what arrived per driver, and
 * what `mapPgError` / `mapDbError` (imported LIVE from `../src/index.ts`, type stripping
 * on) return for the error object a caller would actually catch. Prints ONE JSON
 * document - the existing `--out` file is loaded and entries are upserted by
 * `<id>::<driver>`, so phases combine into one evidence file.
 *
 * Phases (in run order; the container must be up before each):
 *   queries        - schema + the integrity/42P01 regressions, dblink class-08 probes,
 *                    connect-refused, connect-timeout
 *   raw-protocol   - raw-socket 08P01 probes (their own process: the idle-waiting probe
 *                    stalls when they share a process with the driver scenarios - measured)
 *   admin-57p01    - pg_terminate_backend against each driver's sleeping session
 *   crash-57p02    - kill -SEGV a sibling backend while each driver's session sleeps
 *                    (+ the 57P03 connect race during the first crash recovery)
 *   shutdown-57p03 - SIGTERM (smart shutdown) the postmaster behind a held backend;
 *                    leaves the container draining to a stop
 *   killed-idle    - SIGQUIT (immediate shutdown) the postmaster under an idle
 *                    connection, then query; one driver per invocation, leaves the
 *                    container stopped
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import net from "node:net"
import { Client as PgClient, Pool as PgPool } from "pg"
import postgres from "postgres"
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres"
import { drizzle as drizzlePostgresJs } from "drizzle-orm/postgres-js"
import { sql as drizzleSql } from "drizzle-orm"
import { mapDbError, mapPgError } from "../src/index.ts"
import { DATABASE, DRIVERS, HOST, PASSWORD, PORT, USER, versions, withDriver } from "./lib/drivers.mjs"
import { describeError, describeMapped } from "./lib/serialize.mjs"
import { CONTAINER, backendPid, execInContainer, holdBackend, killInContainer, raceConnectError, waitHealthy, withControl } from "./lib/server.mjs"
import {
  probeInvalidMessageType,
  probeStartupBadLength,
  probeStartupHugeLength,
  probeStartupNegotiatedMinor,
  probeStartupUnsupportedProtocol
} from "./lib/rawsocket.mjs"

const pgOptions = { host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE }

// --- CLI --------------------------------------------------------------------------

const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(`--${name}`)
  return index !== -1 ? argv[index + 1] : undefined
}
const phase = flag("phase")
const outPath = flag("out") ?? "captured-2026-12-15.json"
const driverFilter = flag("drivers")?.split(",") ?? DRIVERS
if (phase === undefined) {
  console.error("usage: node capture.mjs --phase <queries|admin-57p01|crash-57p02|shutdown-57p03|killed-idle> [--out f.json] [--drivers pg,postgres-js]")
  process.exit(1)
}

// --- recording --------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Sentinel a hung probe's race resolves to - never a plain object (probes carry their own `timedOut`). */
const HARNESS_TIMEOUT = Symbol("harness-timeout")

/** Run one probe; a hang becomes `undefined` (recorded as a harness-timeout), never a stuck capture. */
const guarded = async (label, timeoutMs, run) => {
  const result = await Promise.race([run(), sleep(timeoutMs).then(() => HARNESS_TIMEOUT)])
  if (result === HARNESS_TIMEOUT) {
    console.error(`[harness-timeout] ${label} after ${timeoutMs}ms`)
    return undefined
  }
  return result
}

const record = (id, driver, arrived, liveError) => ({
  id,
  driver,
  arrived,
  mapPgError: liveError !== null ? describeMapped(mapPgError(liveError), liveError) : null,
  mapDbError: liveError !== null ? describeMapped(mapDbError(liveError), liveError) : null
})

const arrivalOf = (liveError, notices = []) =>
  liveError === null ? { kind: "no-error", notices } : { kind: "throw", error: describeError(liveError), notices }

// A connect race that reached its deadline saw no server FATAL: that is a harness-timeout,
// never the "no-error" of a probe that ran and threw nothing.
const recordRace = (id, driver, race) =>
  race.kind === "harness-timeout"
    ? record(id, driver, { kind: "harness-timeout" }, null)
    : record(id, driver, arrivalOf(race.error ?? null), race.error ?? null)

// --- schema -----------------------------------------------------------------------

const ensureSchema = async () =>
  withControl(async (q) => {
    await q("create table if not exists users (id serial primary key, email text not null unique)")
    await q("create table if not exists posts (id serial primary key, user_id integer not null references users(id), title text not null)")
    await q(`do $$ begin
      if not exists (select 1 from pg_type where typname = 'email_domain') then
        create domain email_domain as text not null;
      end if;
    end $$`)
    await q("create table if not exists domain_table (id serial primary key, email email_domain)")
    await q("create extension if not exists dblink")
    await q("insert into users (email) values ('a@example.com') on conflict do nothing")
  })

// --- phase: queries ----------------------------------------------------------------

const QUERY_SCENARIOS = [
  {
    id: "unique-23505",
    text: "insert into users (email) values ($1)",
    params: ["a@example.com"],
    drizzleText: "insert into users (email) values ('a@example.com')"
  },
  {
    id: "fk-23503",
    text: "insert into posts (user_id, title) values ($1, $2)",
    params: [42, "capture-fk-probe"],
    drizzleText: "insert into posts (user_id, title) values (42, 'capture-fk-probe')"
  },
  {
    id: "notnull-23502-column",
    text: "insert into posts (user_id) values ($1)",
    params: [1],
    drizzleText: "insert into posts (user_id) values (1)"
  },
  {
    id: "notnull-23502-domain",
    text: "insert into domain_table (email) values ($1)",
    params: [null],
    drizzleText: "insert into domain_table (email) values (null)"
  },
  { id: "undefined-table-42P01", text: "select * from nope", params: [], drizzleText: "select * from nope" }
]

/** Runs the query and returns what a CALLER catches (drizzle: its wrapper), or null. */
const caughtFromQuery = async (driver, scenario, notices) => {
  try {
    await withDriver(driver, notices, async (q) => {
      if (driver.startsWith("drizzle")) await q(scenario.drizzleText)
      else await q(scenario.text, scenario.params)
    })
    return null
  } catch (error) {
    return error
  }
}

// dblink runs INSIDE the server, so its outbound targets are in-container addresses:
// the live server is the unix socket / port 5432 there (55432 is the host-side mapping,
// which inside the container is a dead port - the first probes measured exactly that).
// pg is the baseline driver; postgres-js runs the two scenarios whose SQL carries no
// password (its errors carry the query text, and the evidence file must hold none).
const DBLINK_PG_SCENARIOS = [
  {
    id: "dblink-connect-dead-port",
    steps: ["select dblink_connect('host=127.0.0.1 port=55434')"]
  },
  {
    id: "dblink-connstr-not-a-connection-name",
    steps: ["select * from dblink('nope_conn', 'select 1') as t(x int)"]
  },
  {
    id: "dblink-undefined-named-connection",
    steps: [
      "select dblink_connect('probe_conn', 'host=/var/run/postgresql dbname=capture user=postgres')",
      "select dblink_disconnect('probe_conn')",
      "select * from dblink('probe_conn', 'select 1') as t(x int)"
    ]
  },
  {
    id: "dblink-disconnect-never-registered",
    steps: ["select dblink_disconnect('never_registered_conn')"]
  },
  {
    id: "dblink-connect-no-such-database",
    steps: ["select dblink_connect('host=/var/run/postgresql dbname=nope user=postgres')"]
  },
  {
    // 127.0.0.1 is TRUST in the image's pg_hba.conf, so a wrong password only bites from
    // a scram address - dblink connects from the container's own eth0 IP, whose address
    // replaces __CONTAINER_IP__ at run time.
    id: "dblink-connect-bad-password",
    steps: ["select dblink_connect('host=__CONTAINER_IP__ port=5432 dbname=capture user=postgres password=deliberately-wrong')"]
  },
  {
    id: "dblink-exec-dead-port",
    steps: ["select dblink_exec('host=127.0.0.1 port=55434', 'select 1')"]
  }
]

const DBLINK_POSTGRESJS_SCENARIOS = [DBLINK_PG_SCENARIOS[0], DBLINK_PG_SCENARIOS[2]]

/** Rebuild a pg-DatabaseError-like live object from raw ErrorResponse fields (raw-socket probes). */
const liveFromWireFields = (fields) =>
  Object.assign(new Error(fields.M ?? "server ErrorResponse"), {
    name: "error",
    severity: fields.S,
    code: fields.C,
    ...Object.fromEntries(Object.entries(fields).filter(([k]) => k !== "M" && k !== "S" && k !== "C"))
  })

const phaseQueries = async () => {
  const entries = []
  await ensureSchema()
  for (const scenario of QUERY_SCENARIOS) {
    for (const driver of driverFilter) {
      const notices = []
      const caught = await guarded(`${scenario.id}/${driver}`, 20_000, () => caughtFromQuery(driver, scenario, notices))
      if (caught === undefined) entries.push(record(scenario.id, driver, { kind: "harness-timeout" }, null))
      else entries.push(record(scenario.id, driver, arrivalOf(caught, notices), caught))
    }
  }
  for (const scenario of DBLINK_PG_SCENARIOS) {
    const notices = []
    const caught = await guarded(`${scenario.id}/pg`, 20_000, async () => {
      const containerIp = (await execInContainer(["/bin/sh", "-c", "hostname -i"])).trim().split(/\s+/)[0]
      const steps = scenario.steps.map((step) => step.replace("__CONTAINER_IP__", containerIp))
      try {
        await withControl(async (q) => {
          let result = null
          for (const step of steps) result = await q(step)
          return result
        })
        return null
      } catch (error) {
        return error
      }
    })
    if (caught === undefined) entries.push(record(scenario.id, "pg", { kind: "harness-timeout" }, null))
    else entries.push(record(scenario.id, "pg", arrivalOf(caught, notices), caught))
  }
  for (const scenario of DBLINK_POSTGRESJS_SCENARIOS) {
    const notices = []
    const caught = await guarded(`${scenario.id}/postgres-js`, 20_000, async () => {
      const sql = postgres({ ...pgOptions, max: 1, connect_timeout: 5 })
      try {
        for (const step of scenario.steps) await sql.unsafe(step)
        return null
      } catch (error) {
        return error
      } finally {
        await sql.end({ timeout: 2 }).catch(() => {})
      }
    })
    if (caught === undefined) entries.push(record(scenario.id, "postgres-js", { kind: "harness-timeout" }, null))
    else entries.push(record(scenario.id, "postgres-js", arrivalOf(caught, notices), caught))
  }

  // connect-refused: 55434 has no listener (55432 is the container, 55433 the timeout listener).
  // A query queued with NO explicit connect() never settles when pg's implicit connect fails
  // (measured, pg 8.23.1: still pending 4 s after the ECONNREFUSED; with an explicit connect()
  // both reject at once). pg is provoked through connect(), and drizzle-pg runs over a Pool
  // the way drizzle's docs prescribe.
  const REFUSED_PORT = 55434
  for (const driver of driverFilter) {
    const notices = []
    const caught = await guarded(`connect-refused/${driver}`, 15_000, async () => {
      if (driver === "pg") {
        const client = new PgClient({ ...pgOptions, port: REFUSED_PORT, connectionTimeoutMillis: 3_000 })
        try {
          await client.connect()
          return null
        } catch (error) {
          return error
        } finally {
          await client.end().catch(() => {})
        }
      }
      if (driver === "drizzle-pg") {
        const pool = new PgPool({ ...pgOptions, port: REFUSED_PORT, connectionTimeoutMillis: 3_000, max: 1 })
        const db = drizzlePg(pool)
        try {
          await db.execute(drizzleSql.raw("select 1"))
          return null
        } catch (error) {
          return error
        } finally {
          await pool.end().catch(() => {})
        }
      }
      const sql = postgres({ ...pgOptions, port: REFUSED_PORT, max: 1, connect_timeout: 3 })
      const db = driver === "drizzle-postgres-js" ? drizzlePostgresJs(sql) : null
      try {
        if (db) await db.execute(drizzleSql.raw("select 1"))
        else await sql`select 1`
        return null
      } catch (error) {
        return error
      } finally {
        await sql.end({ timeout: 2 }).catch(() => {})
      }
    })
    if (caught === undefined) entries.push(record("connect-refused", driver, { kind: "harness-timeout" }, null))
    else entries.push(record("connect-refused", driver, arrivalOf(caught, notices), caught))
  }

  // connect-timeout: a listener that accepts and NEVER answers (that is exactly what it does)
  const silent = net.createServer((socket) => {
    socket.on("error", () => {}) // the probes eventually hang up; nothing to do
  })
  await new Promise((resolve) => silent.listen(55433, HOST, resolve))
  try {
    const TIMEOUT_SCENARIOS = [
      {
        driver: "pg",
        run: async () => {
          const client = new PgClient({ ...pgOptions, port: 55433, connectionTimeoutMillis: 1_500 })
          try {
            await client.connect()
            return null
          } catch (error) {
            return error
          } finally {
            await client.end().catch(() => {})
          }
        }
      },
      {
        driver: "postgres-js",
        run: async () => {
          const sql = postgres({ ...pgOptions, port: 55433, max: 1, connect_timeout: 1 })
          try {
            await sql`select 1`
            return null
          } catch (error) {
            return error
          } finally {
            await sql.end({ timeout: 2 }).catch(() => {})
          }
        }
      },
      {
        driver: "drizzle-pg",
        run: async () => {
          const pool = new PgPool({ ...pgOptions, port: 55433, connectionTimeoutMillis: 1_500, max: 1 })
          const db = drizzlePg(pool)
          try {
            await db.execute(drizzleSql.raw("select 1"))
            return null
          } catch (error) {
            return error
          } finally {
            await pool.end().catch(() => {})
          }
        }
      }
    ]
    for (const { driver, run } of TIMEOUT_SCENARIOS) {
      const notices = []
      const caught = await guarded(`connect-timeout/${driver}`, 15_000, run)
      if (caught === undefined) entries.push(record("connect-timeout", driver, { kind: "harness-timeout" }, null))
      else entries.push(record("connect-timeout", driver, arrivalOf(caught, notices), caught))
    }
  } finally {
    silent.close()
  }
  return entries
}

// --- phase: raw-protocol ---------------------------------------------------------------
// Raw-socket 08P01 probes: no driver involved, the harness IS the client. Their own phase
// (fresh process) because measured: the one probe that WAITS on an idle connection
// (unknown-minor negotiation) stalls when run after the driver scenarios in one process,
// and behaves exactly like standalone in a fresh one.

const phaseRawProtocol = async () => {
  const entries = []
  const rawProbes = [
    { id: "protocol-08P01-startup-bad-length", probe: probeStartupBadLength },
    { id: "protocol-08P01-startup-huge-length", probe: probeStartupHugeLength },
    { id: "protocol-08P01-startup-unsupported-protocol", probe: probeStartupUnsupportedProtocol },
    { id: "protocol-startup-unknown-minor-negotiated", probe: probeStartupNegotiatedMinor },
    { id: "protocol-invalid-message-type-after-startup", probe: probeInvalidMessageType }
  ]
  for (const { id, probe } of rawProbes) {
    let outcome = await guarded(id, 12_000, () => probe(HOST, PORT))
    if (outcome === undefined) {
      // one retry - a raw connect can transiently stall after hundreds of driver sockets
      await sleep(1_000)
      outcome = await guarded(`${id}-retry`, 12_000, () => probe(HOST, PORT))
    }
    if (outcome === undefined) {
      entries.push(record(id, "raw-tcp", { kind: "harness-timeout" }, null))
      continue
    }
    const errorFields = outcome.messages.find((m) => m.type === "E")?.fields
    if (errorFields !== undefined && (errorFields.S === "FATAL" || errorFields.S === "ERROR")) {
      const live = liveFromWireFields(errorFields)
      entries.push({
        ...record(id, "raw-tcp", { kind: "raw-server-response", response: outcome }, live),
        note: "mappers ran on a DatabaseError-like object rebuilt from the parsed ErrorResponse; a driver never delivers this shape to a caller - it is the broken client's socket that gets closed"
      })
    } else {
      entries.push(record(id, "raw-tcp", { kind: outcome.responded ? "raw-server-response" : "raw-close", response: outcome }, null))
    }
  }
  return entries
}

// --- phase: admin-57p01 --------------------------------------------------------------

/** The backend pid behind `raw` - a pg Client (`.query`) or a postgres-js sql (`.unsafe`). */
const pidOf = async (raw) => {
  if (typeof raw.unsafe === "function") return (await raw.unsafe("select pg_backend_pid() as pid"))[0].pid
  return (await raw.query("select pg_backend_pid() as pid")).rows[0].pid
}

const phaseAdmin = async () => {
  const entries = []
  for (const driver of driverFilter) {
    const notices = []
    const caught = await guarded(`57P01/${driver}`, 30_000, async () => {
      let liveError = null
      await withDriver(driver, notices, async (q, raw) => {
        const pid = await pidOf(raw)
        // the handler attaches at CREATION: the 57P01 can land while the terminate call
        // below is still awaited, and a promise whose catch comes later is an unhandled
        // rejection (measured: it crashed the harness)
        const sleepOutcome = q("select pg_sleep(6)").catch((error) => error)
        await sleep(800)
        await withControl((q) => q("select pg_terminate_backend($1)", [pid]))
        liveError = await sleepOutcome
      })
      return liveError
    })
    if (caught === undefined) entries.push(record("admin-shutdown-57P01", driver, { kind: "harness-timeout" }, null))
    else entries.push(record("admin-shutdown-57P01", driver, arrivalOf(caught, notices), caught))
  }
  return entries
}

// --- phase: crash-57p02 --------------------------------------------------------------

const phaseCrash = async () => {
  const entries = []
  let raced57P03 = false
  for (const driver of driverFilter) {
    const notices = []
    await waitHealthy(90_000)
    const caught = await guarded(`57P02/${driver}`, 60_000, async () => {
      let liveError = null
      await withDriver(driver, notices, async (q, raw) => {
        await pidOf(raw) // connection warm before the crash
        // catch attached at creation: the crash lands while the podman exec below runs
        const sleepOutcome = q("select pg_sleep(15)").catch((error) => error)
        await sleep(1000)
        // the victim: a separate backend of the harness itself, never the sleeper
        const victim = new PgClient({ ...pgOptions, connectionTimeoutMillis: 10_000 })
        victim.on("error", () => {}) // its backend SEGVs - the socket error must not crash the harness
        await victim.connect()
        const victimPid = await backendPid(victim)
        // the 57P03 races start BEFORE the kill: recovery on tmpfs is quick, and a race
        // launched after the kill measured as already-healthy (connected-fine) on 16.16
        if (!raced57P03) {
          raced57P03 = true
          const pgRaceP = raceConnectError("pg", 12_000)
          const jsRaceP = raceConnectError("postgres-js", 12_000)
          await killInContainer("SEGV", victimPid)
          const [pgRace, jsRace] = await Promise.all([pgRaceP, jsRaceP])
          entries.push(recordRace("cannot-connect-recovery-57P03", "pg", pgRace))
          entries.push(recordRace("cannot-connect-recovery-57P03", "postgres-js", jsRace))
        } else {
          await killInContainer("SEGV", victimPid)
        }
        liveError = await sleepOutcome
        await victim.end().catch(() => {})
      })
      return liveError
    })
    if (caught === undefined) entries.push(record("crash-57P02", driver, { kind: "harness-timeout" }, null))
    else entries.push(record("crash-57P02", driver, arrivalOf(caught, notices), caught))
  }
  return entries
}

// --- phase: shutdown-57p03 ------------------------------------------------------------

const phaseShutdown = async () => {
  await waitHealthy(90_000) // the crash phase may have left recovery finishing
  const comm = await execInContainer(["/bin/sh", "-c", "cat /proc/1/comm"]).then((s) => s.trim())
  if (comm !== "postgres") throw new Error(`pid 1 of ${CONTAINER} is "${comm}", not the postmaster - refusing to signal`)
  // hold a backend so smart shutdown has to wait for it: a ~25 s window of 57P03 refusals
  await holdBackend(25)
  await killInContainer("TERM", 1)
  const [pgRace, jsRace] = await Promise.all([raceConnectError("pg", 12_000), raceConnectError("postgres-js", 12_000)])
  return [
    recordRace("cannot-connect-shutdown-57P03", "pg", pgRace),
    recordRace("cannot-connect-shutdown-57P03", "postgres-js", jsRace)
  ]
}

// --- phase: killed-idle ----------------------------------------------------------------

const phaseKilledIdle = async () => {
  const entries = []
  await waitHealthy(90_000) // the invoking shell restarted the container after shutdown-57p03
  const comm = await execInContainer(["/bin/sh", "-c", "cat /proc/1/comm"]).then((s) => s.trim())
  if (comm !== "postgres") throw new Error(`pid 1 of ${CONTAINER} is "${comm}", not the postmaster - refusing to signal`)
  for (const driver of driverFilter) {
    const notices = []
    const caught = await guarded(`killed-idle/${driver}`, 30_000, async () => {
      let liveError = null
      await withDriver(driver, notices, async (q) => {
        await q("select 1") // the connection is live and then idle
        await killInContainer("QUIT", 1) // immediate shutdown: backends die, container stops
        await sleep(1500)
        try {
          await q("select 1")
        } catch (error) {
          liveError = error
        }
      })
      return liveError
    })
    if (caught === undefined) entries.push(record("server-killed-idle-then-query", driver, { kind: "harness-timeout" }, null))
    else entries.push(record("server-killed-idle-then-query", driver, arrivalOf(caught, notices), caught))
  }
  return entries
}

// --- main -------------------------------------------------------------------------------

const PHASES = {
  queries: phaseQueries,
  "raw-protocol": phaseRawProtocol,
  "admin-57p01": phaseAdmin,
  "crash-57p02": phaseCrash,
  "shutdown-57p03": phaseShutdown,
  "killed-idle": phaseKilledIdle
}

const run = PHASES[phase]
if (run === undefined) {
  console.error(`unknown phase: ${phase}`)
  process.exit(1)
}

const loadDoc = () => {
  if (!existsSync(outPath)) return null
  try {
    return JSON.parse(readFileSync(outPath, "utf8"))
  } catch {
    return null
  }
}

const previous = loadDoc()
const serverVersion = await withControl((q) => q("select version()"))
  .then((r) => r.rows[0].version)
  .catch(() => previous?.postgres?.version ?? "unknown (server down at write time)")

const doc = {
  harness: "packages/db/capture capture.mjs (issue #120)",
  capturedAt: new Date().toISOString(),
  phase: phase,
  phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), phase])],
  postgres: {
    version: serverVersion,
    image: "docker.io/library/postgres:16@sha256:ce81150802644ddfac1db4da9e63be6f2a3818aa6ee98a7a28838aeea65dc37a",
    arm64Manifest: "sha256:d0205a117858d3e6cb6b6a47fa4803c92cf14c393efd26dffb5d4f989ddd968c",
    host: HOST,
    port: PORT
  },
  node: process.version,
  mappers: "mapPgError/mapDbError imported live from ../src/index.ts (node --conditions=@friday-friday/source, plain Node 24 type stripping)",
  drivers: versions(),
  // capture-prisma.mjs and the capture-prisma7-*.mjs siblings write these blocks into the same
  // document. This script rebuilds the document, so a phase of it that runs after the probes
  // (the README's order) must carry the blocks over; without these lines the phases silently
  // dropped them (measured 2026-12-16: a rerun of the queries phase on the committed document
  // kept `prisma` but dropped `prisma7`).
  ...(previous?.prisma === undefined ? {} : { prisma: previous.prisma }),
  ...(previous?.prisma7 === undefined ? {} : { prisma7: previous.prisma7 }),
  scenarios: [...(previous?.scenarios ?? [])]
}

const entries = await run()
const key = (entry) => `${entry.id}::${entry.driver}`
const byKey = new Map(doc.scenarios.map((s) => [key(s), s]))
for (const entry of entries) byKey.set(key(entry), entry)
doc.scenarios = [...byKey.values()]

const json = `${JSON.stringify(doc, null, 2)}\n`
writeFileSync(outPath, json)
console.log(json)
// A harness-timeout can leave a raced scenario's driver socket open (pg's queued-query
// quirk, drizzle wrappers waiting on it); the capture is DONE once the document is out,
// so exit instead of letting those handles keep the process alive.
process.exit(0)
