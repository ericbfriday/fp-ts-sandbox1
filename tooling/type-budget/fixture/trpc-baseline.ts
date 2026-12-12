/**
 * Baseline for the tRPC type-instantiation budget (IDEA §8, ADR-0004, #117): the cost of loading
 * the adapter and its vendor types (`@trpc/server`, zod, plus core/wire and schema through
 * `@friday-friday/trpc`) plus one trivial router. `trpc-stress.ts` minus this is the cost of the
 * stress call sites alone, so the adapter growing unrelated exports or a vendor bump does not
 * move the budgeted number.
 */
import { errorFormatter, fromTRPC, resultMiddleware, resultResolver } from "@friday-friday/trpc"
import { initTRPC } from "@trpc/server"
import { z } from "zod"

// Loading, not calling: the adapter signatures are part of the baseline cost.
export const noopMiddleware = resultMiddleware
export const noopResolver = resultResolver
export const noopFormatter = errorFormatter
export const noopBridge = fromTRPC
export const schema = z.object({ id: z.string() })
export const t = initTRPC.create()
export const router = t.router({ ping: t.procedure.query(() => "pong") })
