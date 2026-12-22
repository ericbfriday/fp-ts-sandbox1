/**
 * Baseline for the hono type-instantiation budget (IDEA §8, ADR-0004, #117): the cost of loading
 * the adapter and its vendor types (hono, plus core/wire and schema through `@friday-friday/hono`)
 * plus one trivial route. `hono-stress.ts` minus this is the cost of the stress call sites alone,
 * so hono growing unrelated exports or a vendor bump does not move the budgeted number.
 */
import { respond } from "@friday-friday/hono"
import { Hono } from "hono"

// Loading, not calling: `respond`'s status-literal signature is part of the baseline cost.
export const noopRespond = respond
export const app = new Hono().get("/", (c) => c.json({ ok: true }, 200))
