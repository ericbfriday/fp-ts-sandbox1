# 2026-12-12 — tRPC's `shape.message` follows the same wire contract as `data.friday_friday` (#122 follow-up)

**Status: accepted (2026-12-15); implemented in `a58f867`.** A behavior change to the output of a
shipped export, `@friday-friday/trpc`'s `errorFormatter`; nothing is published until Eric says so
(AGENTS.md).

**Decision (2026-12-15).** Eric delegated the sign-off. Accepted: for an infrastructure tag,
`shape.message` carries the stand-in core's `toProblem` produces, never the raw message; a caller
who wants the raw text opts in with `errorFormatter({ safeProps: ["message"] })`.

Design Report §5.3 "tRPC v11 (`@fl/trpc`)" fixes the error channel's contract: "Err(e) becomes
`throw new TRPCError({ code: map[e._tag], cause: e })`, and the suite's `errorFormatter` writes
`data.fl = sanitize(e)`" — the wire form of §5.3 is core `sanitize`, and RFC-0001 §6 makes its
infrastructure rule normative: "Infrastructure tags (`NetworkError`, `DbUnavailable`, `Timeout`)
send tag + status only: `message` and props cross only when `safeProps` names them (ADR-0005)".
This note records where that rule was silently violated, and the change that closes it.

## The leak (found with a live probe during the #122 review; re-confirmed before the fix)

tRPC 11.28.3 (`packages/trpc/node_modules/@trpc/server`, `dist/asyncGeneratorDelegate-BRQGtkYG.mjs`
+ `dist/getErrorShape-CVrl8_-w.mjs`):

- `TRPCError`'s constructor: `message = opts.message ?? cause?.message ?? opts.code`;
- a non-`Error` cause is wrapped in `UnknownCauseError`, whose message is the cause's `message`;
- `getDefaultErrorShape` forwards `error.message` as `shape.message`.

So for a MAPPED infrastructure tag — `resultMiddleware({ DbUnavailable: "SERVICE_UNAVAILABLE" })`
and `err(DbUnavailable({ message: DSN }))` — the raw HTTP body's `error.message` was the DSN even
under `errorFormatter({ safeProps: [] })`, while `data.friday_friday` was `{ _tag: "DbUnavailable" }`.
Probe output BEFORE the fix (real fetch adapter, production `isDev: false`, raw response body):

```json
[{"error":{"message":"postgres://admin:hunter2@db.internal:5432/payments","code":-32603,
  "data":{"code":"SERVICE_UNAVAILABLE","httpStatus":503,"path":"db",
          "friday_friday":{"_tag":"DbUnavailable"}}}}]
```

That contradicts the RFC §6 contract: the tag's message crossed a wire channel the allowlist did
not govern, on the default path. The note #122 added to RFC-0001 §6 records the channel as open;
this change closes it.

## The change

In `packages/trpc/src/index.ts`'s `errorFormatter`, the tagged-error-cause branch now also rewrites
`shape.message` when the cause is an infrastructure tag whose message the allowlist does not admit:

- a domain tag (not an infrastructure tag) keeps tRPC's derived `message` — unchanged behavior,
  pinned by test;
- an infrastructure tag's `message` crosses `shape.message` only when `safeProps` names `message`;
  otherwise `shape.message` becomes the stand-in the problem-body channel (`toProblem`) would
  carry for the same error: the tag in words, e.g. `DbUnavailable` → `Db Unavailable` —
  `toProblem`'s `title` (its `detail` is the `message`, present exactly when the allowlist admits
  it). The branch literally reads `toProblem(clean, undefined, wireOpts).detail ?? .title`, so the
  two channels cannot drift: `status > 500` is exactly ADR-0005's infrastructure predicate
  (resolved from the same default table `sanitize` strips by), and the stand-in text is the same
  `title`/`detail` a hono/next problem body would show. An infrastructure tag with NO message gets
  the stand-in too (tRPC's derived message was `""` before, now a usable sentence);
- an app tag (a tag outside the fixed vocabulary, mapped in `resultMiddleware`) keeps its
  `message`: core `sanitize` never strips it (only the three infrastructure tags are stripped), so
  `shape.message` crossing it is consistent with `data.friday_friday` and with problem bodies.

**Unconditional, not opt-in.** The contract is not optional and the leak was on the default path —
the same reason core `/wire`'s infrastructure masking is unconditional and `safeProps` only widens
it. It remains caller-controllable through the existing `safeProps: ["message"]` knob, so no new
API and no way to re-open the leak by omission. No reason to make it opt-in was found.

Probe output AFTER the fix (same probe): `error.message` is `"Db Unavailable"`, the body contains
neither the DSN nor the host, and `safeProps: ["message"]` puts the message back on BOTH channels.

## Channels checked (a secret planted in every plausible place, asserted against the whole body)

- `shape.message` — the leak; closed as above.
- `shape.code` — tRPC's numeric JSON-RPC code derived from the adapter's own map; no error data.
- `shape.data` — `code` (the map's key), `httpStatus`, `path` (procedure path); `friday_friday` is
  core `sanitize`'s output, unchanged by this note (`cause`, non-JSON-safe props and infrastructure
  props never cross). Tests assert the raw body and its `JSON.parse(JSON.stringify(body))` carry no
  secret planted in `message`, `cause.message`, a nested prop (`detail.dsn`) or a stack-like prop.
- tRPC's `cause` chain — the serialized error member carries exactly `message`, `code`, `data`
  (asserted on the real fetch-adapter body); the cause never crosses.
- Defects (`Panic` → `InternalDefect` → `INTERNAL_SERVER_ERROR`) and unmapped tags — already the
  fixed-text envelope with masked `shape.message` outside dev (#122 tests, unchanged).
- `data.stack` — tRPC sets it only under `isDev`, and the TRPCError's stack embeds its message
  line, so in DEV a mapped infrastructure tag's message is visible there. That is tRPC's own
  trusted-dev channel, the policy the defect tests already pin ("development keeps tRPC's own
  message"); production never sets `data.stack`. Accepted, not changed.

## What a caller who relied on the old behavior should do

If you displayed `error.message` for a mapped infrastructure tag and want its raw text back, pass
`errorFormatter({ safeProps: ["message"] })` — the same opt-in that admits it to
`data.friday_friday`. Both channels then carry it, and nothing else changes. Already-released
versions keep the leak; treat their `error.message` for infrastructure tags as untrusted.

## Evidence

- Probe before/after (the bodies quoted above) through the standalone fetch adapter with a real
  `@trpc/client` `httpBatchLink`, production mode: `packages/trpc/test/trpc.test.ts`, describe
  "shape.message is the same wire channel as friday_friday".
- Size: trpc dist 884 B → 936 B (limit 1 kB, `.size-limit.json`); `toProblem` is a peer import, so
  the delta is the branch plus one import name.
