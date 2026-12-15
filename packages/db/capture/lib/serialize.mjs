/**
 * Serialization of live driver errors and mapper results for the capture JSON.
 * Every value is forced JSON-safe: functions, symbols, bigints and circular refs
 * become tagged strings; `undefined` keeps its key so "own prop present but
 * undefined" stays visible (adapter-pg's `constraint: undefined` matters).
 */

const MAX_DEPTH = 6

/** JSON-safe rendering of one property value. */
const normalize = (value, depth, seen) => {
  if (value === undefined) return "<undefined>"
  if (value === null) return null
  const t = typeof value
  if (t === "string" || t === "number" || t === "boolean") return value
  if (t === "bigint") return `${value}n`
  if (t === "function") return `<function ${value.name || "anonymous"}>`
  if (t !== "object") return `<${t}:${String(value)}>`
  if (seen.has(value)) return "<circular>"
  if (value instanceof Error) return describeError(value, depth, seen)
  if (depth >= MAX_DEPTH) return "<max depth>"
  seen.add(value)
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => normalize(item, depth + 1, seen))
  const out = {}
  for (const [key, item] of Object.entries(value)) out[key] = normalize(item, depth + 1, seen)
  seen.delete(value)
  return out
}

/**
 * One node of an error chain: constructor + name + message + own enumerable props,
 * then the next node down `cause`, or `sourceError` when `cause` is unset (Neon's
 * shape; postgres-js and Prisma use `cause`).
 */
export const describeError = (error, depth = 0, seen = new WeakSet()) => {
  if (error === null || typeof error !== "object") return { primitive: String(error) }
  if (seen.has(error)) return { circular: true }
  seen.add(error)
  const ownProps = {}
  for (const [key, value] of Object.entries(error)) {
    // `cause` / `sourceError` are the chain's business - `chain` below carries them
    if (key !== "cause" && key !== "sourceError") ownProps[key] = normalize(value, depth, seen)
  }
  const next = error.cause ?? error.sourceError
  const described = {
    constructorName: error.constructor?.name ?? null,
    name: error.name,
    message: error.message,
    ownProps
  }
  if (next !== undefined && next !== null) described.chain = describeError(next, depth + 1, seen)
  return described
}

/**
 * What `mapPgError` / `mapDbError` returned for the live error. The mapped error's
 * `cause` IS the original object (asserted here), so it is not serialized again.
 */
export const describeMapped = (mapped, original) => {
  if (mapped === null) return null
  const props = {}
  for (const [key, value] of Object.entries(mapped)) {
    if (key !== "_tag" && key !== "cause") props[key] = value
  }
  return { tag: mapped._tag, props, causeIsOriginal: mapped.cause === original }
}
