/**
 * Type-instantiation budget fixture for the tRPC adapter (IDEA §8, ADR-0004, #117): a large v11
 * router at the arities the adapter documents. 26 procedures mixing the error channel
 * (`resultMiddleware` via shared domains, `resultResolver` under `.output(schema)` - #108) and
 * the data channel (plain procedures whose output schema validates the Result envelope), three
 * sub-routers merged with `t.mergeRouters`, a `createCallerFactory` caller, and exported
 * assertions on the inferred input/output/bridge types. `src/check.ts` runs
 * `tsc --extendedDiagnostics` on this file and on `trpc-baseline.ts`, and fails when the
 * difference passes the ceiling in `budget.json`.
 *
 * Edit it only together with a re-measured budget: the recorded numbers are for exactly these
 * call sites. Nothing here runs - fixtures only need to typecheck.
 */
import {
  type AsyncResult,
  Conflict,
  err,
  type Forbidden,
  type NotFound,
  ok,
  type Result,
  taggedError,
  type Timeout,
  type Unauthenticated
} from "@friday-friday/core"
import {
  errorFormatter,
  fromTRPC,
  resultMiddleware,
  resultResolver,
  type TRPCTransportError
} from "@friday-friday/trpc"
import { initTRPC } from "@trpc/server"
import { z } from "zod"

// App tags beside core's fixed vocabulary (ADR-0005); procedure error unions are 2-5 tags.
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

interface User {
  readonly id: string
  readonly name: string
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

// Declared services: the procedures below return their Results straight through the channels.
declare const findUser: (id: string) => Result<User, SessionE>
declare const renameUser: (id: string, name: string) => Result<User, WriteE>
declare const deleteProfile: (id: string) => Result<User, SessionE>
declare const listMembers: () => Result<ReadonlyArray<User>, ForbiddenE | UnauthenticatedE>
declare const suspendUser: (id: string) => Result<User, WriteE>
declare const searchUsers: (q: string) => Result<Array<User>, ForbiddenE | UnauthenticatedE>
declare const saveSettings: (id: string, settings: Settings) => Result<Settings, WriteE>
declare const listInvoices: () => Result<ReadonlyArray<Invoice>, NotFoundE | ConflictE | QuotaExceededE>
declare const getInvoice: (id: string) => Result<Invoice, NotFoundE | ForbiddenE | ConflictE>
declare const chargeCard: (
  amountCents: number
) => Result<Receipt, NotFoundE | ForbiddenE | PaymentDeclinedE | QuotaExceededE>
declare const subscribe: (plan: string) => Result<Receipt, ConflictE | ForbiddenE | PaymentDeclinedE | QuotaExceededE>
declare const cancelSubscription: (id: string) => Result<Cancelled, NotFoundE | ConflictE>
declare const getUsage: () => Result<Usage, ForbiddenE | QuotaExceededE>
declare const updateCard: (id: string, last4: string) => Result<Card, NotFoundE | ForbiddenE | VersionStaleE>
declare const getStatement: (year: string, month: string) => Result<Statement, NotFoundE | ForbiddenE>
declare const listRoles: () => Result<ReadonlyArray<Role>, ForbiddenE | UnauthenticatedE | RateLimitedE>
declare const grantRole: (name: string) => Result<Role, WriteE>
declare const revokeRole: (name: string) => Result<Role, ForbiddenE | NotFoundE>
declare const getTenant: (id: string) => Result<Tenant, SessionE>
declare const renameTenant: (id: string, name: string) => Result<Tenant, WriteE>
declare const mergeTenants: (
  id: string,
  otherId: string
) => Result<Tenant, NotFoundE | ConflictE | ForbiddenE | TimeoutE>
declare const readAudit: () => Result<ReadonlyArray<AuditEntry>, ForbiddenE | UnauthenticatedE | RateLimitedE>
declare const toggleMaintenance: (on: boolean) => Result<Maintenance, ForbiddenE | RateLimitedE | TimeoutE>

const t = initTRPC.context<{ readonly uid: string; readonly role: "admin" | "member" }>().create({
  errorFormatter: errorFormatter()
})

// Error-channel code maps: every value is tRPC's TRPCError code union (root-class derived).
const sessionCodes = {
  NotFound: "NOT_FOUND",
  Forbidden: "FORBIDDEN",
  Unauthenticated: "UNAUTHORIZED",
  Conflict: "CONFLICT"
} as const
const billingCodes = {
  NotFound: "NOT_FOUND",
  Forbidden: "FORBIDDEN",
  Conflict: "CONFLICT",
  PaymentDeclined: "UNPROCESSABLE_CONTENT",
  QuotaExceeded: "TOO_MANY_REQUESTS"
} as const
const adminCodes = {
  NotFound: "NOT_FOUND",
  Forbidden: "FORBIDDEN",
  Unauthenticated: "UNAUTHORIZED",
  Conflict: "CONFLICT",
  Timeout: "TIMEOUT",
  RateLimited: "TOO_MANY_REQUESTS"
} as const
const cardCodes = { NotFound: "NOT_FOUND", Forbidden: "FORBIDDEN", VersionStale: "CONFLICT" } as const

// Error channel via middleware on a shared procedure; resolvers attach per procedure (#108).
const domain = t.procedure.use(resultMiddleware(sessionCodes))
const billingDomain = t.procedure.use(resultMiddleware(billingCodes))
const adminDomain = t.procedure.use(resultMiddleware(adminCodes))

const idInput = z.object({ id: z.string() })
const renameInput = z.object({ id: z.string(), name: z.string() })
const periodInput = z.object({ year: z.string(), month: z.string() })
const userOutput = z.object({ id: z.string(), name: z.string() })
const receiptOutput = z.object({ receiptId: z.string(), chargedCents: z.number() })
const settingsOutput = z.object({ theme: z.string(), weeklyDigest: z.boolean() })
const tenantOutput = z.object({ id: z.string(), name: z.string() })
const statementOutput = z.object({ year: z.string(), month: z.string(), totalCents: z.number() })
// Data-channel envelope schemas: the procedure's output IS the Result (tagged errors survive
// JSON), so the schema validates both channels of it.
const renamedResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.object({ renamed: z.string() }) }),
  z.object({ ok: z.literal(false), error: z.object({ _tag: z.literal("Conflict"), field: z.string().optional() }) })
])
const cancelledResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.object({ cancelled: z.boolean() }) }),
  z.object({ ok: z.literal(false), error: z.object({ _tag: z.literal("Conflict"), field: z.string().optional() }) })
])

const usersRouter = t.router({
  // resultMiddleware domain: the handler returns a Result, Err throws with the mapped code.
  getUser: domain.input(idInput).query(({ input }) => findUser(input.id)),
  renameUser: domain.input(renameInput).mutation(({ input }) => renameUser(input.id, input.name)),
  deleteProfile: domain.input(idInput).mutation(({ input }) => deleteProfile(input.id)),
  listMembers: domain.query(listMembers),
  suspendUser: domain.input(idInput).mutation(({ input }) => suspendUser(input.id)),
  // resultResolver under .output(): the validator sees the unwrapped T, not the envelope (#108).
  profile: t.procedure
    .input(idInput)
    .output(userOutput)
    .query(resultResolver(sessionCodes, ({ input }) => findUser(input.id))),
  saveSettings: t.procedure
    .input(renameInput)
    .output(settingsOutput)
    .mutation(
      resultResolver(sessionCodes, ({ input }) => saveSettings(input.id, { theme: input.name, weeklyDigest: true }))
    ),
  search: t.procedure
    .input(z.object({ q: z.string() }))
    .output(z.array(userOutput))
    .query(resultResolver(sessionCodes, ({ input }) => searchUsers(input.q))),
  // Data channel: plain procedures, the Result is the output (form flows), envelope-validated.
  formRename: t.procedure.input(renameInput).output(renamedResult).mutation(({ input }) =>
    input.name.length < 2 ? err(Conflict({ field: "name" })) : ok({ renamed: input.name })
  ),
  formCancel: t.procedure.input(idInput).output(cancelledResult).mutation(({ input }) =>
    input.id === "blocked" ? err(Conflict({ field: "id" })) : ok({ cancelled: true })
  )
})

const billingRouter = t.router({
  invoices: billingDomain.query(listInvoices),
  invoice: billingDomain.input(idInput).query(({ input }) => getInvoice(input.id)),
  subscribe: billingDomain.input(z.object({ plan: z.string() })).mutation(({ input }) => subscribe(input.plan)),
  usage: billingDomain.query(getUsage),
  charge: t.procedure
    .input(z.object({ amountCents: z.number() }))
    .output(receiptOutput)
    .mutation(resultResolver(billingCodes, ({ input }) => chargeCard(input.amountCents))),
  cancel: t.procedure
    .input(idInput)
    .output(z.object({ cancelled: z.boolean() }))
    .mutation(resultResolver(billingCodes, ({ input }) => cancelSubscription(input.id))),
  statement: t.procedure
    .input(periodInput)
    .output(statementOutput)
    .query(resultResolver(billingCodes, ({ input }) => getStatement(input.year, input.month))),
  card: t.procedure
    .input(renameInput)
    .output(z.object({ last4: z.string() }))
    .mutation(resultResolver(cardCodes, ({ input }) => updateCard(input.id, input.name)))
})

const adminRouter = t.router({
  roles: adminDomain.query(listRoles),
  grant: adminDomain.input(z.object({ name: z.string() })).mutation(({ input }) => grantRole(input.name)),
  revoke: adminDomain.input(z.object({ name: z.string() })).mutation(({ input }) => revokeRole(input.name)),
  tenant: t.procedure
    .input(idInput)
    .output(tenantOutput)
    .query(resultResolver(adminCodes, ({ input }) => getTenant(input.id))),
  renameTenant: adminDomain.input(renameInput).mutation(({ input }) => renameTenant(input.id, input.name)),
  merge: t.procedure
    .input(z.object({ id: z.string(), otherId: z.string() }))
    .output(tenantOutput)
    .mutation(resultResolver(adminCodes, ({ input }) => mergeTenants(input.id, input.otherId))),
  audit: adminDomain.query(readAudit),
  maintenance: adminDomain.input(z.object({ on: z.boolean() })).mutation(({ input }) => toggleMaintenance(input.on))
})

export const appRouter = t.mergeRouters(usersRouter, billingRouter, adminRouter)
export const createCaller = t.createCallerFactory(appRouter)
export const caller = createCaller({ uid: "u_1", role: "admin" })

// Caller-level assertions: a resultResolver procedure's output is the UNWRAPPED T (#108), a
// resultMiddleware procedure's declared output stays the handler's Result (report 5.3 "declared,
// not inferred"), a data-channel procedure's output is the Result itself. Each annotated return
// type compiles only while the inference holds - a widened or enveloped output breaks the build.
export const fetchUser = (id: string): Promise<Result<User, SessionE>> => caller.getUser({ id })
export const charge = (amountCents: number): Promise<Receipt> => caller.charge({ amountCents })
export const statement = (year: string, month: string): Promise<Statement> => caller.statement({ year, month })
// Data channel: the caller sees the envelope schema's projection of the Result - both channels
// of it, not a bare value and not the full TaggedError (the schema projects the error).
export const submitRename = (
  id: string,
  name: string
): Promise<{ ok: true; value: { renamed: string } } | { ok: false; error: { _tag: string } }> =>
  caller.formRename({ id, name })

// fromTRPC over a real router promise: the declared error union survives the bridge, plus the
// transport error the bridge itself adds.
export const bridgeUser = (id: string): AsyncResult<User, SessionE | TRPCTransportError> =>
  fromTRPC<User, SessionE>(caller.getUser({ id }))

// Type-level exactness on the merged router (see the hono fixture: `.member` after a bracket
// access inside a type query fails to parse on every compiler tested here - a long-standing
// grammar limitation, not a TS 7 quirk - so chained brackets are the portable spelling): the
// inferred output is assignable to T and NOT to the Result envelope.
declare const chargeInferred: typeof appRouter.charge._def.$types.output
export const chargeIsUnwrapped: Receipt = chargeInferred
// If the envelope leaked, this conditional type turns true and the annotation below breaks.
type ChargeEnvelope = typeof chargeInferred extends Result<unknown, unknown> ? true : false
export const chargeIsNotEnvelope: ChargeEnvelope = false
declare const statementInferredInput: typeof appRouter.statement._def.$types.input
export const statementInput: { readonly year: string; readonly month: string } = statementInferredInput
