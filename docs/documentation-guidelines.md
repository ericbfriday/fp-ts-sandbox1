# Documentation guidelines

How the `@friday-friday/*` suite documents itself: READMEs, TSDoc, examples, guides, and the
agent surface. Status: **guidance** — not a locked design decision. It implements the Design
Report's "Docs for humans and agents" clause (§6, lines 548–552) and binds humans and agents
alike; where it touches locked decisions (`IDEA.md` §4, ADRs, dated notes) those win, and
changing one still starts with a note in `docs/decisions/`.

Nothing here publishes anything. The pre-publish tiers (READMEs, TSDoc, recipes) are work we
do now; the publish-time tiers (generated reference, release notes, migration landing pages)
are sequenced behind Eric's go-ahead, like everything else.

## 1. Evidence base — what we reviewed and what we take

Reviewed November 2026: our closest peers (neverthrow, true-myth, ts-results, purify), FP at
scale (Effect, fp-ts, Arrow), and the approachability benchmarks (zod, Remeda, valibot,
ts-pattern).

| Library | We adopt | We refuse to copy |
|---|---|---|
| neverthrow | Audience-routed intro (never-used-a-Result vs get-the-value-out); the ESLint plugin in the onboarding path; changesets-style release notes with before/after code for breaking changes | Happy-path-only opening example; wiki snippets with placeholder functions (`someAesomeValue`) that can't run |
| true-myth | Ok and Err examples side by side with `// Ok(11)` output comments; functional and fluent styles taught together; TSDoc `@example` feeding a generated, searchable reference | Zero code on the README/homepage — the best example pages buried deepest |
| ts-results | The before/after opener (a throwing function callers can't trust vs a typed `Result`); expected output as comments on every example | README as the only doc — no search, no per-symbol pages, nothing verifies coverage |
| purify | With/without-try-catch comparisons; explicit TS inference-pitfall warnings | Functor/Monad/Applicative badges that gate beginners; prose-only getting-started |
| Effect | Numbered onboarding path with a time estimate; one site for the monorepo with per-package API index entries; `@example` blocks extracted and run in CI (doctest); a "starter subset" page; `LLMS.md` + raw `.md` twins | A custom docs engine (docgen+doctest is years of Effect-team effort); community-program scale (podcast, conference, playground, LSP) |
| fp-ts | One predictable page per module; deprecation pointers that name the replacement | "Teaching functional programming is out of scope" (issue #1103 is the cautionary tale); jargon-first IA; a description-less alphabetical module index ("an insurmountable task" — finding the right module) |
| zod | Literal inline error output (`✖ Invalid input…`); impact-ordered migration guide; README as business card + one tutorial; an in-repo docs parity test | Migration content hidden under a changelog URL and unlinked from the README |
| Remeda | Reference generated from JSDoc — "no function has a hand-written page"; custom JSDoc tags rendered as UI badges; dedicated docs CI | Install commands before the first line of code |
| valibot | A hero that shows the failing parse next to the succeeding one; from-X migration guides + codemod; per-page `.md` mirrors and `llms-*.txt` | Hero duplication across README and site that invites drift |
| ts-pattern | Inferred-type comments (`// state is inferred as …`) that teach the type-level payoff in place; runnable real-app demos | The 1,771-line README monolith; migration guides that exist but are linked from nowhere |
| Arrow | Learn-as-capability-tour (Quickstart → typed errors → …); an explicit "from other FP languages" section | — |

Sources: [neverthrow](https://github.com/supermacro/neverthrow) (+ its wiki/releases),
[true-myth.dev](https://true-myth.dev/) + [repo](https://github.com/true-myth/true-myth),
[ts-results](https://github.com/vultix/ts-results), [purify docs](https://gigobyte.github.io/purify/) +
[repo](https://github.com/gigobyte/purify), [effect.website](https://effect.website/) (docs v4,
[myths](https://effect.website/myths/), [docgen](https://github.com/Effect-TS/docgen)) +
[repo](https://github.com/Effect-TS/effect), [fp-ts docs](https://gcanti.github.io/fp-ts/) +
[issue #1103](https://github.com/gcanti/fp-ts/issues/1103),
[arrow-kt.io](https://arrow-kt.io/), [zod.dev](https://zod.dev/) +
[repo](https://github.com/colinhacks/zod), [remedajs.com](https://remedajs.com/) +
[repo](https://github.com/remeda/remeda), [valibot.dev](https://valibot.dev/),
[ts-pattern](https://github.com/gvergnaud/ts-pattern).

One gap worth naming: none of the ten has a cookbook/recipes layer (Remeda's mapping guides
and valibot's guides are the nearest substitutes). `docs/recipes/` (orpc.md) is already ours —
keep it growing; it is open differentiation territory.

## 2. Principles

1. **The reader is shipping an app, not learning FP.** Write for a developer inside
   Next.js/Hono/tRPC who has hit a framework boundary. Assume zero Result knowledge;
   neverthrow and ts-results win by assuming less. Category-theory vocabulary never appears
   before a GLOSSARY link (see §7).
2. **The first example shows the Err path.** The error channel is the product; a hero that
   only builds `ok(...)` undersells it (neverthrow's opening snippet is the named
   anti-pattern). valibot's hero — failing parse next to succeeding parse — is the model.
3. **Code within three sentences; imports shown; expected output as comments.** zod, valibot
   and ts-pattern all surface runnable code almost immediately. No prose-only landing
   surfaces (true-myth's homepage, purify's getting-started).
4. **One source of truth per fact.** The API reference is generated from TSDoc — never a
   hand-written reference page (Remeda's rule). Compatibility facts come from
   `package.json` + the CI `peer-floor` matrix; wire statuses from RFC-0001 §6; tag props
   from RFC-0001 §2. READMEs copy those; they never invent them.
5. **Every example is real.** No undefined helpers or imaginary data layers; snippets
   typecheck against the workspace packages (copy from tests when possible). Target state:
   CI runs them (§10).
6. **GLOSSARY.md is the vocabulary law.** Use its terms, honor its `_Avoid_` blacklists, link
   it instead of redefining.
7. **Agents are a doc audience.** `llms.txt` now; per-package notes now-ish; `llms-full.txt`
   and `.md` twins at publish time (Design Report §6; Effect and valibot both do this).
8. **Unverified claims carry `U`.** The existing repo rule (IDEA §5) applies to docs: claims
   about vendor behavior stay marked until verified against official docs or release notes.
9. **Link everything from where the reader already is.** ts-pattern's migration guides are
   orphaned repo files and effectively don't exist. Every doc must be reachable from the
   root README's documentation map or a package README.

## 3. Where docs live

| Tier | Artifact | Where | Audience | Status |
|---|---|---|---|---|
| 0 | API reference source | TSDoc in `packages/*/src` | humans (hover + future generated site), agents | complete 2026-12-12 — a doc comment on every export of every workspace (190 in 20 files; gated), `@example` on the flagship exports |
| 1 | Per-package README | `packages/*/README.md`, `tooling/eslint-plugin/README.md` | humans (GitHub, npm at publish) | complete 2026-12-12 — all 14 packages, plus `examples/next-app` and contributor READMEs for `tooling/gates`, `tooling/codemods` and `tooling/type-budget` |
| 2 | Suite landing | root `README.md` | humans | exists as a workspace map with a documentation map; the onboarding arc (§9) is publish-time |
| 3 | Recipes | `docs/recipes/` | humans | exists (`orpc.md`); the pattern for framework-pairing content |
| 4 | Terminology | `GLOSSARY.md` | humans + agents | exists; authoritative |
| 5 | Agent surface | `AGENTS.md` (root), `llms.txt`, per-package notes | agents | root + llms.txt exist; per-package notes are the plan's "per-package AGENTS docs polish" item, added on demand (#125) |
| 6 | Decision record | `docs/adr/`, `docs/decisions/`, `docs/spec/` | contributors + agents | exists |
| 7 | Release notes / migration | at publish | humans | deferred (changesets-style, neverthrow model) |

No separate beginner site, no split-out recipes repo (fp-ts-recipes' fate), no multi-version
docs toggles. Everything stays in-tree; the publish-time site weaves these tiers together
(Effect's model: concept-first guides, one section per package, generated per-package
reference).

## 4. Per-package READMEs (P0: done 2026-12-12)

The README is a business card plus one tutorial — zod (~200 lines), Remeda (83) and valibot
(94) all hold that line; zod v3's mega-README was the failure they reacted against. Budget:
**≤ ~150 lines** per package. A README that needs more says why here. The list so far:
`packages/core/README.md` (438 lines — core carries the whole suite's vocabulary and keeps
every template section), `packages/trpc/README.md` (197 lines — two channels, a tag table
and an outcome table) and `tooling/eslint-plugin/README.md` (294 lines — one section per
rule, each with its flagged and clean pairs). The eleven other package READMEs run 84–160
lines. `tooling/gates`, `tooling/codemods` and `tooling/type-budget` are contributor manuals,
not held to it.

### Template

```markdown
# @friday-friday/<name>

<One sentence naming the framework boundary this package guards — the job, not the
category. Anti-pattern: "a library for functional programming.">

<!-- llms - `@friday-friday/<name>` — <the package's llms.txt entry, verbatim, on this one physical line (§10)> -->

## Try it

<Hero snippet per §6: real imports, Ok AND Err, expected output as comments,
type-level payoff as an inferred-type comment. ≤ ~20 lines, runs as written.>

## Install

<One line, peers included — e.g. `pnpm add @friday-friday/hono hono
@friday-friday/core @friday-friday/schema` (ADR-0006: core is a peer of every adapter;
schema is a peer of the adapters that import it — name it only when the package does). Vendors-in-tests-are-devDeps is a repo fact, not a README topic.>

## Compatibility

| peer | range | floor tested by CI |
<copied verbatim from package.json + the peer-floor matrix row (decision
2026-11-19-peer-floors.md). What the tests actually run gets an honest note — e.g. hono
5.x is verified by a non-blocking CI job but stays outside the peer range until the
maintainer widens it (#118).>

## Errors

<Tag table per §8 for every error union the package can produce or forward.>

## API

<One line per export — enough to choose, not to use; detail lives in TSDoc (§5).
This section never grows into a hand-written reference.>

## When not to use this

<The boundaries — e.g. next/client is for client-thrown errors only (decision
2026-11-19-next-client-thrown-only.md); want client-side error inference? that's the
tRPC adapter's data channel, not this package.>

## Traps absorbed

<Bullets citing the research-doc section for each framework trap this package absorbs
(existing repo rule: trap-absorbing behavior cites its source — Design Report §5.x).>

## Further

<Links: GLOSSARY.md, the module's RFC/ADR/decision notes, docs/recipes/ entries,
examples/next-app when relevant. Everything the reader needs is one hop from here.>
```

The `<!-- llms … -->` line under the pitch is the package's llms.txt entry itself (§10): one
physical line, the entry text verbatim between `<!-- llms ` and ` -->`, blank line above and
below. The comment is invisible when the README renders, so the pitch and the entry are edited
in one place and `pnpm run docs:llms` generates the `## Packages` list of `llms.txt` from them;
`test/llms.test.ts` fails when the committed file is not what the READMEs generate. Examples
carry the line under their directory instead of a package name (`examples/next-app`).

### Worked example: `packages/hono/README.md`

A sketch of the template, not a copy. The landed file is `packages/hono/README.md`; where
the two differ the file is right — it is the one the doc gate holds.

```markdown
# @friday-friday/hono

Return Results from Hono handlers with status-literal typing (the hc client infers
`res.status` as a narrow union), RFC 9457 problem bodies, Standard Schema validation,
and a defect-proof onError.

## Try it

```ts
import { err, NotFound, ok, type Result } from "@friday-friday/core"
import { respond } from "@friday-friday/hono"
import { Hono } from "hono"

type User = { id: string; name: string }

const users: Record<string, User> = { u1: { id: "u1", name: "Ada" } }

const getUser = (id: string): Promise<Result<User, NotFound>> =>
  Promise.resolve(users[id] ? ok(users[id]) : err(NotFound({ id })))

const app = new Hono().get("/users/:id", (c) =>
  getUser(c.req.param("id")).then((r) => respond(c, r, { NotFound: 404 } as const)),
)
// Ok(user)      -> 200, c.json(user)
// Err(NotFound) -> 404, application/problem+json (RFC 9457 problem body)
// an hc<typeof app> client infers res.status as 200 | 404
```

## Install

pnpm add @friday-friday/hono hono @friday-friday/core @friday-friday/schema

## Compatibility

| peer | range | floor tested by CI |
|---|---|---|
| hono | `^4.10` | 4.10.0 (peer-floor matrix; devDep pin 4.13.27) |
| `@friday-friday/core` / `@friday-friday/schema` | `workspace:^` | workspace |

## Errors

| tag | props | `/wire` status | owner |
|---|---|---|---|
| (whatever `E` you return) | per RFC-0001 §2 | from your `statuses` map | — |
| `ValidationFailure` | `issues` | 422 (from `sv`) | `@friday-friday/schema` |
| `InternalDefect` | — | 500 (unmapped tag, or a defect) | core `/wire` |

## API

- `respond(c, r, statuses)` — Ok to `c.json(v, 200)` (`Ok(undefined)`: a 200 with an empty
  body, on both hono 4 and 5), each Err tag to its literal status as a problem body; an unmapped
  tag at runtime is a 500 `InternalDefect`.
- `problem(e, status)` — the RFC 9457 body for a tagged error.
- `sv(target, schema)` — Standard Schema validation; failures answer 422 `ValidationFailure`.
- `onErrorHandler({ report })` — HTTPException passes through (status AND headers); every
  other throw becomes a fixed-message 500 `InternalDefect`, original goes to `report`.

## When not to use this

Client-side error-type inference is the tRPC adapter's data channel, not Hono's; Hono's
channel is problem+json + `reconstruct` on the client.

## Traps absorbed

- hc infers only from chained routes and literal statuses; `c.json(x, status as number)`
  collapses the union (Design Report §5.2).
- onError header loss; rc-line onError composition changes (Design Report §5.2, marked U
  there — tested here).

## Further

GLOSSARY.md · RFC-0001 §5–§6 · docs/decisions/2026-11-19-peer-floors.md ·
docs/recipes/orpc.md
```

(The hero above doubles as the package's `@example` for `respond` — one snippet, three homes:
README, TSDoc, future site. valibot's drift lesson: when a snippet lives twice, generate one
from the other rather than editing both.)

## 5. TSDoc in `src` — the API reference's single source

The suite's strongest existing doc artifact is the module header (constraints, traps
absorbed, RFC/ADR/issue citations). Keep that style; extend it down to exports:

- **Every export gets a doc comment before it lands** (PR rule). First sentence = what it
  does at a boundary; then traps, each citing its source (Design Report §5.x, RFC-0001 §x,
  #N) — the convention the best current docs (`toPanic`, `taggedError`) already follow.
- ~~**Close core's gap list first**, most-used primitives in order: `ok`, `err`, `map`,
  `mapErr`, `andThen`, `orElse`, `match`, `matchTag`, `unwrapOr`, `pipe`, `flow`, then the
  types (`Ok`, `Err`, `AsyncResult`, `TaggedError`).~~ Done 2026-12-12, core first, then
  every adapter and the plugin. The order stays the rule for a new package: document what
  a reader meets first.
- **`@example` on flagship exports**: runnable, both paths, `// =>` expected outputs (the
  true-myth/zod style). Not needed on trivial aliases or re-export shims.
- **`{@link}` for cross-references** in addition to prose citations — `packages/next/src`
  shows the pattern (`{@link resultBoundary}`).
- **Deprecations always name the replacement** ("use X instead") — fp-ts's best-loved docs
  feature.
- **`@since`**: add at first publish; until then omit (nothing is versioned).
- **The generated reference (publish time) is typedoc-class tooling, never a custom engine**
  (Effect's docgen is years of investment we don't copy) and **never hand-written pages**.
  The index lists every module with its one-line README pitch — never fp-ts's bare
  alphabetical list.

## 6. Example rules (every doc, every snippet)

1. Imports shown, real package names (`@friday-friday/core`, never `core` or a placeholder);
   repo import order: core, then the adapter, then the vendor.
2. The first example in any doc shows an Err being built or handled, not only `ok(...)`.
3. Expected output as comments — `// Err(NotFound)`, `// 404 application/problem+json` — and
   the type-level payoff as an inferred-type comment (`// res.status: 200 | 404`,
   ts-pattern's signature move).
4. No imaginary helpers: every function and type in a snippet is defined in it or imported
   from a real package. A "your data layer" stand-in is a two-line `const` with real data,
   never an undefined `insertIntoDb`.
5. Snippets typecheck against the workspace packages, and the doc gate compiles every one of
   them (§10). Copy from tests when possible — CI runs those too.
6. Show the boundary, not just the call: where sanitize/problem/`reconstruct` behavior is the
   point, the snippet shows what crosses the wire (`cause` never does).
7. Framework code in examples matches the framework's own idiom of the peer floor we test
   (a next example must typecheck against next 16.3, not just latest).

## 7. Terminology and tone

- GLOSSARY.md is authoritative; its `_Avoid_` blacklists are binding in all docs (never
  "Either", "Left/Right", "Task", "exception" — say Result, Ok/Err, AsyncResult, tagged
  error).
- "Monad", "functor", "applicative" never appear outside glossary definitions. One-line
  Rust/Swift analogies ("like Rust's `Result`") are welcome as asides — that anchor is the
  one thing neverthrow, ts-results and true-myth all share.
- Frame from the framework outward: "your Hono handler returns a Result", not "the Either
  chain".
- Tone of the existing module headers — dense, evidence-citing, no marketing — is the house
  voice. Keep it.
- The `U` marker applies (principle 8): e.g. "hono 5 under Bun / Deno / workerd" stays
  marked until run (docs/decisions/2026-12-12-hono-5.md).

## 8. Error-union tag tables

Design Report §6: "Every error union is documented as a table of tags." Format is
RFC-0001 §2's fixed-vocabulary table, and the table lives wherever the union is introduced:

| tag | props | `/wire` default status | owner |
|---|---|---|---|
| `NotFound` | `resource?`, `id?` | 404 | core |

- Core's table is the fixed vocabulary (RFC-0001 §2 is the source; READMEs and TSDoc copy
  it).
- Adapter tables list their unions including forwarded tags, with the owner column making
  ADR-0005's one-owner rule visible (`NetworkError` appears in `@friday-friday/http`'s
  table, owned by core, imported from there).
- App-facing guides teach the same shape for app tags: every `taggedError` a codebase
  declares gets a row.

## 9. Onboarding arc and "coming from" content (publish-time, sketched now)

A numbered path with time estimates (Effect's move), anchored on the example app we already
have:

1. **Result and `pipe`** (~10 min) — `ok`/`err`/`map`/`andThen`/`match`, both paths, outputs
   as comments.
2. **Tagged errors and the fixed vocabulary** (~10 min) — `taggedError`, the RFC-0001 table,
   why `instanceof` is banned (structural `.is()`, duplicate-copy survival).
3. **One boundary, end to end** (~20 min) — `examples/next-app`'s profile form: action →
   `ValidationFailure` → field errors; loaders with `orNotFound`/`orRedirect`.
4. **The wire** (~10 min) — `sanitize`/`toProblem`/`fromWire`/`reconstruct`; why `cause`
   never crosses.

Plus:

- **A starter-subset page** (Effect's "myths" answer to learning curve): ~10 exports — `ok`,
  `err`, `pipe`, `map`, `andThen`, `match`/`matchTag`, `tryAsync`, plus one adapter call —
  cover most apps; everything else is opt-in.
- **"Coming from" pages** (Arrow's explicit section; valibot's seven): from neverthrow (the
  codemod in `tooling/codemods` lands here, with its REVIEW-flag semantics documented on the
  same page), from bare try/catch, from zod-only apps (your schemas stay yours — schema is a
  thin layer), from Effect (the bridge package).
- **An FAQ**: why not throw (sentinels are control flow — the triage rules); isn't this just
  promises (AsyncResult: rejections only for defects); what does it cost (the size budgets
  are the receipts: core ≤ 3 kB, adapters ≤ 2 kB min+gz).

## 10. Keeping docs honest

Status of 2026-12-14: the three target gates below are built.

Now (PR checklist, mirrors CONTRIBUTING's review axes):

- New export → doc comment (§5). New tag → a row in every table that union appears in (§8).
- Peer range change → README compatibility table mirrors `package.json` and the CI
  peer-floor row, or the PR doesn't merge.
- The package README exists, its hero shows an Err, and its `<!-- llms … -->` line under the
  pitch is the package's llms.txt entry (`pnpm run docs:llms` regenerates the list from it).

Single-sourcing rules exist because drift was already in the tree when this guidance was
written. Both cases are fixed and kept as the examples that motivated the rule:

- ~~`packages/hono/src/index.ts` still documented `^4.10 || ^5.0.0-0`~~ while the peer-floors
  decision (#109/#113) had narrowed `package.json` to `^4.10` and banned `||` ranges. Fixed
  2026-12-12 (#118); kept here as the example that motivated the rule.
- ~~`llms.txt`'s Status line ("Phase 5 remainder: effect bridge, codemods…") lags the actual
  state (README/AGENTS.md: phase 5 code scope complete).~~ Fixed 2026-12-12. It lagged
  because the file is hand-maintained — the last gate below.

Target gates (idiomatic to this repo — `tooling/gates` already fails CI for missing size
budgets and smokes):

- ~~A **docs-coverage gate**~~ **Built 2026-12-12.** `tooling/gates/src/doc-coverage.ts`
  lists every export without a doc comment (`pnpm run docs:coverage [<file>…]`), and
  `test/doc-coverage.test.ts` fails `pnpm test` on one.
- ~~**Example extraction**~~ **Built 2026-12-12.** `tooling/gates/src/doc-snippets.ts`
  (`pnpm run docs:check [<file>…]`) typechecks every fenced `ts` block of a README as one
  module and every TSDoc `@example` as its own; `test/doc-snippets.test.ts` runs it over the
  real tree in `pnpm test`. It compiles code, not the comments around it — a false
  `// r: Result<…>` comment still passes — so expected outputs are run against the real code
  when they are written.
- ~~**llms.txt derived, not hand-maintained**~~ **Built 2026-12-14.** `tooling/gates/src/llms.ts`
  (`pnpm run docs:llms`; `--check` verifies without writing) generates llms.txt's `## Packages`
  list — its membership, its order, and its entries' text — from what it reads: the AGENTS.md
  package map gives the membership and the order, and each workspace's README gives its entry's
  text, the `<!-- llms … -->` line under its pitch (§4). `test/llms.test.ts` fails `pnpm test`
  when the committed file is not exactly what the READMEs generate. Still hand-written: every
  entry's text itself (it lives in its README, next to the pitch it summarizes) and every other
  section of `llms.txt`.

## 11. Rollout order

Status of 2026-12-12; P2's line updated on 2026-12-14 and again on 2026-12-15; in bold at the end of each tier.

- **P0 — READMEs** (the gap everything else hangs on), in dependency order: `core` →
  `schema` → `next` → the ten adapters → `tooling/eslint-plugin` → a short
  `examples/next-app` README pointing at the future onboarding arc. **Done.**
- **P1 — core TSDoc**: the §5 gap list, then `@example` on flagship exports. **Done**, and
  extended to every adapter and the plugin; the doc-coverage gate (§10) holds the line.
- **P2 — agent surface**: per-package AGENTS notes (the plan's "per-package AGENTS docs polish"
  item). llms.txt regeneration is done (§10, 2026-12-14). **Waits on a request:** #125 is
  `ready-for-human` and names no package, so notes are added on demand (2026-12-15).
- **P3 — publish-time** (behind Eric's go-ahead): generated reference, site + `.md` twins +
  `llms-full.txt`, changesets-style release notes, the migration landing page for the
  codemod. **Open.**
