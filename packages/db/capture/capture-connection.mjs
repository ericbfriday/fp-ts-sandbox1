// The pg/node connection-shape probe (#120): gives the hand-transcribed pg/postgres-js/node
// connection-failure fixtures (#88/#99, captured 2026-11-17/19 on a Linux host - the entries
// carried errno -111/-104/-110 and the address 10.0.0.5:5432) their harness entries in the
// SAME evidence document, and the one server-sent 08P01 a DRIVER delivers (the Bind
// parameter-count mismatch, a client bug). Six scenarios, ids `connect-*`/`bind-*`/
// `fetch-refused`:
// - `connect-dns-not-found` (pg): a pg connect to `db.invalid` (RFC 2606 reserved TLD), which
//   must NOT resolve - the probe first asserts a raw `dns.lookup` answers ENOTFOUND, since a
//   NXDOMAIN-hijacking resolver would silently turn the scenario into a connect. pg hands the
//   socket error through unchanged, like it does for a refused connect.
// - `connect-backlog-reset` (pg): a listener that never accepts, its accept backlog saturated
//   first, so the kernel resets the connects that overflow it (measured 2026-12-16 with a
//   backlog-5 listener whose event loop never accepts: the first connects completed their
//   handshake, the excess answered ECONNRESET within milliseconds). A child process holds the
//   listener with a busy loop (`fork`, the design of the standalone backlog probe); the probe
//   saturates the queue with raw connects and KEEPS the handshaked ones open (they hold the
//   queue slots), requires resets to be streaming right before the pg connect, and records
//   what a pg caller catches - an ECONNRESET at connect, the shape the `socketReset`
//   transcription stood for. The kernel is not uniform about it: at backlog 5 it completed 5
//   to 18 handshakes before the resets began, and then answered pg's own connect two ways.
// - `connect-backlog-epipe` (pg): the same provocation in a round where the kernel LET pg's
//   connect through after the resets - the handshake completes and pg fails on its first
//   write (`write EPIPE`, syscall write), a socket code no mapper reads. Each scenario repeats
//   the provocation, a fresh listener each time, until pg's connect fails ITS way (the reset
//   in 8 of 12 measured attempts, the let-through in the other 4), and refuses to record when
//   none of its rounds does.
// - `fetch-refused` (node): `fetch("http://127.0.0.1:55434/")` - Node 24 throws
//   `TypeError("fetch failed")` whose `cause` is the socket error; the probe asserts the port
//   refuses a raw connect first (a foreign listener would turn it into a request).
// - `bind-parameter-count-08P01` (pg): `client.query({ text: "select $1::int as x",
//   values: [1, 2] })` against the LIVE server - pg parses the unnamed statement (the server
//   counts the `$n`: one) and binds both values, and PostgreSQL answers 08P01
//   protocol_violation. The only scenario that needs the server; the others run dark. If the
//   connect fails, the probe prints why and exits WITHOUT recording.
// - `connect-syns-dropped` (pg): a pg connect to 192.0.2.1:5432 (TEST-NET-1, RFC 5737) with NO
//   connect timeout - this machine's network silently drops those SYNs, the socket connect
//   retransmits, and Node raises ETIMEDOUT after ~75 s (measured; the probe first asserts the
//   address is still DARK, a raw `net.connect` neither answers nor errors for ~1.5 s, exactly
//   like capture-prisma-connection.mjs). This scenario runs LAST: it dominates the probe's
//   wall-clock. A guard that fires refuses to record (see the end of main), and a machine that
//   SLEEPS inside those 75 s makes this one fire: on wake the overdue timer runs before the
//   pending socket error. Measured 2026-12-16: three runs on a lid-closed laptop that fell
//   asleep every few minutes hit the guard, and the same machine awake for the whole run
//   raised ETIMEDOUT after 75 s. Run it on a machine that stays awake.
// Sibling of capture-prisma-connection.mjs (same record/arrival conventions, same evidence
// document, entries keyed `<id>::<driver>`); its own script so the phase name says what it
// provoked (`connection-shapes` in `phasesSoFar`). Every address/port/hostname is fixed, so
// reruns on a machine that stays awake produce byte-identical entries; wall-clock durations
// and the backlog attempt counts go to stderr, never into the entries.
//
//   node --conditions=@friday-friday/source capture-connection.mjs --out captured-<date>.json
//
// Run with the committed document at --out; the server must be up for the Bind scenario
// (capture.mjs's queries phase creates the schema; nothing here needs the `users` table, a
// healthy server is enough). Not part of CI: it needs the TEST-NET-1 network behavior (a SYN
// drop toward 192.0.2.1) and saturates a listener's accept queue.
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { fork } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import net from "node:net"
import dns from "node:dns"
import { Client as PgClient } from "pg"
import { mapDbError, mapPgError } from "../src/index.ts"
import { DATABASE, HOST, PASSWORD, PORT, USER } from "./lib/drivers.mjs"
import { describeError, describeMapped } from "./lib/serialize.mjs"

const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(`--${name}`)
  return index !== -1 ? argv[index + 1] : undefined
}
const outPath = flag("out") ?? "captured-2026-12-15.json"

const DNS_HOST = "db.invalid"
const DARK_ADDRESS = "192.0.2.1" // TEST-NET-1 (RFC 5737): SYNs silently dropped on this network
const DARK_PORT = 5432
const BACKLOG_PORT = 55440 // free on the capture machine; the child listener holds it
const BACKLOG = 5
const REFUSED_PORT = 55434 // the queries phase's listener-less port; nothing listens here

// The forked child (see the backlog scenario below): hold the listener and BLOCK this
// process's event loop, so nothing is ever accepted and the queue overflows. The busy loop
// carries its own deadline, so a crashed parent cannot leave an orphaned listener behind:
// after 60 s it exits instead of ever accepting.
if (argv[0] === "backlog-child") {
  const start = Date.now()
  const server = net.createServer(() => {})
  server.listen({ port: Number(argv[1]), host: "127.0.0.1", backlog: Number(argv[2]) }, () => {
    process.send({ listening: true })
    while (Date.now() - start < 60_000) {
      // busy loop - the listener never accepts
    }
    process.exit(1)
  })
} else {
  await main()
}

async function main() {
  const pgOptions = { host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  /** Run one probe. A hang becomes a harness-timeout, which the document step refuses to write. */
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

  const record = (id, driver, arrived, liveError) => ({
    id,
    driver,
    arrived,
    mapPgError: liveError !== null ? describeMapped(mapPgError(liveError), liveError) : null,
    mapDbError: liveError !== null ? describeMapped(mapDbError(liveError), liveError) : null
  })

  const arrival = (caught) =>
    caught === undefined
      ? { kind: "harness-timeout" }
      : caught === null
        ? { kind: "no-error" }
        : { kind: "throw", error: describeError(caught) }

  // --- preconditions (not scenarios): each refuses to record what it cannot guarantee ------

  // 1. `db.invalid` must NOT resolve: an NXDOMAIN-hijacking resolver would silently turn the
  //    DNS scenario into a connect.
  {
    const looked = await dns.promises.lookup(DNS_HOST).then(
      (r) => `resolved ${JSON.stringify(r)}`,
      (e) => `${e.code} (${e.syscall})`
    )
    if (looked !== "ENOTFOUND (getaddrinfo)") {
      console.error(`[precondition] ${DNS_HOST} did not answer ENOTFOUND (${looked}) - refusing to record`)
      process.exit(1)
    }
  }

  // 2. 192.0.2.1:5432 must be DARK: a network that answers TEST-NET-1 would silently turn the
  //    SYN-drop scenario into a connect or a refused connect.
  {
    const darkness = await new Promise((resolve) => {
      const socket = net.connect(DARK_PORT, DARK_ADDRESS)
      const done = (what) => {
        socket.destroy()
        resolve(what)
      }
      socket.once("error", (e) => done(`answered ${e.code} (${e.syscall})`))
      socket.once("connect", () => done("connected"))
      setTimeout(() => done("still-pending"), 1_500).unref()
    })
    if (darkness !== "still-pending") {
      console.error(`[precondition] ${DARK_ADDRESS}:${DARK_PORT} was not dark after 1.5s (${darkness}) - refusing to record`)
      process.exit(1)
    }
  }

  // 3. 127.0.0.1:55434 must refuse a raw connect, so the fetch scenario cannot silently pass
  //    against a foreign listener.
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

  const entries = []

  // --- 1. connect-dns-not-found (pg) -------------------------------------------------------

  {
    const caught = await guarded("connect-dns-not-found/pg", 30_000, async () => {
      const client = new PgClient({ ...pgOptions, host: DNS_HOST, port: DARK_PORT, connectionTimeoutMillis: 8_000 })
      client.on("error", () => {}) // a socket error after connect() rejected must not crash the probe
      try {
        await client.connect()
        return null
      } catch (error) {
        return error
      } finally {
        await client.end().catch(() => {})
      }
    })
    const liveError = caught ?? null
    entries.push({
      ...record("connect-dns-not-found", "pg", arrival(caught), liveError),
      note: `a pg connect to ${DNS_HOST} (RFC 2606 reserved TLD), asserted NOT to resolve by a raw dns.lookup first - pg hands Node's getaddrinfo socket error through unchanged`
    })
  }

  // --- 2. connect-backlog-reset (pg), 2b. connect-backlog-epipe (pg) ----------------------

  // One never-accepting listener whose accept queue the probe saturates, then one pg connect
  // against it. The kernel is not uniform about the overflow (measured 2026-12-16, backlog 5):
  // it completed 5 to 18 handshakes before the resets began, and then answered pg's own connect
  // two ways - the connect RESET (`ECONNRESET`, syscall connect; 8 of 12 attempts) or let
  // THROUGH, the handshake completing and pg failing on its first write (`write EPIPE`,
  // syscall write; the other 4). Each scenario below repeats the provocation until pg's
  // connect fails ITS way.

  /**
   * One saturated listener and one pg connect against it. A fresh child each time: a
   * handshaked connect holds its accept-queue slot until the child exits, so one listener
   * cannot be re-saturated. Resolves `{ saturated: false }` when the queue never reached the
   * reset regime (reported on stderr), else `{ error }` - what pg threw, or null when pg
   * connected.
   */
  const saturateAndConnect = async () => {
    const child = fork(new URL(import.meta.url), ["backlog-child", String(BACKLOG_PORT), String(BACKLOG)])
    const held = []
    let handshakes = 0
    let resetStreak = 0
    try {
      await new Promise((resolve, reject) => {
        child.once("message", resolve)
        child.once("error", reject)
        setTimeout(() => reject(new Error(`child never listened on ${BACKLOG_PORT}`)), 5_000).unref()
      })
      // Saturate the never-accepting queue: handshaked connects are held OPEN (they hold the
      // queue slots), resets counted. Both must be seen, and a reset must be the LAST
      // outcome, so the reset regime is demonstrably active right before pg's connect.
      for (let attempt = 0; attempt < 80 && !(handshakes >= 5 && resetStreak >= 3); attempt++) {
        const outcome = await new Promise((resolve) => {
          const socket = net.connect(BACKLOG_PORT, "127.0.0.1")
          const done = (what) => resolve({ what, socket })
          socket.once("error", (e) => done(`reset-${e.code}`))
          socket.once("connect", () => done("handshake"))
          setTimeout(() => done("pending"), 1_500).unref()
        })
        if (outcome.what === "handshake") {
          handshakes += 1
          resetStreak = 0
          held.push(outcome.socket)
        } else if (outcome.what === "reset-ECONNRESET") {
          resetStreak += 1
          outcome.socket.destroy()
        } else {
          outcome.socket.destroy()
          console.error(`[precondition] a saturation connect neither handshaked nor reset (${outcome.what})`)
          return { saturated: false }
        }
      }
      if (!(handshakes >= 5 && resetStreak >= 3)) {
        console.error(`[precondition] backlog ${BACKLOG} never reached the reset regime (handshakes ${handshakes}, reset streak ${resetStreak})`)
        return { saturated: false }
      }
      const client = new PgClient({ ...pgOptions, port: BACKLOG_PORT, connectionTimeoutMillis: 6_000 })
      client.on("error", () => {})
      try {
        await client.connect()
        return { error: null }
      } catch (error) {
        return { error }
      } finally {
        await client.end().catch(() => {})
      }
    } finally {
      for (const socket of held) socket.destroy()
      // The listener must be GONE before the next round's child binds the same port.
      const exited = new Promise((resolve) => child.once("exit", resolve))
      child.kill()
      if (child.exitCode === null && child.signalCode === null) await exited
    }
  }

  /** Repeat `saturateAndConnect` until pg's connect fails the way `isTheShape` says. */
  const untilPgFailsLike = async (label, rounds, isTheShape) => {
    const others = []
    for (let round = 1; round <= rounds; round++) {
      const result = await saturateAndConnect()
      if (result.saturated === false) return result
      if (isTheShape(result.error)) {
        console.error(`[timing] ${label}: pg's connect failed that way on round ${round}`)
        return { error: result.error }
      }
      others.push(result.error === null ? "connected" : `${result.error.syscall ?? "?"} ${result.error.code ?? "?"}`)
    }
    console.error(
      `[precondition] ${label}: pg's connect did not fail that way in ${rounds} rounds (${others.join(", ")}) - refusing to record`
    )
    return { never: true }
  }

  /** A round that did not produce pg's error is a precondition failure: nothing is recorded. */
  const refuseUnlessError = (caught, why) => {
    if (caught === undefined || caught === null || !("error" in caught)) {
      console.error(`[precondition] ${why} - refusing to record`)
      process.exit(1)
    }
    return caught.error
  }

  {
    const caught = await guarded("connect-backlog-reset/pg", 30_000, () =>
      untilPgFailsLike("connect-backlog-reset/pg", 8, (error) => error?.code === "ECONNRESET" && error.syscall === "connect")
    )
    const error = refuseUnlessError(caught, "the backlog listener never reset an overflowing connect")
    entries.push({
      ...record("connect-backlog-reset", "pg", arrival(error), error),
      note: `a pg connect to 127.0.0.1:${BACKLOG_PORT}, a listener whose event loop never accepts (a forked child busy-loops) once its backlog ${BACKLOG} accept queue is saturated - the probe holds the handshaked connects open until resets stream, then connects; the kernel resets the overflow and pg throws the socket error unchanged`
    })
  }

  // --- 2b. connect-backlog-epipe (pg) -----------------------------------------------------

  {
    // Twice the rounds of the reset scenario: which way a round goes varies between runs (4 of
    // 12 let-throughs in one measured batch; rounds 1, 4 and 1 in three whole-probe runs).
    const caught = await guarded("connect-backlog-epipe/pg", 60_000, () =>
      untilPgFailsLike("connect-backlog-epipe/pg", 16, (error) => error?.code === "EPIPE" && error.syscall === "write")
    )
    const error = refuseUnlessError(caught, "the backlog listener never let pg's connect through to fail on its write")
    entries.push({
      ...record("connect-backlog-epipe", "pg", arrival(error), error),
      note: `a pg connect to 127.0.0.1:${BACKLOG_PORT}, the same saturated never-accepting listener as connect-backlog-reset, in a round where the kernel LET the connect through after the resets: the handshake completes and pg fails on its first write - write EPIPE, a socket code no mapper reads (mapPgError and mapDbError answer null); the let-through outcome of the same provocation, 4 of 12 attempts on 2026-12-16`
    })
  }

  // --- 3. fetch-refused (node) -------------------------------------------------------------

  {
    const caught = await guarded("fetch-refused/node", 15_000, async () => {
      try {
        await fetch(`http://127.0.0.1:${REFUSED_PORT}/`)
        return null
      } catch (error) {
        return error
      }
    })
    const liveError = caught ?? null
    entries.push({
      ...record("fetch-refused", "node", arrival(caught), liveError),
      note: `fetch("http://127.0.0.1:${REFUSED_PORT}/"), a port the probe asserts refuses a raw connect first - Node throws TypeError("fetch failed") with the socket error on cause`
    })
  }

  // --- 4. bind-parameter-count-08P01 (pg) - the one scenario that needs the live server ----

  {
    const caught = await guarded("bind-parameter-count-08P01/pg", 20_000, async () => {
      const client = new PgClient({ ...pgOptions, connectionTimeoutMillis: 8_000 })
      client.on("error", () => {})
      try {
        await client.connect()
      } catch (error) {
        console.error(`[precondition] the capture server did not accept a connection (${error.code ?? error.message}) - refusing to record`)
        return { serverDown: true }
      }
      try {
        // pg parses the UNNAMED statement (the server counts the $n: one) and binds both
        // values - PostgreSQL answers 08P01 protocol_violation, a client bug (pg does not
        // reconcile the values count against the text; read from pg 8.23.1's query.js prepare()).
        await client.query({ text: "select $1::int as x", values: [1, 2] })
        return { error: null }
      } catch (error) {
        return { error }
      } finally {
        await client.end().catch(() => {})
      }
    })
    if (caught !== undefined && caught !== null && !("error" in caught)) {
      process.exit(1)
    }
    const liveError = caught?.error ?? null
    entries.push({
      ...record("bind-parameter-count-08P01", "pg", arrival(caught === undefined ? undefined : caught.error), liveError),
      note: "a pg query whose Bind carries MORE parameters than the statement declares (text names $1, values [1, 2]) - pg parses the unnamed statement and binds both, and PostgreSQL answers 08P01 protocol_violation; a client bug, deliberately unmapped"
    })
  }

  // --- 5. connect-syns-dropped (pg) - LAST: ~75 s of SYN retransmits dominates the run -----

  {
    // The 150 s guard is twice what the kernel needs; a machine that SLEEPS inside the connect
    // runs this timer first on wake, and the guard then refuses to record (see the header).
    const caught = await guarded("connect-syns-dropped/pg", 150_000, async () => {
      const client = new PgClient({ ...pgOptions, host: DARK_ADDRESS, port: DARK_PORT })
      // NO connectionTimeoutMillis: the point is Node's own ETIMEDOUT, not pg's codeless
      // "timeout expired" (that shape is capture.mjs's connect-timeout entry).
      client.on("error", () => {})
      try {
        await client.connect()
        return null
      } catch (error) {
        return error
      } finally {
        await client.end().catch(() => {})
      }
    })
    const liveError = caught ?? null
    entries.push({
      ...record("connect-syns-dropped", "pg", arrival(caught), liveError),
      note: "a pg connect to 192.0.2.1:5432 (TEST-NET-1) with no connect timeout; the probe asserts the address is dark (a raw connect still pending after 1.5s) first - the SYNs are silently dropped on this machine's network, the socket connect retransmits, and Node raises ETIMEDOUT after ~75s (measured); pg throws the socket error unchanged"
    })
  }

  // --- document ----------------------------------------------------------------------------

  // No harness-timeout is ever written. Every scenario here has a bounded expected duration,
  // so a guard that fired means the machine slept or the network changed (the dropped-SYN
  // scenario's 150 s guard fires first on a machine that sleeps inside the connect - measured
  // 2026-12-16). Committed evidence is only ever replaced by a real capture.
  const guardedOut = entries.filter((entry) => entry.arrived.kind === "harness-timeout")
  if (guardedOut.length > 0) {
    console.error(
      `[precondition] a scenario hit its guard (${guardedOut.map((entry) => `${entry.id}::${entry.driver}`).join(", ")}) - the machine may have slept inside it; refusing to record`
    )
    process.exit(1)
  }

  const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null
  const doc = {
    ...previous,
    capturedAt: new Date().toISOString(),
    phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), "connection-shapes"])]
  }
  const byKey = new Map((doc.scenarios ?? []).map((s) => [`${s.id}::${s.driver}`, s]))
  for (const entry of entries) byKey.set(`${entry.id}::${entry.driver}`, entry)
  doc.scenarios = [...byKey.values()]

  const json = `${JSON.stringify(doc, null, 2)}\n`
  writeFileSync(outPath, json)
  console.log(JSON.stringify(entries, null, 2))
  // A harness-timeout can leave a socket open; the capture is DONE once the document is out.
  process.exit(0)
}
