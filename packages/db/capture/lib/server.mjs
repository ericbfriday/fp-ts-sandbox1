/**
 * Server-side helpers for the capture: a control connection, backend pids, container
 * signals (SEGV a backend, SIGTERM/SIGQUIT the postmaster), and health polling. The
 * harness NEVER starts the server - it assumes `compose up --wait` succeeded; between
 * phases that stop or crash it, the invoking shell restarts it.
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { execFile } from "node:child_process"
import { Client as PgClient } from "pg"
import postgres from "postgres"
import { DATABASE, HOST, PASSWORD, PORT, USER } from "./drivers.mjs"

export const CONTAINER = process.env.FP_DB_CAPTURE_CONTAINER ?? "fp-db-capture-postgres"

const pgOptions = { host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE }

/** One fresh pg Client for orchestration queries (terminate, dblink, schema). */
export const withControl = async (run) => {
  const client = new PgClient({ ...pgOptions, connectionTimeoutMillis: 10_000 })
  try {
    await client.connect()
    return await run((text, params) => client.query(text, params), client)
  } finally {
    await client.end().catch(() => {})
  }
}

/** podman exec inside the capture container; `prepend` carries flags that go before the name. */
export const execInContainer = (args, prepend = []) =>
  new Promise((resolve, reject) => {
    execFile(
      "podman",
      ["exec", ...prepend, CONTAINER, ...args],
      { timeout: 30_000 },
      (error, stdout, stderr) => (error ? reject(new Error(`podman exec ${args.join(" ")}: ${error.message} ${stderr}`)) : resolve(stdout))
    )
  })

/** The backend pid of a freshly opened pg connection (the process a signal will hit). */
export const backendPid = async (client) => {
  const result = await client.query("select pg_backend_pid()")
  return result.rows[0].pg_backend_pid
}

/** `kill -<signal> <pid>` inside the container (a backend pid, or 1 for the postmaster). */
export const killInContainer = async (signal, pid) => {
  const out = await execInContainer(["/bin/sh", "-c", `kill -${signal} ${pid}`]).catch(async () =>
    execInContainer(["kill", `-${signal}`, String(pid)])
  )
  return out.trim()
}

/** Keep a backend alive for `seconds` so a smart shutdown has something to wait for. */
export const holdBackend = (seconds) =>
  execInContainer(["psql", "-U", "postgres", "-d", DATABASE, "-c", `select pg_sleep(${seconds})`], ["-d"])

/**
 * Poll until the server accepts a fresh connection and answers `select 1` (crash
 * recovery in progress gives FATAL 57P03 or a refusal). `errorSink` receives each
 * failed attempt's error (the 57P03 race reads the first one from there).
 */
export const waitHealthy = async (timeoutMs = 60_000, errorSink = null) => {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    const client = new PgClient({ ...pgOptions, connectionTimeoutMillis: 2_000 })
    try {
      await client.connect()
      await client.query("select 1")
      await client.end().catch(() => {})
      return true
    } catch (error) {
      lastError = error
      errorSink?.(error)
      await client.end().catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw new Error(`server not healthy after ${timeoutMs}ms; last error: ${lastError?.message ?? "none"}`)
}

/**
 * Keep connecting until a connect is REJECTED with a server FATAL (57P03 during
 * shutdown/recovery) or the deadline passes. A successful connect is not an outcome, and
 * neither is a CODELESS connect death: when the SEGV of the crash phase lands under the
 * loop, the in-flight attempt dies codeless (pg's bare "Connection terminated unexpectedly",
 * postgres-js's CONNECTION_CLOSED) - that is the crash window, not the refusal window this
 * scenario pins, so the loop continues. Which of the two a run sees first varies: in the
 * 2026-12-15 crash-phase reruns with a log on the loop, the codeless death came first in
 * some runs and the FATAL in others. The tight loop has no pause: crash recovery of the
 * throwaway tmpfs database measures well under a second, so only a tight loop lands an
 * attempt inside the refusal window.
 */
export const raceConnectError = async (driver, timeoutMs, errorSink = null) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (driver === "pg") {
      const client = new PgClient({ ...pgOptions, connectionTimeoutMillis: 2_000 })
      try {
        await client.connect()
        await client.end().catch(() => {})
      } catch (error) {
        errorSink?.(error)
        await client.end().catch(() => {})
        if (error?.severity === "FATAL") return { kind: "throw", error }
        continue
      }
      continue
    }
    const sql = postgres({ ...pgOptions, max: 1, connect_timeout: 2 })
    try {
      await sql`select 1`
      await sql.end({ timeout: 1 }).catch(() => {})
    } catch (error) {
      errorSink?.(error)
      await sql.end({ timeout: 1 }).catch(() => {})
      if (error?.severity === "FATAL") return { kind: "throw", error }
      continue
    }
  }
  return { kind: "harness-timeout", afterMs: timeoutMs }
}
