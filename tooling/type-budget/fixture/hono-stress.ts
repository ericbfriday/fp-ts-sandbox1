/**
 * Type-instantiation budget fixture for the hono adapter (IDEA §8, ADR-0004, #117): the shapes
 * `respond`'s status-literal typing promises, at a realistic route count. Three per-concern
 * sub-apps (the report's TS2589 guidance, DEVELOPER.md) with 25 routes total, chained into one
 * app with `.route(...)`, an `hc<typeof app>` client over the whole route set, and exported
 * assertions that `res.status` stays a narrow literal union and `await res.json()` narrows per
 * status. `src/check.ts` runs `tsc --extendedDiagnostics` on this file and on `hono-baseline.ts`,
 * and fails when the difference passes the ceiling in `budget.json`.
 *
 * Edit it only together with a re-measured budget: the recorded numbers are for exactly these
 * call sites. Nothing here runs - fixtures only need to typecheck.
 */
import {
  type Conflict,
  type Forbidden,
  type NotFound,
  type Result,
  taggedError,
  type Timeout,
  type Unauthenticated
} from "@friday-friday/core"
import type { Problem } from "@friday-friday/core/wire"
import { respond } from "@friday-friday/hono"
import { Hono } from "hono"
import { hc } from "hono/client"

// App tags beside core's fixed vocabulary (ADR-0005). Route error unions are 3-5 tags, some
// shared across routes (the StatusMap repeats them), some per-route.
const PaymentDeclined = taggedError("PaymentDeclined")<{ readonly reason: string }>()
const QuotaExceeded = taggedError("QuotaExceeded")<{ readonly limit: number }>()
const RateLimited = taggedError("RateLimited")<{ readonly retryAfterMs: number }>()
const VersionStale = taggedError("VersionStale")<{ readonly field: string }>()

type NotFoundE = ReturnType<typeof NotFound>
type ForbiddenE = ReturnType<typeof Forbidden>
type UnauthenticatedE = ReturnType<typeof Unauthenticated>
type ConflictE = ReturnType<typeof Conflict>
type TimeoutE = ReturnType<typeof Timeout>
type RateLimitedE = ReturnType<typeof RateLimited>
type PaymentDeclinedE = ReturnType<typeof PaymentDeclined>
type QuotaExceededE = ReturnType<typeof QuotaExceeded>
type VersionStaleE = ReturnType<typeof VersionStale>

type SessionE = NotFoundE | ForbiddenE | UnauthenticatedE
type WriteE = SessionE | ConflictE
type RateE = ForbiddenE | RateLimitedE | UnauthenticatedE
type BillingE = NotFoundE | ForbiddenE | PaymentDeclinedE | QuotaExceededE

interface User {
  readonly id: string
  readonly name: string
}
interface Post {
  readonly id: string
  readonly title: string
}
interface Settings {
  readonly theme: string
  readonly weeklyDigest: boolean
}
interface Invoice {
  readonly id: string
  readonly totalCents: number
}
interface Receipt {
  readonly receiptId: string
  readonly chargedCents: number
}
interface Cancelled {
  readonly cancelled: boolean
}
interface Usage {
  readonly requests: number
}
interface Card {
  readonly last4: string
}
interface Statement {
  readonly year: string
  readonly month: string
  readonly totalCents: number
}
interface Role {
  readonly name: string
}
interface Tenant {
  readonly id: string
  readonly name: string
}
interface AuditEntry {
  readonly at: string
  readonly what: string
}
interface Maintenance {
  readonly on: boolean
}

// Declared services: the handlers below feed their Results straight into respond().
declare const listUsers: () => Result<ReadonlyArray<User>, RateE>
declare const getUser: (id: string) => Result<User, SessionE>
declare const renameUser: (id: string, name: string) => Result<User, WriteE>
declare const deleteUser: (id: string) => Result<User, SessionE>
declare const getPost: (userId: string, postId: string) => Result<Post, SessionE>
declare const getSettings: (id: string) => Result<Settings, SessionE>
declare const saveSettings: (id: string, settings: Settings) => Result<Settings, WriteE>
declare const getHistory: (id: string) => Result<ReadonlyArray<Post>, SessionE | RateLimitedE>
declare const suspendUser: (id: string) => Result<User, WriteE>
declare const listInvoices: () => Result<ReadonlyArray<Invoice>, RateE>
declare const getInvoice: (id: string) => Result<Invoice, SessionE>
declare const chargeCard: (amountCents: number) => Result<Receipt, BillingE>
declare const subscribe: (plan: string) => Result<Receipt, ConflictE | ForbiddenE | PaymentDeclinedE | QuotaExceededE>
declare const cancelSubscription: (id: string) => Result<Cancelled, WriteE>
declare const getUsage: () => Result<Usage, RateE>
declare const updateCard: (id: string, last4: string) => Result<Card, NotFoundE | ForbiddenE | VersionStaleE>
declare const getStatement: (year: string, month: string) => Result<Statement, SessionE>
declare const listRoles: () => Result<ReadonlyArray<Role>, RateE>
declare const grantRole: (name: string) => Result<Role, WriteE>
declare const revokeRole: (name: string) => Result<Role, ForbiddenE | NotFoundE | UnauthenticatedE>
declare const getTenant: (id: string) => Result<Tenant, SessionE>
declare const renameTenant: (id: string, name: string) => Result<Tenant, WriteE>
declare const mergeTenants: (
  id: string,
  otherId: string
) => Result<Tenant, NotFoundE | ConflictE | ForbiddenE | VersionStaleE>
declare const readAudit: () => Result<ReadonlyArray<AuditEntry>, RateE>
declare const toggleMaintenance: (on: boolean) => Result<Maintenance, ForbiddenE | RateLimitedE | TimeoutE>

// Per-concern sub-apps (DEVELOPER.md: keep slice types small instead of one monolithic AppType).
const usersApp = new Hono()
  .get("/", (c) => respond(c, listUsers(), { Forbidden: 403, RateLimited: 429, Unauthenticated: 401 } as const))
  .get(
    "/:id",
    (c) => respond(c, getUser(c.req.param("id")), { NotFound: 404, Forbidden: 403, Unauthenticated: 401 } as const)
  )
  .patch(
    "/:id",
    (c) =>
      respond(
        c,
        renameUser(c.req.param("id"), "ada"),
        { NotFound: 404, Forbidden: 403, Conflict: 409, Unauthenticated: 401 } as const
      )
  )
  .delete(
    "/:id",
    (c) => respond(c, deleteUser(c.req.param("id")), { NotFound: 404, Forbidden: 403, Unauthenticated: 401 } as const)
  )
  .get(
    "/:id/posts/:postId",
    (c) =>
      respond(
        c,
        getPost(c.req.param("id"), c.req.param("postId")),
        { NotFound: 404, Forbidden: 403, Unauthenticated: 401 } as const
      )
  )
  .get(
    "/:id/settings",
    (c) => respond(c, getSettings(c.req.param("id")), { NotFound: 404, Forbidden: 403, Unauthenticated: 401 } as const)
  )
  .put("/:id/settings", (c) =>
    respond(
      c,
      saveSettings(c.req.param("id"), { theme: "dark", weeklyDigest: true }),
      {
        NotFound: 404,
        Forbidden: 403,
        Conflict: 409,
        Unauthenticated: 401
      } as const
    ))
  .get(
    "/:id/history",
    (c) =>
      respond(
        c,
        getHistory(c.req.param("id")),
        { NotFound: 404, Forbidden: 403, RateLimited: 429, Unauthenticated: 401 } as const
      )
  )
  .post(
    "/:id/suspend",
    (c) =>
      respond(
        c,
        suspendUser(c.req.param("id")),
        { NotFound: 404, Forbidden: 403, Conflict: 409, Unauthenticated: 401 } as const
      )
  )

const billingApp = new Hono()
  .get(
    "/invoices",
    (c) => respond(c, listInvoices(), { Forbidden: 403, RateLimited: 429, Unauthenticated: 401 } as const)
  )
  .get(
    "/invoices/:invoiceId",
    (c) =>
      respond(c, getInvoice(c.req.param("invoiceId")), { NotFound: 404, Forbidden: 403, Unauthenticated: 401 } as const)
  )
  .post(
    "/charges",
    (c) =>
      respond(c, chargeCard(4999), { NotFound: 404, Forbidden: 403, PaymentDeclined: 402, QuotaExceeded: 429 } as const)
  )
  .post(
    "/subscriptions",
    (c) =>
      respond(c, subscribe("pro"), { Conflict: 409, Forbidden: 403, PaymentDeclined: 402, QuotaExceeded: 429 } as const)
  )
  .delete(
    "/subscriptions/:plan",
    (c) =>
      respond(
        c,
        cancelSubscription(c.req.param("plan")),
        { NotFound: 404, Forbidden: 403, Conflict: 409, Unauthenticated: 401 } as const
      )
  )
  .get("/usage", (c) => respond(c, getUsage(), { Forbidden: 403, RateLimited: 429, Unauthenticated: 401 } as const))
  .patch(
    "/cards/:cardId",
    (c) =>
      respond(
        c,
        updateCard(c.req.param("cardId"), "4242"),
        { NotFound: 404, Forbidden: 403, VersionStale: 409 } as const
      )
  )
  .get(
    "/statements/:year/:month",
    (c) =>
      respond(
        c,
        getStatement(c.req.param("year"), c.req.param("month")),
        { NotFound: 404, Forbidden: 403, Unauthenticated: 401 } as const
      )
  )

const adminApp = new Hono()
  .get("/roles", (c) => respond(c, listRoles(), { Forbidden: 403, RateLimited: 429, Unauthenticated: 401 } as const))
  .post(
    "/roles",
    (c) =>
      respond(c, grantRole("auditor"), { NotFound: 404, Forbidden: 403, Conflict: 409, Unauthenticated: 401 } as const)
  )
  .delete(
    "/roles/:role",
    (c) => respond(c, revokeRole(c.req.param("role")), { Forbidden: 403, NotFound: 404, Unauthenticated: 401 } as const)
  )
  .get(
    "/tenants/:tenantId",
    (c) =>
      respond(c, getTenant(c.req.param("tenantId")), { NotFound: 404, Forbidden: 403, Unauthenticated: 401 } as const)
  )
  .patch(
    "/tenants/:tenantId",
    (c) =>
      respond(
        c,
        renameTenant(c.req.param("tenantId"), "acme"),
        { NotFound: 404, Forbidden: 403, Conflict: 409, Unauthenticated: 401 } as const
      )
  )
  .post(
    "/tenants/:tenantId/merge/:otherId",
    (c) =>
      respond(
        c,
        mergeTenants(c.req.param("tenantId"), c.req.param("otherId")),
        {
          NotFound: 404,
          Conflict: 409,
          Forbidden: 403,
          VersionStale: 409
        } as const
      )
  )
  .get("/audit", (c) => respond(c, readAudit(), { Forbidden: 403, RateLimited: 429, Unauthenticated: 401 } as const))
  .post(
    "/maintenance",
    (c) => respond(c, toggleMaintenance(true), { Forbidden: 403, RateLimited: 429, Timeout: 504 } as const)
  )

export const app = new Hono().route("/users", usersApp).route("/billing", billingApp).route("/admin", adminApp)
export const client = hc<typeof app>("http://localhost")

// The narrow literal unions are the product: `respond` maps every tag to a LITERAL status, so
// each annotated assignment compiles only while the inferred status union matches exactly - a
// widened `res.status` (the `c.json(x, status as number)` trap) or an unexpected member breaks
// the build.
// The bracket chains (not `.status` after a bracket access) work around a long-standing grammar
// limitation, not a TS 7 quirk: the type query `typeof x["lit"].member` fails to parse (TS1005) on
// every compiler tested here - 5.6.1-rc, 6.0.3, 7.0.2 and 7.1.0-beta alike - while the chained
// bracket access `typeof x["lit"]["member"]` parses on all of them. Value positions are unaffected.
declare const userRoute: Awaited<ReturnType<typeof client.users[":id"]["$get"]>>
export const userStatuses: 200 | 401 | 403 | 404 = userRoute.status
declare const chargeRoute: Awaited<ReturnType<typeof client.billing.charges["$post"]>>
export const chargeStatuses: 200 | 402 | 403 | 404 | 429 = chargeRoute.status
declare const statementRoute: Awaited<ReturnType<typeof client.billing.statements[":year"][":month"]["$get"]>>
export const statementStatuses: 200 | 401 | 403 | 404 = statementRoute.status
declare const mergeRoute: Awaited<ReturnType<typeof client.admin.tenants[":tenantId"]["merge"][":otherId"]["$post"]>>
export const mergeStatuses: 200 | 403 | 404 | 409 = mergeRoute.status

// `await res.json()` narrows per status (report 5.2 client contract): 200 gives T, every mapped
// literal gives the RFC 9457 Problem.
export const fetchUser = async (id: string): Promise<User | Problem> => {
  const res = await client.users[":id"].$get({ param: { id } })
  if (res.status === 200) return res.json()
  return res.json()
}
export const submitCharge = async (): Promise<Receipt | Problem> => {
  const res = await client.billing.charges.$post()
  if (res.status === 200) return res.json()
  return res.json()
}
export const fetchStatement = async (year: string, month: string): Promise<Statement | Problem> => {
  const res = await client.billing.statements[":year"][":month"].$get({ param: { year, month } })
  if (res.status === 200) return res.json()
  return res.json()
}
export const mergeTenantsViaClient = async (tenantId: string, otherId: string): Promise<Tenant | Problem> => {
  const res = await client.admin.tenants[":tenantId"].merge[":otherId"].$post({ param: { tenantId, otherId } })
  if (res.status === 200) return res.json()
  return res.json()
}
