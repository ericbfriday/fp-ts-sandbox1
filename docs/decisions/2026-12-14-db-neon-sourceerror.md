# 2026-12-14 — Neon's serverless driver puts a fetch failure's original on `sourceError`, which db's `cause` walk never reads

**Status: proposed (awaiting Eric) at the time; decided 2026-12-15 — see below.** Nothing in the
tree changed when this was written: this slice's fixtures, tests and doc comments only restate
what the mapper did before the fix and what the vendor's shipped code says, and the fix was
prototyped only by a reverted edit. This note is the decision first, as the plan's
"Found while documenting" row asks.

**Decision (2026-12-15).** Eric mapped it: option 1, the generic `sourceError` walk, applied
verbatim (`findCoded(node["cause"] ?? node["sourceError"], pick, depth + 1)`, the 5-hop bound
kept), and delegated the budget call to the agent — db's gate in `.size-limit.json` went from
1 kB to 1.1 kB, which covers this fix and the `P2011` mapping of
`2026-12-15-db-prisma-not-null.md` together (1027 B min+gz measured at the landed tip). The
false-positive surface of the generic walk (any node's `sourceError`) was taken over the
name-gated variant's extra bytes and second hardcoded vendor class name.

## What was found (2026-12-14)

Two of #120's unverified (`U`) driver shapes were settled by reading the vendors' shipped code, and
the reading turned up one real gap. Facts F1–F3 below were read, not provoked against a server;
the Node fetch shape was measured locally.

**Neon, two transports** (`@neondatabase/serverless` 1.2.2, registry `latest`, published
2026-11-27T12:04:17Z, read from the `npm pack` tarball; `index.d.ts` 834–854, `index.js` a single
minified bundle):

- The driver exports two error classes (`index.js:1218`): its own `NeonDbError` and the bundled
  pg's `DatabaseError` (devDependency `pg` 8.8.0). `NeonDbError` is a native `class … extends Error`
  whose every pg-style field is an OWN property: `name` (`"NeonDbError"`), `severity`, `code`,
  `detail`, `hint`, `position`, `internalPosition`, `internalQuery`, `where`, `schema`, `table`,
  `column`, `dataType`, `constraint`, `file`, `line`, `routine`, `sourceError` — the constructor
  assigns each in that order (`index.js:1263–1266`).
- **HTTP transport** (`neon()` → `execute`, `index.js:1311–1317`): a response status 400 is mapped
  onto `NeonDbError` by copying the body's pg-style keys — `["severity","code","detail","hint",
  "position","internalPosition","internalQuery","where","schema","table","column","dataType",
  "constraint","file","line","routine"]` (`index.js:1268`) — so a unique violation arrives with
  `code` = the SQLSTATE, `constraint` = the constraint name, `column` = the column name, `detail`
  carried. A throwing `fetch` is different: the catch does
  `let N=new q(\`Error connecting to database: ${G}\`);throw N.sourceError=G,N` (`q` is the class,
  minified) — the original error lands on **`sourceError`**, `cause` is never set (the four
  constructor calls on the HTTP path take the message only), and `code` stays `undefined`. Any
  other non-2xx status throws a message-only `NeonDbError` (`Server error (HTTP status …): …`),
  no field set.
- **WebSocket transport**: the bundled pg parses the server's `ErrorResponse` into pg's own
  `DatabaseError` with pg-style names (`s.severity=t.S,s.code=t.C,s.detail=t.D` … `s.constraint=`
  `t.n` …, `index.js:953–956`) — exactly the shape the repo captured from pg 8.23.1, which the
  existing pg fixtures stand for. No code on that path converts it to `NeonDbError` (all twelve
  construction sites — `new q(` in the minified bundle — are six connection-string and parameter
  checks, four on the HTTP path and two auth-token errors); WebSocket-level failures are plain
  `Error`s (`index.js:410`) or the raw error event re-emitted (`index.js:401–402`).
- Node 24.18.0 (measured against a refused loopback port): `fetch` throws
  `TypeError("fetch failed")` with own `stack, message, cause`; `cause` is the socket error
  `Error("connect ECONNREFUSED 127.0.0.1:<port>")` with own `stack, message, errno, code, syscall,
  address, port` — the shape the repo already captured from Node's `net`.

**What the mapper does with all that** (each line of it pinned by a test this slice adds):
`NeonDbError` with `code: "23505"` +
`constraint` + `detail` + `table` → `Conflict { constraint: "users_email_key" }`; `code: "57P01"` →
`DbUnavailable`; message-only (the non-400 path) → `null`. The gap: a `NeonDbError` carrying a
fetch failure (`sourceError` → `TypeError("fetch failed")` → `cause` → `ECONNREFUSED`) maps to
**`null`** — `findCoded` (`packages/db/src/index.ts`) walks `cause` up to 5 hops and never looks at
`sourceError`. The SAME chain hung on `cause` maps to `DbUnavailable`. So a lost connection over
Neon's HTTP transport surfaces as a defect — the caller's 500 lane — where every other driver's
connection failure maps to `Err(DbUnavailable)`, the 503 lane.

The slice that carries this note pinned the other findings with fixtures and tests
(`packages/db/test/_fixtures.ts`, `db.test.ts`): the HTTP 400 unique violation, the HTTP 400
57P01, the non-400 failure, and Prisma 6's two further `meta.target` shapes (below). Zero runtime
change: `packages/db/src` gained doc-comment lines only (proved by a token-level diff against
`210b894`).

**Prisma 6's `meta.target`, read from the engine source** (no server): the Rust query engine at
the commit of Prisma 6.19.3 (`@prisma/engines@6.19.3` → `@prisma/engines-version@7.1.1-3.
c2990dca591cba766e3b7ef5d9e8a84796e47ab7`) defines
`pub enum DatabaseConstraint { Fields(Vec<String>), Index(String), ForeignKey, CannotParse }`
(`#[serde(untagged)]`, `libs/user-facing-errors/src/query_engine/mod.rs:7-14`), and
`UniqueKeyViolation { #[serde(rename = "target")] pub constraint: DatabaseConstraint }` with
`#[user_facing(code = "P2002", …)]` (same file, 62-68). `KnownError::new` sets
`meta: serde_json::to_value(&inner)` (`libs/user-facing-errors/src/lib.rs:50-56`), so what this
struct contributes to `meta` is `target` and nothing else. On PostgreSQL, quaint parses the
violation's `detail` text into `DatabaseConstraint::fields(...)`, falling back to
`DatabaseConstraint::CannotParse` when the text does not parse
(`quaint/src/connector/postgres/error.rs:51-58`); on MySQL, 1062 maps to
`DatabaseConstraint::Index(<index name>)`, with the same fallback
(`quaint/src/connector/mysql/error.rs:25-34`). So on PostgreSQL `meta.target` is an array of
field names, or — untagged `CannotParse`, either connector's fallback — serialized as `null`
(that last step follows from serde's untagged serialization; it was not provoked); the plain
index-name string is MySQL's shape. The mapper reads all three structurally (array → `field`,
string → `constraint`, `null` → neither), measured: `meta: { modelName, target: null }` →
`Conflict {}`, `meta: { target: "users_email_key" }` → `Conflict { constraint: "users_email_key" }`.

## Why Neon does this (read from the shipped source)

The HTTP transport is a thin fetch wrapper: `execute` POSTs the query and translates the response.
For a 400 it has a body to copy fields from; for a thrown `fetch` it has only the thrown error, and
the catch keeps it on the field the class declares for that (`index.d.ts:852`,
`sourceError: Error | undefined`), assigned right before the throw (`index.js:1311`). Nothing on
the HTTP path sets `cause`: its four constructor calls take the message only, so the `cause` slot
the mapper walks stays empty. The WebSocket path never produces a `NeonDbError` at all — pg's
`DatabaseError` and plain `Error`s ride up as themselves. That is the whole mechanism: the driver
keeps the original on its own named field, and our structural walk, which reads `code` down
`cause`, has no reason to look there.

## What the spec says

- IDEA §4.2 ("Errors are plain data"): "`cause` stays server-side and is stripped before any
  boundary." The gap does not touch that — the original rides nowhere today (it is not even on
  `cause`); the issue is which tag the caller receives.
- RFC-0001 §5 item 3: "`cause` never crosses a boundary. Sanitizers drop it and non-JSON-safe props
  before serialization." Unaffected: mapping or not mapping does not change what would cross.
- RFC-0001 §6 (Problem Details mapping): "`DbUnavailable→503`" among the default suggestions, and
  "Infrastructure tags … send tag + status only" (ADR-0005).
- RFC-0001 §2's table has the row "`DbUnavailable` | core | none (db produces it from connection
  failures) | 503", and ADR-0005 (the fixed vocabulary) says "Infrastructure tags cross the wire as
  tag + status only (Eric, 2026-11-18, #87)". The spec fixes the vocabulary and its wire treatment; it
  does not say in so many words that every connection failure must map. What it commits is the db
  package's own contract, stated in the module header ("Connection failures map to `DbUnavailable`
  with no props (#88, #99)") and the README's traps ("A dead database surfacing as a crash or an
  unmapped `Error` — connection failures map to `Err(DbUnavailable)`, a data value your handler can
  answer with a 503"). Today's gap breaks that contract for one driver path: a dead connection that
  every other driver turns into a 503 turns into a 500-as-defect for Neon over HTTP.

## The prototype (a reverted edit; never in the tree)

The smallest fix: `findCoded` also descends into `node["sourceError"]`, keeping the 5-hop limit and
the depth-bounded cycle safety the function already has (`cause` is preferred when both exist):

```diff
   const node = asProbe(e)
   if (node === null || depth > MAX_CAUSE_DEPTH) return null
   const code = pick(node)
-  return code !== undefined ? [node, code] : findCoded(node["cause"], pick, depth + 1)
+  return code !== undefined ? [node, code] : findCoded(node["cause"] ?? node["sourceError"], pick, depth + 1)
 }
```

Measured 2026-12-14 in this slice's own worktree, each variant applied as that one edit (dprint
keeps it on one line), built, measured, then reverted — with the repo's own `tsdown` + size-limit
entry: the budget's metric, minified and gzipped, with `@friday-friday/core` and
`@friday-friday/schema` ignored. Commands: `pnpm run build`, `size-limit --json` for the exact
bytes (the number `pnpm run size` compares with the 1 kB limit), `vitest run packages/db`:

- with this line, the fetch-failure chain (`NeonDbError.sourceError` → `TypeError("fetch failed")`
  → `ECONNREFUSED`) maps to `DbUnavailable({ cause: <the NeonDbError> })`. With the gap-pinning
  test's expectation flipped to that, the db package's whole suite passes, 116 of 116, and so does
  the whole `pnpm test` (60 files); run as this slice pins it, exactly that one test fails
  (1 failed, 115 passed);
- a second variant, descending into `sourceError` only on a node whose `name` is `"NeonDbError"`
  (`node["cause"] ?? (node["name"] === "NeonDbError" ? node["sourceError"] : undefined)`, which
  dprint wraps onto three lines), gives the same two results: flipped, 116 of 116; as pinned, 1
  failed and 115 passed;
- size, each variant over this slice's own tree:

  | variant | size-limit (min+gz) | vs 1 kB budget | raw `dist/index.js` |
  |---|---|---|---|
  | this slice, no fix | 995 B | 5 B under | 11914 B |
  | generic `sourceError` walk | 1003 B | **3 B over** | 11937 B |
  | `name === "NeonDbError"`-gated walk | 1017 B | **17 B over** | 11981 B |

  On the budget's metric the generic walk costs 8 B and the gated one 22 B, and `pnpm run size`
  fails on both (size-limit exits 1). The raw column is not the budget's metric: the build keeps
  TSDoc in the JS, so it counts this slice's longer comments (11155 B before them). They are
  dropped before gzipping, so this slice leaves the 995 B unchanged (measured before and after).

## Options, with their true cost

1. **The generic walk (the prototype above).** Restores the contract: a lost Neon connection is a
   503 lane like every other driver's. Cost: +8 B — and the 1 kB budget does not hold
   (`size-limit` exits 1), so it ships only with option 4 or a deliberate budget waiver. Risk: it
   walks a property named `sourceError` on ANY node of a chain — the name is generic enough that an
   application's own error could carry one (an ORM, a wrapper, a telemetry shim), and a matching
   `code` anywhere under it would newly map where today it returns `null`.
2. **The name-gated walk.** Same behavior for Neon, near-zero false-positive risk: `sourceError` is
   read only on a node whose `name` is `"NeonDbError"`. Cost: +22 B, also over budget (by 17 B);
   and it hardcodes a second vendor class name into a vendor-free package — though not a first:
   `prismaCode` already reads `node["name"] === "PrismaClientInitializationError"` for one scoped
   case. Fragility cuts the other way, too: a Neon rename of the class silently unmapping again.
3. **Document only (this slice's state).** Zero bundled bytes, zero behavior change. The README, the module
   TSDoc and the plan now say exactly what happens: a Neon HTTP fetch failure returns `null` and the
   caller's defect lane answers 500. The user-visible miss stays: an outage of the network between
   app and Neon is triaged as a bug (500) instead of an infrastructure retry (503), and no `is()`
   guard answers it.
4. **Raise the budget.** 995 B of 1 kB leaves 5 B of headroom; the smallest fix costs 8. Raising
   the ceiling for `@friday-friday/db` (e.g. to 1.1 kB) is honest — the budget's job is to force a
   decision at exactly this kind of moment — but it weakens the wall for every future db change,
   and it is Eric's line to draw, not a drive-by. For scale: the rule the repo writes down is
   "adapters ≤ 2 kB of their own code" (IDEA §8, `CONTRIBUTING.md`); db's entry is 1 kB. The other
   open db fix, mapping Prisma's `P2011`, needs the same raise — measured together on 2026-12-15,
   this walk and that mapping are 1027 B (`2026-12-15-db-prisma-not-null.md`).
5. **Rejected: reading the message text** ("Error connecting to database: …") — codes are read, not
   messages (#99); this exact text on any other error would map too, and the one message-read
   exception (Prisma 6's lazy connect) is scoped to a named class for that reason.

## Decided (was: for Eric to decide)

- Option 1, 2, or 3 — and if 1 or 2, whether the budget moves (option 4), and by how much. The
  budget question is shared with `2026-12-15-db-prisma-not-null.md`: one number settles both.
- Whether the false-positive surface of the generic walk (any node's `sourceError`) is acceptable,
  or the name gate is worth its extra bytes and the second hardcoded vendor name.
- Whether the WebSocket transport's plain-`Error` failures (no `code`, e.g. the all-attempts-exhausted
  message) should map at all — today they do not, and this note does not propose them; they are the
  same class as pg's codeless errors, deliberately unmapped (#99).

## Not verified (U)

- The WebSocket transport was READ (`index.js:953-956`, `index.js:401`, `index.js:410`), not run:
  no Neon endpoint was ever contacted, and no WebSocket to any Postgres was opened.
- Neon over HTTP was exercised only as fixtures built from the shipped source; the 400-body key
  copy and the fetch-failure catch were never observed against a real Neon gateway, and the
  non-400 message-only shape is read from the code, not received.
- The `null` `meta.target` (untagged `CannotParse`) follows from serde's serialization of an
  untagged enum; it was not provoked, and no Prisma client rendering of that case was observed
  (the mapper reads no message, so only `target` matters to it).
- Prisma engines other than 6.19.3's commit, and `@neondatabase/serverless` other than 1.2.2, were
  not read; both vendors move fast.
- The size numbers are this machine's (Node 24.18.0, the repo's pinned tsdown/size-limit versions)
  and one build per variant; the budget comparison, not the exact byte, is the decision input.
- The prototype was run under Vitest on Node 24.18.0 only — no Bun/Deno leg, and the example app
  was not rebuilt against it.
