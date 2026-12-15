# 2026-12-15 — the rest of the runtime matrix: evidence and recommendation (#119)

**Status: for Eric to decide.** Written as a proposal; nothing here changes a locked decision,
and no README gains or loses a runtime claim. The one part that needed no decision — CI starting
the built example app on Node and exercising it — landed in `6f502d3` and `3771587`.

## Why this note

ADR-0004's runtime-matrix bullet left two things open: workerd/wrangler ("U — not probed") and
`examples/next-app` under Bun/Deno ("a maintainer call"). #119's first checkbox asks which
adapters and examples are runnable on Bun, Deno and workerd. On 2026-12-15 both were measured.
This note records what was seen, so that the decision is a short one. Every number below was
reproduced in a second, independent run.

## What was run (2026-12-15, macOS arm64)

Node 24.18.0, next 16.4.6, Bun 1.4.5, Deno 2.5.6, and workerd 1.20261208.1 through miniflare
5.20261208.1 (published 2026-12-10, so inside the release-age window).

### The example app, built by Node

`pnpm run smoke:example` (landed) starts the app that `next build` produced under Node and runs
11 checks over HTTP: the four pages, the route handler's 200 JSON and 404 problem+json, and the
profile form's server action called the way the browser calls it (Conflict, ValidationFailure,
and a valid submit whose redirect comes back as `x-action-redirect`). `--runtime` swaps the
command that starts the server. It is a measuring instrument, not a supported configuration.

| runtime | command that starts the server | the 11 checks | the port afterwards |
|---|---|---|---|
| Node 24.18.0 | `node <app>/node_modules/next/dist/bin/next start` | 11 pass, exit 0, 0.55 s | free |
| Bun 1.4.5 | `bun --bun <the same bin> start` | 11 pass, exit 0 | free |
| Deno 2.5.6 | `deno run -A npm:next@16.4.6 start` | 11 pass, exit 0 | free |

All three served the same Node-built `.next`. Nothing was rebuilt under Bun or Deno, and Deno
needed none of the unstable flags its own tutorial asks for.

What the vendors document (read 2026-12-15):

- Next.js names one runtime. Its installation page says "Minimum Node.js version: 20.9", and its
  self-hosting guide is about "a Node.js server, Docker image, or static HTML files".
- Bun documents running Next's dev and production servers: "Bun installs packages fast and can
  run Next.js development and production servers", with `"start": "bun --bun next start"`
  (bun.com/guides/ecosystem/nextjs).
- Deno's tutorial sets `"unstable": ["detect-cjs", "node-globals", "unsafe-proto",
  "sloppy-imports"]` because "Next.js has some dependencies that still rely on
  `Object.prototype.__proto__`" (docs.deno.com/examples/next_tutorial, last updated 2026-07-07).
- In a Worker a Next app runs through an adapter. "@opennextjs/cloudflare … lets you deploy
  Next.js apps to Cloudflare Workers", and "All minor and patch versions of Next.js 16 and the
  latest minors of Next.js 14 and 15 are supported" (opennext.js.org/cloudflare). Not probed.

### The 13 dist smokes inside workerd

`pnpm run smoke:bun` and `smoke:deno` run each package's `test/smoke.mjs` unchanged. workerd
cannot: it runs Workers from a configuration, each a module with a default-exported handler, and
it resolves nothing from `node_modules` on its own.

| mode | result |
|---|---|
| unchanged: the smoke as the Worker's only module | 0 of 13 start ("The Workers runtime failed to start … Uncaught Error: internal error") |
| with a harness | 11 of 13 pass |

The harness walked each smoke's import graph from disk, resolved bare specifiers through
`package.json` exports, inlined the modules into Miniflare's manifest, rewrote bare specifiers to
paths, and generated a wrapper whose `fetch` handler imports the UNCHANGED smoke and returns its
outcome (compatibility date 2026-12-01, `nodejs_compat`). The two failures are limits of the
smoke scripts, not shown to be limits of the libraries:

- `core`: `Error: operation not permitted, mkdir '/tmp/friday-core-dist-copy-'`. Its smoke
  copies `dist` to a temp directory and imports it from there (#62), and workerd's file system
  refused the directory.
- `hono`: "Disallowed operation called within global scope". Its smoke's top-level
  `await app.request()` constructs a `Response` while the module is still being evaluated.

What this proves: each built module graph loads inside workerd's Node compatibility layer, and
the smoke's own assertions hold there, with the imports resolved by the harness. What it does not:
that `wrangler` bundles and deploys any of them, anything about the edge rather than a local
binary, and anything about Linux.

### Prior art

Each repository's workflow files were read at `HEAD` of its default branch on 2026-12-15.

| library | non-Node runtimes in CI |
|---|---|
| hono | `ci.yml`: Deno, Bun, Bun on Windows, Fastly Compute, and workerd (`pnpm run build`, then `pnpm run test:workerd`) |
| effect | `check.yml`: the types under Deno 2.9.6; the test suite under Deno 2.9.6 and Bun 1.4.5 |
| better-auth | unit CI on Node; `e2e.yml` sets up Bun and Deno 2.6.4 |
| prisma | `ci.yml` runs an example through `vitest-pool-workers`; Bun appears as a tool in a deploy workflow |
| drizzle-orm | Bun as a tool in the release workflows; no runtime tests |
| zod, TanStack Router, OpenTelemetry JS, neverthrow | none |

The suite already tests more runtimes than most of its peers. The two that test workerd are the
two whose code is meant to run at the edge.

## Options

**The example app on Bun and Deno**

1. Leave it measured and unwired (today's state).
2. Add a Bun row and a Deno row to the non-blocking `example app` job: the same 11 checks through
   `--runtime`. No new dependency; both setup actions are already used by `runtime-matrix`.
3. Option 2, and a sentence in the example's README that it runs on Bun and Deno.

**workerd**

1. Nothing now; this note is the evidence.
2. A non-blocking job that builds one tiny Worker with `wrangler` — `@friday-friday/core` behind
   `@friday-friday/hono`'s `respond`, the shape hono's own CI tests. It is the only way to measure
   what matters and is unmeasured: bundling for deploy.
3. The 13 smokes through the manifest harness in CI (miniflare and workerd as devDependencies;
   `core` and `hono` would need Worker-shaped variants of their smokes).

## Recommendation

- **Example app: option 2.** The app serves its Node build under both runtimes with every check
  passing and no change. A red row is evidence, not a promise, and the cost is two matrix rows.
  Option 3 waits: Next's own documentation names Node only.
- **workerd: option 1** until an adapter is used in a Worker, then option 2. Option 3 would keep
  a harness alive to re-prove what this note records.
- `example app (Node)` becomes blocking like the Node dist smokes once it has been green on a few
  runs. That needs no decision beyond noticing.

## Not verified (U)

- `@opennextjs/cloudflare` with `wrangler` on the example app (not attempted).
- `wrangler`'s bundling, and `wrangler deploy`, of any package's `dist` (never run).
- `bun --bun next build` (not run; every Bun row above serves a Node-built `.next`).
- workerd on Linux, and the two failing smokes rewritten for a Worker.
- Whether Deno resolved `npm:next@16.4.6` to the 16.4.6 the repo pins: the command names it, and
  the resolved version was not inspected.
