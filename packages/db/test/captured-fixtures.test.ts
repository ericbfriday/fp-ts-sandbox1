/**
 * Pins this slice's Captured fixtures to the committed evidence document: each fixture below
 * must be a literal dump of its scenario entry's arrived error in
 * `../capture/captured-2026-12-15.json`, so the fixture cannot drift from what the run
 * recorded. The document serializes a present-but-`undefined` own prop as the string
 * `"<undefined>"` and moves a wrapper error's `cause` under `chain` (both
 * `capture/lib/serialize.mjs`); the fixtures hold the `undefined` and the `cause` themselves,
 * so the document side is normalized back before comparing.
 */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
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
  prisma7Unreachable
} from "./_fixtures.ts"

interface EntryError {
  constructorName: string
  name: string
  message: string
  ownProps: Record<string, unknown>
}

interface EvidenceDoc {
  scenarios: ReadonlyArray<{ id: string; driver: string; arrived: { error?: EntryError } }>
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

const PAIRS: ReadonlyArray<readonly [string, "prisma6" | "prisma7", () => Error]> = [
  ["prisma6-not-null-column", "prisma6", prisma6NotNull],
  ["prisma6-not-null-domain", "prisma6", prisma6NotNullNoColumn],
  ["prisma6-not-null-required-refused", "prisma6", prisma6NotNullRequiredRefused],
  ["prisma6-raw-not-null", "prisma6", prisma6RawNotNull],
  ["prisma6-unique-raised-plain", "prisma6", prisma6UniqueNullTarget],
  ["prisma6-unreachable-connect", "prisma6", prisma6UnreachableOnConnect],
  ["prisma6-unreachable-query", "prisma6", prisma6UnreachableOnQuery],
  ["prisma6-raw-admin-shutdown", "prisma6", prisma6RawAdminShutdown],
  ["prisma6-model-admin-shutdown", "prisma6", prisma6ModelAdminShutdown],
  ["prisma7-not-null-column", "prisma7", prisma7NotNull],
  ["prisma7-raw-not-null", "prisma7", prisma7RawNotNull],
  ["prisma7-unique-raised-detail", "prisma7", prisma7UniqueByFields],
  ["prisma7-unique-raised-plain", "prisma7", prisma7UniqueNoConstraint],
  ["prisma7-unreachable-query", "prisma7", prisma7Unreachable],
  ["prisma7-connection-reset", "prisma7", prisma7ConnectionClosed],
  ["prisma7-timed-out", "prisma7", prisma7TimedOut],
  ["prisma7-raw-admin-shutdown", "prisma7", prisma7RawAdminShutdown],
  ["prisma7-model-admin-shutdown", "prisma7", prisma7ModelAdminShutdown]
]

describe("Captured fixtures are literal dumps of the evidence document", () => {
  it.each(PAIRS)("%s::%s", (id, driver, make) => {
    const entry = doc.scenarios.find((s) => s.id === id && s.driver === driver)
    expect(entry, `${id}::${driver} in captured-2026-12-15.json`).toBeDefined()
    const arrived = entry?.arrived.error
    expect(arrived).toBeDefined()
    const fixture = make()
    // The plain-Error fixtures express the live constructor only through `name`; the rebuilt
    // vendor classes set the same string as `name` too.
    expect(fixture.name).toBe(arrived?.constructorName)
    expect(fixture.name).toBe(arrived?.name)
    expect(fixture.message).toBe(arrived?.message)
    // toStrictEqual, not toEqual: toEqual equates a present-`undefined` prop with an absent
    // one, and `constraint: undefined` IS part of the captured Prisma 7 shape.
    expect(ownPropsOf(fixture)).toStrictEqual(fromDocument(arrived?.ownProps))
  })
})
