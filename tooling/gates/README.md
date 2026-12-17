# tooling/gates

The repo's gates live here: the scripts that fail CI when a package or subpath misses something the
docs promise (a dist smoke, a size budget, a source condition, a publishable manifest), and the
gate-coverage tests that pin both the packages and the gate scripts themselves. Plain directory, not
a workspace package — no `package.json`, nothing packs or ships it (`notShipped` in
`src/publish-gate.ts`, #44 decision 8).

Two halves:

- `test/*.test.ts` — the gate-coverage tests (#43). They read the workspace manifests, the root
  `package.json` scripts and `.github/workflows/ci.yml`, and fail when a package, subpath or script
  is added without the wiring the docs claim covers it.
- `src/*.ts` — seven gate CLIs, each wired to a root `pnpm run` script.

## At a glance

| gate                       | command                                            | blocks where                                                                                                      |
| -------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| gate-coverage tests        | `pnpm test`                                        | `pnpm run ci`; CI `test` job                                                                                      |
| dist smokes under Node     | `pnpm run smoke` (each package's `test/smoke.mjs`) | `pnpm run ci`; CI `size` job                                                                                      |
| source-condition smoke     | `pnpm run smoke:source`                            | `pnpm run ci`; CI `size` job, right after `pnpm run smoke`                                                        |
| publish gate               | `pnpm run pack:check`                              | `pnpm run ci`; CI `publish-check` job                                                                             |
| runtime matrix (Bun, Deno) | `pnpm run smoke:bun`, `pnpm run smoke:deno`        | CI `runtime-matrix` job only — non-blocking (`continue-on-error: true`) and not in `pnpm run ci`                  |
| example app over HTTP      | `pnpm run smoke:example`                           | CI `example-app` job only — non-blocking (`continue-on-error: true`) and not in `pnpm run ci`                     |
| doc snippets               | `pnpm run docs:check [<file>…]`                    | the CLI is for authoring; the same check over the real tree runs inside `pnpm test` (`test/doc-snippets.test.ts`) |
| doc coverage               | `pnpm run docs:coverage [<file>…]`                 | the same check over the real tree runs inside `pnpm test` (`test/doc-coverage.test.ts`)                           |
| llms.txt package list      | `pnpm run docs:llms [--check]`                     | the same check over the real tree runs inside `pnpm test` (`test/llms.test.ts`)                                   |

The "blocks where" column is read from `package.json#scripts` and `.github/workflows/ci.yml` — and
the gate-coverage tests hold both files to it, so renaming a script or dropping a workflow step fails
`pnpm test` too.

## Gate-coverage tests (`pnpm test`)

`test/gates.test.ts` and its siblings assert, against the real workspace: every `packages/*` package
has a `test/smoke.mjs` that imports every dist export entry; every built export entry has a
`@friday-friday/source` target naming an existing `./src/*.ts`; every dist entry has a
`.size-limit.json` budget that ignores the package's peers; suite packages are peers
(`workspace:^`) plus devDeps (`workspace:*`), never `dependencies`; every workspace manifest carries
`repository.directory` and a `publishConfig.exports` that matches `stripSource(exports)`; framework
peer ranges have no `||` and a CI `peer-floor` row at their lower bound; the root scripts and the CI
workflow run each gate in the documented order; every tooling directory is either shipped
(`shippedTooling`) or listed in `notShipped` with a reason; the AGENTS.md package map names every
package and public subpath; llms.txt's `## Packages` list is exactly what the workspaces' READMEs
generate (`test/llms.test.ts`); and every pure annotation
(`/*#__PURE__*/`) under `packages/*/src` sits directly before a call or a `new` expression, where a
bundler can use it — anywhere else it marks nothing. The build itself refuses one: every
`tsdown.config.ts` lists `src/strict-annotations.ts`, which turns Rolldown's `INVALID_ANNOTATION`
warning into a failed build, with the file and line. The gate-coverage test is the quicker check
and says where it is known to differ from the build.

A failure here is the point: you added a package or subpath and skipped a step of
[Adding a package](#adding-a-package) below. The assertion message names the missing wiring.

One test pins a behaviour rather than wiring: `test/lint-directives.test.ts` runs the real oxlint
and ESLint, each once and with a minimal config, over a probe of its own, and fails when either
stops treating a disable directive the way `DEVELOPER.md`'s "Lint directives" says (added
2026-12-15, when those sentences were corrected: they had said each tool errors on the other's
unknown rule ids, and to stack the two directives).

## `pnpm run smoke:source` — src loads under plain Node (ADR-0002)

Needs `pnpm run build` first. For every `packages/*` export entry with an `@friday-friday/source`
target (all packages but `@friday-friday/next`, which has no `exports` map to resolve `next/*` with),
a child plain Node 24 — type stripping, no loader, no tsconfig — imports the entry from the
package's own directory under `--conditions=@friday-friday/source`, and where the entry also has a
built `default` target, the source module must export exactly the names dist exports.

Real output (trimmed to the shape):

```text
ok   @friday-friday/core (30 exports)
ok   @friday-friday/core/wire (5 exports)
...
skip @friday-friday/next: next@16.4 ships no `exports` map, so plain Node ESM cannot resolve ...
```

Failures and fixes:

- ``<name>: <…>/dist/index.js is missing (run `pnpm run build` first)`` — run `pnpm run build`.
- `<name>: does not load from src` with `ERR_MODULE_NOT_FOUND` — almost always a relative import
  naming `.js` while only a `.ts` file exists on disk: Node's type stripping reads no tsconfig, so
  relative specifiers must name the file (`./internal.ts`, never `./internal.js`). A gate-coverage
  test enforces the same rule over all `src`/`test` files.
- `<name>: src exports [a, b] but dist exports [a, b, c]` — rebuild first; if a stale `dist` isn't
  the cause, the entry's public surface genuinely differs between src and dist. Fix the source.

## `pnpm run pack:check` — the tarball is publishable (#65)

Needs `pnpm run build` first. For every `packages/*` package plus `tooling/eslint-plugin`
(`shippedTooling`): `pnpm pack` into a temp dir (which rewrites `workspace:` ranges and swaps in
`publishConfig.exports`), then check the tarball, not the workspace — no `@friday-friday/source`
condition, no `workspace:` range, a `repository` with `directory`, every bare import declared, and
`publint --strict` + `attw --profile esm-only` green. Nothing is published; the temp dir is removed.

"Every bare import" means code. The build keeps TSDoc in `dist`, and an `@example` may import a
devDependency, so a comment or a string that merely shows `import "x"` is not an import. JS is
lexed (`es-module-lexer`, pinned at the version vitest already resolves); declarations are matched
after their comments are stripped, because the lexer cannot read `export type { A } from "x"`.

A missing `dist` looks like this (captured with `packages/db/dist` deleted; rebuilt after):

```text
packages/db:
publint --strict failed
Running publint v0.3.25 for /var/folders/…/publish-gate-j0NvTL/friday-friday-db-0.0.0.tgz...
Unpacking tarball...
Linting...
Errors:
1. pkg.exports["."].types is ./dist/index.d.ts but the file does not exist.
2. pkg.exports["."].default is ./dist/index.js but the file does not exist.
```

Other failures, each pinned by a fixture in `test/publish-gate.test.ts`:

- `packed package.json still has the @friday-friday/source condition` — set `publishConfig.exports`
  to `exports` without the source condition.
- `packed package.json needs repository { url, directory }` — add it (npm provenance).
- `packed code imports undeclared packages: …` — declare the import as a dependency or peer
  (a doc comment that shows an import is not one; if the gate still reports it, the text is real
  code or a string literal).

## `pnpm run docs:check` — every example typechecks

Typechecks the fenced `` ```ts ``/`` ```tsx `` blocks of two kinds of document against the
workspace's real types (suite packages resolve through their `@friday-friday/source` entries, vendor
peers from the document's own directory):

- a README: its blocks are concatenated in order into one module, so a later block can use an
  earlier block's declarations — and two blocks cannot both import `ok`;
- every workspace `src` file: each TSDoc `@example` block is an independent module.

With no arguments it covers the root README plus one README per workspace that has one, and every
workspace `src` file (workspaces are directories with a `package.json` under `packages/`, `tooling/`,
`examples/` — so `tooling/gates/README.md` itself is NOT covered by a bare run; pass it
explicitly). A block whose info string contains `ignore` is skipped and must say why in the
document. Errors are reported at the document's own line, and generated modules live under
`node_modules/.doc-snippets-<pid>/` only for the run. This block is itself gated when the file is
passed explicitly:

```ts
import { ok } from "@friday-friday/core"

// Typechecked by: pnpm run docs:check tooling/gates/README.md
export const demo = ok(1)
```

A failure names the document line:

```text
node_modules/.readme-scratch/README.md:10:14 - error TS2322: Type 'Ok<{ name: string; }>' is not assignable to type 'string'.

doc-snippets: FAIL — 1 error(s) in doc snippets
```

Fix: correct the snippet at that line of the README (or, if it is an illustration that cannot
compile, mark the fence `` ```ts ignore `` and say why in the surrounding prose).

## `pnpm run docs:coverage` — every export gets a doc comment

Scans every `src` file of every `packages/*` and `tooling/*` workspace and reports each export whose
first declaration has no `/** … */` block comment directly above it (lint directives may sit in
between; a group of overloads or a value-plus-twin-type is documented once, on the first; a comment
holding only `@` tags counts as missing). The same check over the real tree runs inside
`pnpm test` (`test/doc-coverage.test.ts`), so an export that lands without a doc comment fails CI.
A failure names each export and its line:

```text
packages/<pkg>/src/index.ts:61  SomeExport

doc-coverage: FAIL — 1 of <total> exports have no doc comment
```

Fix per line: add a doc comment with at least one line of prose above the named export
(`pnpm run docs:coverage packages/core/src/index.ts` checks one file).

## `pnpm run docs:llms` — llms.txt's package list is generated

The `## Packages` section of `llms.txt` is generated, not hand-maintained
(docs/documentation-guidelines.md §10): one entry per workspace, in the AGENTS.md package map's
order, each entry's text read verbatim out of the `<!-- llms … -->` comment line under the
workspace README's pitch paragraph (§4 of the guidelines) — invisible when the README renders, so
pitch and entry are edited in one place and cannot lag apart. Every other section of `llms.txt`
stays hand-written, and so does every entry's text itself: it lives in its README.

With no arguments the script rewrites `llms.txt` only when it would change (`llms.txt: updated` /
`llms.txt: unchanged`). `--check` never writes: it exits 0 in sync, and exits 1 naming the first
differing line when the committed file is not what the READMEs generate:

```text
llms.txt:10 expected: - `@friday-friday/hono` — Hono server adapter: …
llms.txt:10 found:    - `@friday-friday/query` — TanStack Query: …
run: pnpm run docs:llms
```

`--check` is the only argument the script takes: any other exits 2, so a mistyped flag cannot
write.

A problem — a workspace without a README, without exactly one well-formed entry line (one physical
`<!-- llms … -->` line outside any fenced code block, starting ``- `<name>` —`` or ``- `<dir>` —``),
missing from the AGENTS.md package map or listed in it twice, a second `## Packages` heading, or a
line inside that section that is not an entry — is reported with its file, and the run exits 1
without writing:

```text
packages/<pkg>/README.md: no `<!-- llms … -->` entry line under the pitch paragraph (docs/documentation-guidelines.md §4)

llms: FAIL — 1 problem(s)
```

Fix: add or mend that README's comment line (§4's template), or move a line out of the generated
section, then run `pnpm run docs:llms`. The
same check over the real tree runs inside `pnpm test` (`test/llms.test.ts`).

## `pnpm run smoke:bun` / `pnpm run smoke:deno` — the runtime matrix (#119)

Needs `pnpm run build` first. Runs the same `test/smoke.mjs` that `pnpm run smoke` runs under Node,
under Bun and Deno (`deno run -A`), for every `packages/*` package plus `shippedTooling`.
`@friday-friday/next` is skipped: its smoke needs Node's `module.registerHooks` to stub `next/*`, and
next itself targets Node. Not in `pnpm run ci` (bun/deno are not installed everywhere); CI runs both
in one `runtime-matrix` job that starts in parallel and is `continue-on-error: true` until stable.
Verified locally 2026-12-12 on Bun 1.4.5 / Deno 2.5.6 — all packages pass under both, no
`deno.lock` is written:

```text
ok   bun packages/core
...
ok   deno tooling/eslint-plugin
skip @friday-friday/next: its smoke stubs `next/*` through Node's module.registerHooks, ...
```

Failures: `<dir>: has no test/smoke.mjs` (add one — every smoked package needs it),
``<dir>: dist is missing (run `pnpm run build` first)``, or
``<dir>: `bun test/smoke.mjs` exited 1`` with the runtime's output — the same smoke passes under
Node, so a runtime-specific failure means
the dist output behaves differently there.

## `pnpm run smoke:example` — the example app is started and exercised over HTTP (#119)

Needs `pnpm run build` and `pnpm run build:examples` first. Starts the built `examples/next-app`
on a free loopback port (127.0.0.1 only, spawned directly as its own process group), waits up to
30 s for it, and checks over plain HTTP the routes the example's README documents plus the
profile form's server action called the way the browser calls it: the `Next-Action` header, the
action id read from the build's `server-reference-manifest.json` (it differs per build), and a
body encoded by next's OWN vendored react-server-dom-webpack `encodeReply`, resolved by path
from the app's installed next — never a `react-server-dom-webpack` dependency, whose copy could
drift from the protocol the server's decoder speaks. The valid submit mutates the app's
in-memory store, so it runs last and the saved page must show the saved name. Afterwards the
server's whole process group is stopped (SIGTERM, escalating to SIGKILL) and the port must be
free again — a port still held at the end fails the check, with the listening PIDs from `lsof`
as diagnostics. Why it exists: on 2026-12-15 every submit of the form answered 500 while
`next build` and every other gate were green — this is the gate that RUNS the app. It cannot
see browser-only behavior: hydration and client errors, the typed value kept after a rejected
submit, the browser following the redirect, the pending button state. Not in `pnpm run ci`; CI
runs it in the non-blocking `example-app` job.

`--runtime <command...>` replaces `node <next bin>` as the start command (the script still
appends `start --hostname 127.0.0.1 -p <port>`). Measured 2026-12-15 under Bun 1.4.5 and Deno
2.5.6 (`deno run -A npm:next@16.4.6`), serving the Node-built app: every check passes under
both — a measurement for the maintainer's decision (ADR-0004), not a supported configuration.

```text
ok   GET / redirects to /profile
ok   POST updateProfile with a valid name redirects to the saved page
...
the port is free again
```

Failures: ``examples/next-app: .next is missing (run `pnpm run build:examples` first)``,
``@friday-friday/<pkg>: dist is missing (run `pnpm run build` first)`` for the app's suite
dependencies, one `FAIL <check>` line per failed check with expected and observed, or
`port <port> is still listening after the server was stopped`.

## Adding a package so every gate passes

1. `packages/<name>/package.json` — name it `@friday-friday/<name>`; give every built export entry a
   `@friday-friday/source` target pointing at an existing `./src/*.ts` (source smoke + gate test);
   suite imports (`@friday-friday/core`, `schema`) as peers `workspace:^` plus devDeps `workspace:*`,
   never `dependencies` (ADR-0006, gate test); framework vendors as peers with a single lower bound —
   no `||` ranges (gate test), and add the matching `peer-floor` row to `ci.yml`; add `repository`
   with `directory` and `publishConfig.exports` = the exports without the source condition
   (publish gate + gate test).
2. `test/smoke.mjs` importing every dist export entry, with `scripts.smoke` = `node test/smoke.mjs`
   (dist-smoke gate tests; also what the runtime matrix runs).
3. A `.size-limit.json` entry per built export target, ignoring the package's peers (gate test).
4. A line in the AGENTS.md package map naming the package and each public subpath (gate test), a
   `<!-- llms … -->` line under the README's pitch carrying the package's llms.txt entry (the
   package name or the directory; `pnpm run docs:llms` generates the list from it,
   `test/llms.test.ts`), and a row in the root README table (house rule, not gate-enforced).
5. A doc comment on every export, and working `` ```ts `` examples (both gates run inside
   `pnpm test`).
6. New `tooling/` directory? It must join `shippedTooling` or `notShipped` with a reason
   (`test/gates.test.ts`), and if it has a `package.json` but doesn't ship, `private: true`.
7. Then `pnpm run build && pnpm run ci`.

## Adding a gate

Follow the house pattern the five scripts share:

1. One file under `src/`, headed by a comment stating what it checks and its usage line
   (`src/source-smoke.ts` is the model).
2. Export the pieces tests need — pure functions (`stripSource`, `checkPackage`, `snippets`,
   `exportsOf`, `runRuntime`) and the exclusion lists with their reasons.
3. `/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */` at the top.
4. `if (import.meta.main) main()` at the bottom, so tests import without side effects.
5. Exit contract: per-target `ok`/`skip` lines on stdout, all failures collected and dumped to
   stderr at the end, exit 1 if any, 0 otherwise. Skip lists always carry a reason.
6. Tests beside it in `test/`: unit tests over fixtures for the pure parts
   (`test/publish-gate.test.ts`, `test/runtime-smoke.test.ts`), and gate-coverage assertions in
   `test/gates.test.ts` pinning the root script name, its place in `pnpm run ci` and the workflow
   step/job that runs it.
7. Wire it up: the `package.json` script; into `pnpm run ci` if it must block; a workflow step or
   job if CI must run it. An exclusion list is checked by a test, so a stale exclusion fails too.

## Further

AGENTS.md (commands) · CONTRIBUTING.md ("Run `pnpm run ci`") · DEVELOPER.md (runtime matrix,
adding a package) · ADR-0002 (source condition + smokes) · ADR-0004 (CI stack, budgets, runtime
matrix) · docs/decisions/2026-11-19-tooling-not-shipped.md · docs/documentation-guidelines.md §10
(the docs gates' spec)
