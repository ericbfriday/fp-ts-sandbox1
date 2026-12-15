# `packages/db/capture` — the live-shape capture harness (#120)

`packages/db`'s mappers read vendor error shapes structurally, and the shapes in
[`../test/_fixtures.ts`](../test/_fixtures.ts) are evidence: every fixture marked **Captured**
was provoked against a real server and dumped field by field. This directory is the harness for
that, left in the repo so the next capture is two commands instead of an archaeology dig. It is a
plain directory inside the package, **not** a workspace package: it has its own
`pnpm-workspace.yaml` (its own pnpm root, so `pnpm install` here never touches the repo's root
lockfile or `node_modules`), its own lockfile, and exact-pinned drivers.

## Prerequisites

- Node >= 24, pnpm 12 (the repo's `packageManager` pin).
- A container runtime: `podman` (any machine running) or `docker` (daemon running). `podman
  compose` delegates to Docker Compose (v5.5.1 where this was written), so the same
  `compose.yaml` works under both. If `podman compose` cannot connect, `podman machine start`,
  and if a compose command still cannot connect, export `DOCKER_HOST` to the socket from
  `podman machine inspect podman-machine-default`.
- Nothing else: no PostgreSQL install — the server is the official `postgres:16` image pinned in
  `compose.yaml` by the multi-arch index digest (arm64 manifest
  `sha256:d0205a117858d3e6cb6b6a47fa4803c92cf14c393efd26dffb5d4f989ddd968c` = PostgreSQL 16.16,
  Debian 16.16-1.pgdg13+1, measured 2026-12-15). The password in `compose.yaml` is not a secret:
  the port binds `127.0.0.1` only and the data directory is a tmpfs.

## Run a capture

```sh
cd packages/db/capture
pnpm install
podman compose -f compose.yaml up -d --wait   # or: docker compose -f compose.yaml up -d --wait
pnpm run capture -- --out captured.json       # needs the server up; prints the same JSON to stdout
podman compose -f compose.yaml down -v --remove-orphans   # or: docker compose -f compose.yaml down -v --remove-orphans
```

`capture.mjs` never starts or stops the server itself; it assumes `up --wait` succeeded. It
connects with each driver, provokes every scenario, runs the live error objects through
`mapPgError` and `mapDbError` imported from `../src/index.ts` (plain Node 24 type stripping, run
with `--conditions=@friday-friday/source` like `tooling/gates/src/source-smoke.ts`), and prints
ONE JSON document — also written to the `--out` path. Scenarios that crash the server run last;
the harness restarts the container between them (`podman compose -f compose.yaml restart`).

## What each scenario proves

| scenario id                     | provocation                                                                                    | what it pins                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `unique-23505`                  | duplicate insert against `users.email unique`                                                  | the 23505 shape per driver (pg `constraint`, postgres-js `constraint_name`) |
| `fk-23503`                      | insert a `posts.user_id` with no user                                                          | the 23503 shape per driver                                                  |
| `notnull-23502-column`          | insert `posts` without `title`                                                                 | 23502 where PG names the column (`column` / `column_name`)                  |
| `notnull-23502-domain`          | insert `NULL` into a `NOT NULL` domain column                                                  | 23502 where PG names no column (a domain's constraint, `errdatatype`)       |
| `undefined-table-42P01`         | `select * from nope`                                                                           | the 42P01 shape per driver                                                  |
| `admin-shutdown-57P01`          | `pg_terminate_backend` on the driver's sleeping session                                        | the 57P01 FATAL ErrorResponse shape per driver                              |
| `dblink-<code>`                 | `dblink` (contrib) against a dead port / an undefined named connection / ...                   | which class-08 SQLSTATEs a server really sends, with real field values      |
| `protocol-08P01`                | raw TCP client sends an invalid frontend message type                                          | whether the server answers 08P01 or just closes (drivers see a close)       |
| `crash-57P02`                   | `kill -SEGV` a sibling backend while the driver's session sleeps                               | what 57P02 really arrives as (notice? FATAL? codeless throw?) per driver    |
| `cannot-connect-recovery-57P03` | connect during crash recovery right after the SEGV                                             | the 57P03 "starting up" variant                                             |
| `cannot-connect-shutdown-57P03` | `SIGTERM` (smart shutdown) the postmaster, connect while it drains                             | the 57P03 "shutting down" variant                                           |
| `connect-refused`               | connect to a closed port                                                                       | the Node `ECONNREFUSED` shape per driver                                    |
| `connect-timeout`               | `connectionTimeoutMillis` / `connect_timeout` against a listener that accepts and stays silent | pg's codeless "timeout expired", postgres-js `CONNECT_TIMEOUT`              |
| `server-killed-idle-then-query` | `SIGQUIT` the postmaster under an idle connection, then query                                  | which `code` pg and postgres-js put on the dead-connection error            |

Each JSON entry records: the scenario id; the driver and its version; **what arrived** (a thrown
error / rejected promise, a `notice` or `error` event, or a dropped connection) with `name`,
`message`, constructor name, own enumerable properties, and the full `cause`/`sourceError` chain
in the same fields; and what `mapPgError` / `mapDbError` returned for the live error object (tag

- props; the mapped error's `cause` is the original object shown in the same entry, so it is not
  duplicated).

## How a capture feeds the fixtures

1. Diff each entry against the fixture in `../test/_fixtures.ts` **field by field** (`message`,
   `detail`, `hint`, `where`, `file`, `line`, `routine`, `schema`, `table`, `column`,
   `constraint`, `datatype` — PG minor versions move `line` numbers).
2. Where a live capture replaces a hand-built `U` shape or shows a fixture wrong, update the
   fixture, its comment (say "Captured (#120, <date>, PostgreSQL <version>, `packages/db/capture`)"
   and what arrived), the tests in `../test/db.test.ts` that pin it, and the `U` list in
   `../README.md`. Never remove a `U` you did not verify.
3. Commit the captured JSON as evidence (it holds no password: error objects carry none).

## Not part of CI

The capture is not part of `pnpm test` or `pnpm run ci`: it needs a container runtime and it
stops/crashes the server it talks to. A CI job that runs it against a service container is a
possible follow-up; until then, run it by hand when a driver version changes or before trusting a
`U` shape.

## What the 2026-12-15 run could not provoke

Recorded in `captured-2026-12-15.json` next to this README; the summary of gaps lives there and
in the fixtures' header comments. Anything not listed there as captured stays `U` in the
fixtures.
