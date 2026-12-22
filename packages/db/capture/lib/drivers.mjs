/**
 * Driver clients for the capture, pinned in package.json (pg 8.23.1, postgres 4.3.0,
 * drizzle-orm 0.45.4). Each factory opens a DEDICATED single connection so a scenario
 * can read its backend pid and provoke that exact session.
 */
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { readFileSync, realpathSync } from "node:fs"
import { Client as PgClient } from "pg"
import postgres from "postgres"
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres"
import { drizzle as drizzlePostgresJs } from "drizzle-orm/postgres-js"
import { sql as drizzleSql } from "drizzle-orm"

export const HOST = "127.0.0.1"
export const PORT = 55432
export const DATABASE = "capture"
export const USER = "postgres"
export const PASSWORD = "fp-db-capture-throwaway-not-a-secret" // compose.yaml's throwaway; not a secret

export const DRIVERS = ["pg", "postgres-js", "drizzle-pg", "drizzle-postgres-js"]

/** Read the pinned versions out of this directory's own node_modules. */
export const versions = () => {
  const direct = (name) => JSON.parse(readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), "utf8")).version
  const out = { "pg": direct("pg"), "postgres": direct("postgres"), "drizzle-orm": direct("drizzle-orm") }
  // pg-protocol is pg's transitive dependency: pnpm keeps it as a sibling of the real pg
  // directory inside .pnpm, reachable through the resolved symlink.
  try {
    const pgReal = realpathSync(fileURLToPath(new URL("../node_modules/pg", import.meta.url)))
    out["pg-protocol"] = JSON.parse(readFileSync(join(dirname(pgReal), "pg-protocol", "package.json"), "utf8")).version
  } catch {
    out["pg-protocol"] = "unknown"
  }
  return out
}

const pgOptions = { host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE }

/**
 * Run `run(q, raw)` on one dedicated connection of `driver`. `q(text, params)` runs a
 * query; `raw` is the underlying client (pg Client / postgres-js reserved sql) for the
 * scenarios that need its backend pid or an `error` listener. `notices` collects
 * NoticeResponses (the 57P02 WARNING lands there). Drizzle wraps driver errors on
 * `cause`, so the `q` of a drizzle driver returns that wrapper — exactly what a caller
 * of drizzle catches.
 */
export const withDriver = async (driver, notices, run) => {
  if (driver === "pg" || driver === "drizzle-pg") {
    const client = new PgClient({ ...pgOptions, connectionTimeoutMillis: 10_000 })
    client.on("notice", (n) => notices.push(plainProps(n)))
    client.on("error", (e) => notices.push({ event: "error", ...plainProps(e) }))
    const db = driver === "drizzle-pg" ? drizzlePg(client) : null
    try {
      await client.connect()
      const q = db ? (text) => db.execute(drizzleSql.raw(text)) : (text, params) => client.query(text, params)
      return await run(q, client)
    } finally {
      // listeners stay attached through end(): after a terminated session (57P01/57P02)
      // pg can still emit the FATAL on the client while end() drains, and without the
      // listener that is an uncaught 'error' event (measured: it crashed the harness)
      await client.end().catch(() => {})
      client.removeAllListeners("notice")
      client.removeAllListeners("error")
    }
  }
  if (driver === "postgres-js" || driver === "drizzle-postgres-js") {
    const sql = postgres({ ...pgOptions, max: 1, connect_timeout: 10, onnotice: (n) => notices.push(plainProps(n)) })
    if (driver === "drizzle-postgres-js") {
      // drizzle runs over the pool itself; reserving the single connection here would
      // deadlock it (max 1, drizzle's queries queue behind the reservation - measured).
      const db = drizzlePostgresJs(sql)
      try {
        return await run((text) => db.execute(drizzleSql.raw(text)), sql)
      } finally {
        await sql.end({ timeout: 2 }).catch(() => {})
      }
    }
    const reserved = await sql.reserve()
    try {
      return await run((text, params) => reserved.unsafe(text, params ?? []), reserved)
    } finally {
      try {
        reserved.release()
      } catch {
        // the session may already be dead (57P01/57P02) - nothing to release
      }
      await sql.end({ timeout: 2 }).catch(() => {})
    }
  }
  throw new Error(`unknown driver: ${driver}`)
}

/** pg notices are Notice class instances; postgres-js notices are loose objects. Either way: own props. */
const plainProps = (n) => {
  const out = {}
  for (const [key, value] of Object.entries(n)) out[key] = value
  return out
}
