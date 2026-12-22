// The Prisma P1002 probe (#120, time-boxed): Prisma needs a generated client, so it is
// pinned and generated ONLY here. Target: PrismaClientInitializationError errorCode
// "P1002" (reached the server, but timed out) - #99 measured P1001 from a silent server.
//
//   prisma generate                                        # once, after pnpm install
//   CAPTURE_DATABASE_URL=... node capture-prisma.mjs --out captured-2026-12-15.json
//
// It writes/merges into the same evidence document as capture.mjs.
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import net from "node:net"
import { PrismaClient } from "@prisma/client"
import { mapDbError, mapPrismaError } from "../src/index.ts"
import { describeError, describeMapped } from "./lib/serialize.mjs"

const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(`--${name}`)
  return index !== -1 ? argv[index + 1] : undefined
}
const outPath = flag("out") ?? "captured-2026-12-15.json"

const BASE = "postgresql://postgres:fp-db-capture-throwaway-not-a-secret@"
const LIVE_URL = `${BASE}127.0.0.1:55432/capture`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A listener that accepts and NEVER answers (and one that accepts, then resets). */
const silentListener = (port, mode) =>
  new Promise((resolve) => {
    const server = net.createServer((socket) => {
      if (mode === "reset") socket.resetAndDestroy?.()
      // "silent": hold the socket open, answer nothing
      socket.on("error", () => {})
    })
    server.listen(port, "127.0.0.1", () => resolve(server))
  })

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

const silentPort = 55435
const silent = await silentListener(silentPort, "silent")
const entries = []

try {
  // control: the engine does connect and query against the live server
  {
    const caught = await guarded("prisma6-live-query", 30_000, async () =>
      runClient(LIVE_URL, (client) => client.users.findFirst())
    )
    const liveError = caught ?? null
    entries.push(
      record(
        "prisma6-live-query",
        caught === undefined
          ? { kind: "harness-timeout" }
          : caught === null
            ? { kind: "no-error", note: "control: the engine connects and queries fine" }
            : { kind: "throw", error: describeError(caught) },
        liveError
      )
    )
  }

  // the P1002 attempts: reached (TCP accept) but never answered, with connect_timeout set
  const SILENT_URL = `${BASE}127.0.0.1:${silentPort}/capture?connect_timeout=2&pool_timeout=5&socket_timeout=2`
  for (const [id, action] of [
    ["prisma6-reached-silent-query", (client) => client.users.findFirst()],
    ["prisma6-reached-silent-connect", (client) => client.$connect()]
  ]) {
    const caught = await guarded(id, 60_000, () => runClient(SILENT_URL, action))
    const liveError = caught ?? null
    entries.push(
      record(
        id,
        caught === undefined
          ? { kind: "harness-timeout" }
          : caught === null
            ? { kind: "no-error" }
            : { kind: "throw", error: describeError(caught) },
        liveError
      )
    )
  }

  // non-routable address with connect_timeout - #99 measured P1008 on Prisma 7. The scenario
  // id keeps its syns-dropped name as an evidence key, but 10.255.255.1 answers EHOSTUNREACH
  // on this network (measured 2026-12-15/16: EHOSTUNREACH in 0.46 to 3.5 s), so the entry holds
  // Prisma 6's P1001 answer to a refused route, not a SYN drop - truly dropped SYNs are
  // capture-prisma-connection.mjs's prisma6-timed-out-* scenarios (TEST-NET-1, 2026-12-16)
  {
    const caught = await guarded("prisma6-syns-dropped", 60_000, async () =>
      runClient(`${BASE}10.255.255.1:5432/capture?connect_timeout=2`, (client) => client.users.findFirst())
    )
    const liveError = caught ?? null
    entries.push(
      record(
        "prisma6-syns-dropped",
        caught === undefined
          ? { kind: "harness-timeout" }
          : caught === null
            ? { kind: "no-error" }
            : { kind: "throw", error: describeError(caught) },
        liveError
      )
    )
  }

  // accept, then reset: #99 measured P1017 on Prisma 7
  const resetter = await silentListener(55436, "reset")
  try {
    {
      const caught = await guarded("prisma6-accept-then-reset", 60_000, async () =>
        runClient(`${BASE}127.0.0.1:55436/capture?connect_timeout=2`, (client) => client.users.findFirst())
      )
      const liveError = caught ?? null
      entries.push(
        record(
          "prisma6-accept-then-reset",
          caught === undefined
            ? { kind: "harness-timeout" }
            : caught === null
              ? { kind: "no-error" }
              : { kind: "throw", error: describeError(caught) },
          liveError
        )
      )
    }
  } finally {
    resetter.close()
  }
} finally {
  silent.close()
}

const previous = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : null
const doc = {
  ...previous,
  capturedAt: new Date().toISOString(),
  phasesSoFar: [...new Set([...(previous?.phasesSoFar ?? []), "prisma6-p1002"])],
  prisma: { prisma: "6.19.3", "@prisma/client": "6.19.3", engine: "c2990dca591cba766e3b7ef5d9e8a84796e47ab7" }
}
const byKey = new Map((doc.scenarios ?? []).map((s) => [`${s.id}::${s.driver}`, s]))
for (const entry of entries) byKey.set(`${entry.id}::${entry.driver}`, entry)
doc.scenarios = [...byKey.values()]

const json = `${JSON.stringify(doc, null, 2)}\n`
writeFileSync(outPath, json)
console.log(json)
process.exit(0)
