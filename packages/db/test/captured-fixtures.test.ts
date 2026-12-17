/**
 * Pins every Captured fixture to the committed evidence document: each fixture below must be a
 * literal dump of its scenario entry's arrived error in `../capture/captured-2026-12-15.json`,
 * so the fixture cannot drift from what the run recorded. The document serializes a
 * present-but-`undefined` own prop as the string `"<undefined>"` and moves a wrapper error's
 * `cause` under `chain` (both `capture/lib/serialize.mjs`); the fixtures hold the `undefined`
 * and the `cause` themselves, so the document side is normalized back before comparing.
 */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  dnsNotFound,
  fetchFailedTypeError,
  pgAdminShutdown,
  pgCannotConnectNow,
  pgClientNotQueryable,
  pgDblinkConnectFailure,
  pgDblinkConnectionNotAvailable,
  pgNotNullDomain,
  pgProtocolViolation,
  pgSaslProtocolViolation,
  pgTerminatedUnexpectedly,
  pgTimeoutExpired,
  postgresJsAdminShutdown,
  postgresJsCannotConnectNow,
  postgresJsConnectionClosed,
  postgresJsConnectTimeout,
  postgresJsRefused,
  prisma6ModelAdminShutdown,
  prisma6NotNull,
  prisma6NotNullNoColumn,
  prisma6NotNullRequiredRefused,
  prisma6RawAdminShutdown,
  prisma6RawNotNull,
  prisma6UniqueNullTarget,
  prisma6UnreachableOnConnect,
  prisma6UnreachableOnQuery,
  prisma7ConnectionClosed,
  prisma7ModelAdminShutdown,
  prisma7NotNull,
  prisma7RawAdminShutdown,
  prisma7RawNotNull,
  prisma7TimedOut,
  prisma7UniqueByFields,
  prisma7UniqueNoConstraint,
  prisma7Unreachable,
  socketRefused,
  socketReset,
  socketTimedOut,
  socketWriteEpipe
} from "./_fixtures.ts"

interface EntryError {
  constructorName: string
  name: string
  message: string
  ownProps: Record<string, unknown>
  chain?: EntryError
}

interface EvidenceDoc {
  scenarios: ReadonlyArray<{
    id: string
    driver: string
    arrived: {
      error?: EntryError
      response?: { messages: ReadonlyArray<{ type: string; fields?: Record<string, string> }> }
    }
  }>
}

const doc: EvidenceDoc = JSON.parse(
  readFileSync(new URL("../capture/captured-2026-12-15.json", import.meta.url), "utf8")
)

/**
 * Normalize the document's serialization (describeError, `capture/lib/serialize.mjs`) into
 * what a rebuilt fixture expresses: `"<undefined>"` back into `undefined`, and a serialized
 * error node (recognizable by its `ownProps` key) reduced to its `name` plus its `chain`'s own
 * props back onto `cause` — the node's `constructorName`/`message` are describeError's own
 * fields, not the error's own props, and the plain-object fixture wrappers do not carry them.
 */
const fromDocument = (value: unknown): unknown => {
  if (value === "<undefined>") return undefined
  if (Array.isArray(value)) return value.map(fromDocument)
  if (value === null || typeof value !== "object") return value
  if ("ownProps" in value) {
    const node: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (key === "name") node["name"] = fromDocument(item)
      if (key === "chain" && item !== null && typeof item === "object" && "ownProps" in item) {
        node["cause"] = fromDocument(item["ownProps"])
      }
    }
    return node
  }
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) out[key] = fromDocument(item)
  return out
}

/** The fixture's own enumerable props minus the chain keys, in the document's terms. */
const ownPropsOf = (e: Error): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(e)) {
    if (key !== "cause" && key !== "sourceError") out[key] = value
  }
  return out
}

/** The fixture's `cause`'s own enumerable props, minus ITS chain keys (the chain reads on). */
const causePropsOf = (e: Error): Record<string, unknown> => {
  const cause = e.cause
  const out: Record<string, unknown> = {}
  if (cause !== null && typeof cause === "object") {
    for (const [key, value] of Object.entries(cause)) {
      if (key !== "cause" && key !== "sourceError") out[key] = value
    }
  }
  return out
}

/**
 * [scenario id, driver, fixture factory, which node to compare]. The compared node is the
 * entry's arrived error, or `"chain"` — the error's `cause` node — for a fixture that IS the
 * driver error a wrapper carries (the drizzle entry's chain is the same socket error
 * `socketRefused` dumps).
 */
type Pair = readonly [id: string, driver: string, make: () => Error, pick: "error" | "chain"]

const PAIRS: ReadonlyArray<Pair> = [
  // --- the Prisma 6 / Prisma 7 shapes (#120, 2026-12-15) --------------------------------
  ["prisma6-not-null-column", "prisma6", prisma6NotNull, "error"],
  ["prisma6-not-null-domain", "prisma6", prisma6NotNullNoColumn, "error"],
  ["prisma6-not-null-required-refused", "prisma6", prisma6NotNullRequiredRefused, "error"],
  ["prisma6-raw-not-null", "prisma6", prisma6RawNotNull, "error"],
  ["prisma6-unique-raised-plain", "prisma6", prisma6UniqueNullTarget, "error"],
  ["prisma6-unreachable-connect", "prisma6", prisma6UnreachableOnConnect, "error"],
  ["prisma6-unreachable-query", "prisma6", prisma6UnreachableOnQuery, "error"],
  ["prisma6-raw-admin-shutdown", "prisma6", prisma6RawAdminShutdown, "error"],
  ["prisma6-model-admin-shutdown", "prisma6", prisma6ModelAdminShutdown, "error"],
  ["prisma7-not-null-column", "prisma7", prisma7NotNull, "error"],
  ["prisma7-raw-not-null", "prisma7", prisma7RawNotNull, "error"],
  ["prisma7-unique-raised-detail", "prisma7", prisma7UniqueByFields, "error"],
  ["prisma7-unique-raised-plain", "prisma7", prisma7UniqueNoConstraint, "error"],
  ["prisma7-unreachable-query", "prisma7", prisma7Unreachable, "error"],
  ["prisma7-connection-reset", "prisma7", prisma7ConnectionClosed, "error"],
  ["prisma7-timed-out", "prisma7", prisma7TimedOut, "error"],
  ["prisma7-raw-admin-shutdown", "prisma7", prisma7RawAdminShutdown, "error"],
  ["prisma7-model-admin-shutdown", "prisma7", prisma7ModelAdminShutdown, "error"],
  // --- the pg DatabaseError shapes (capture.mjs 2026-12-15; the Bind mismatch from capture-connection.mjs 2026-12-16; made literal 2026-12-16)
  ["notnull-23502-domain", "pg", pgNotNullDomain, "error"],
  ["admin-shutdown-57P01", "pg", pgAdminShutdown, "error"],
  ["cannot-connect-shutdown-57P03", "pg", pgCannotConnectNow, "error"],
  ["dblink-connect-dead-port", "pg", pgDblinkConnectFailure, "error"],
  ["dblink-disconnect-never-registered", "pg", pgDblinkConnectionNotAvailable, "error"],
  ["bind-parameter-count-08P01", "pg", pgProtocolViolation, "error"],
  // --- the postgres-js shapes ----------------------------------------------------------
  ["cannot-connect-recovery-57P03", "postgres-js", postgresJsCannotConnectNow, "error"],
  ["admin-shutdown-57P01", "postgres-js", postgresJsAdminShutdown, "error"],
  ["connect-refused", "postgres-js", postgresJsRefused, "error"],
  ["connect-timeout", "postgres-js", postgresJsConnectTimeout, "error"],
  ["crash-57P02", "postgres-js", postgresJsConnectionClosed, "error"],
  // --- the socket / codeless shapes (capture.mjs 2026-12-15; the DNS lookup, dropped SYNs and backlog reset from capture-connection.mjs 2026-12-16)
  ["connect-refused", "pg", socketRefused, "error"],
  ["connect-refused", "drizzle-pg", socketRefused, "chain"],
  ["connect-dns-not-found", "pg", dnsNotFound, "error"],
  ["connect-syns-dropped", "pg", socketTimedOut, "error"],
  ["connect-backlog-reset", "pg", socketReset, "error"],
  ["connect-backlog-epipe", "pg", socketWriteEpipe, "error"],
  ["crash-57P02", "pg", pgTerminatedUnexpectedly, "error"],
  ["connect-timeout", "pg", pgTimeoutExpired, "error"],
  ["server-killed-idle-then-query", "pg", pgClientNotQueryable, "error"]
]

describe("Captured fixtures are literal dumps of the evidence document", () => {
  it.each(PAIRS)("%s::%s", (id, driver, make, pick) => {
    const entry = doc.scenarios.find((s) => s.id === id && s.driver === driver)
    expect(entry, `${id}::${driver} in captured-2026-12-15.json`).toBeDefined()
    const arrived = entry?.arrived.error
    expect(arrived).toBeDefined()
    const node = pick === "chain" ? arrived?.chain : arrived
    expect(node, `${id}::${driver} chain node`).toBeDefined()
    const fixture = make()
    // The rebuilt vendor classes reproduce the live `name`. The live constructor name differs
    // from `name` only for pg's protocol DatabaseError (constructor "DatabaseError", the
    // `name` own prop is the protocol message name "error"). That second line is a check on
    // the DOCUMENT; the fixture's own class is deliberately not compared - the fixtures rebuild
    // vendor classes as plain classes, two of them (`prisma6NotNullRequiredRefused`,
    // `prisma6ModelAdminShutdown`) as a plain Error that carries the vendor class's name in its
    // `name` own prop. No mapper reads a class: the reads are structural.
    expect(fixture.name).toBe(node?.name)
    expect(node?.constructorName).toBe(node?.name === "error" ? "DatabaseError" : node?.name)
    expect(fixture.message).toBe(node?.message)
    // toStrictEqual, not toEqual: toEqual equates a present-`undefined` prop with an absent
    // one, and `constraint: undefined` IS part of the captured Prisma 7 shape.
    expect(ownPropsOf(fixture)).toStrictEqual(fromDocument(node?.ownProps))
  })

  /**
   * The fetch failure is a plain `Error` with a `cause`, and the document carries that chain:
   * `fromDocument` reduces the entry's node to its `name` plus its chain's own props back onto
   * `cause` — exactly the shape of the rebuilt fixture (`{ name, cause }`), so the comparison
   * reaches the socket error the TypeError carries.
   */
  it("fetch-refused::node — the TypeError's cause chain is the captured socket error", () => {
    const entry = doc.scenarios.find((s) => s.id === "fetch-refused" && s.driver === "node")
    expect(entry, "fetch-refused::node in captured-2026-12-15.json").toBeDefined()
    const arrived = entry?.arrived.error
    expect(arrived).toBeDefined()
    const fixture = fetchFailedTypeError()
    expect(fixture.name).toBe(arrived?.name)
    expect(fixture.message).toBe(arrived?.message)
    expect({ name: fixture.name, cause: causePropsOf(fixture) }).toStrictEqual(fromDocument(arrived))
  })

  /**
   * The raw-tcp entry holds the parsed server ErrorResponse (fields S/V/C/M/F/L/R), not a
   * driver error object — capture.mjs rebuilt a DatabaseError-like object from those fields
   * and ran the mappers on it, but `arrived` records the wire response. The fixture is pinned
   * field by field against those fields instead of an own-props dump.
   */
  it("pgSaslProtocolViolation is pinned field by field to the raw-tcp entry's ErrorResponse", () => {
    const entry = doc.scenarios.find(
      (s) => s.id === "protocol-invalid-message-type-after-startup" && s.driver === "raw-tcp"
    )
    expect(entry, "protocol-invalid-message-type-after-startup::raw-tcp").toBeDefined()
    const fields = entry?.arrived.response?.messages.find((m) => m.type === "E")?.fields
    expect(fields).toBeDefined()
    const fixture = pgSaslProtocolViolation()
    expect(fixture.name).toBe("error")
    expect(fixture.message).toBe(fields?.["M"])
    const own = ownPropsOf(fixture)
    expect(own["severity"]).toBe(fields?.["S"])
    expect(own["code"]).toBe(fields?.["C"])
    expect(own["file"]).toBe(fields?.["F"])
    expect(own["line"]).toBe(fields?.["L"])
    expect(own["routine"]).toBe(fields?.["R"])
  })
})
