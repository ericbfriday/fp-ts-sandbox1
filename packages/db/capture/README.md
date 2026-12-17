# `packages/db/capture` — the live-shape capture harness (#120)

`packages/db`'s mappers read vendor error shapes structurally, and the shapes in
[`../test/_fixtures.ts`](../test/_fixtures.ts) are evidence: every fixture marked **Captured**
was provoked against a real server, dumped field by field, and is held to its entry in
`captured-2026-12-15.json` by `../test/captured-fixtures.test.ts` (`toStrictEqual`). This
directory is the harness for
that, left in the repo so the next capture is commands instead of an archaeology dig. It is a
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

`capture.mjs` never starts or stops the server; the invoking shell does, and restarts it between
the phases that stop or crash it. Every phase upserts its entries into the ONE JSON document at
`--out` (keyed by scenario and driver), so the phases combine into a single evidence file — the
2026-12-15 run is committed as `captured-2026-12-15.json` next to this README. The same commands
run with `docker compose` in place of `podman compose` (measured 2026-12-15 with the Docker CLI
against the podman machine's socket, the `DOCKER_HOST` fallback above; `U`: not run against a
Docker daemon).

```sh
cd packages/db/capture
pnpm install
podman compose -f compose.yaml up -d --wait
pnpm run capture -- --phase queries --out captured-<date>.json           # schema + integrity/42P01 regressions, dblink class-08 probes, connect-refused, connect-timeout
pnpm run capture -- --phase raw-protocol --out captured-<date>.json      # raw-socket probes (own process: the idle-waiting probe stalls after the driver scenarios - measured)
pnpm run capture -- --phase admin-57p01 --out captured-<date>.json       # pg_terminate_backend against each driver's sleeping session
pnpm run capture -- --phase crash-57p02 --out captured-<date>.json       # kill -SEGV a sibling backend per driver + the 57P03 recovery race
pnpm run capture -- --phase shutdown-57p03 --out captured-<date>.json    # SIGTERM the postmaster behind a held backend; the container drains to a stop
podman compose -f compose.yaml up -d --wait --force-recreate           # a new container at once: the old one may still be draining
pnpm run capture -- --phase killed-idle --drivers pg --out captured-<date>.json   # SIGQUIT under an idle session, then query; stops the container
podman compose -f compose.yaml up -d --wait
pnpm run capture -- --phase killed-idle --drivers postgres-js --out captured-<date>.json
podman compose -f compose.yaml down -v --remove-orphans
```

The restart after `shutdown-57p03` needs `--force-recreate`. That phase returns while the old
postmaster is still draining (about 25 s, the held backend's sleep), and a plain `up -d --wait` on
the running container returns at once, exit 0, without restarting it; when the drain ends
(about 25 s after the `SIGTERM`) the container exits and nothing brings it back, so the next
phase fails its health wait. Measured on
2026-12-15: `up -d --wait --force-recreate`, run straight after the phase, had a healthy new
container in 2 s, and it stayed up; its tmpfs is fresh (the `users` table is gone). After a
`killed-idle` phase the container has already exited, and there the plain `up -d --wait` restarts
it with a fresh tmpfs.

The Prisma probe is separate (it needs a generated client — `prisma generate` on demand, engines'
build scripts allowed only in this directory's own `pnpm-workspace.yaml`). Its control entry
(`prisma6-live-query`) queries the `users` table, which the `queries` phase creates — run the
probe AFTER that phase on the same container; on a fresh tmpfs the control throws P2021 ("The
table `public.users` does not exist"), measured on the 2026-12-15 rerun:

```sh
pnpm add -D prisma@6.19.3 @prisma/client@6.19.3   # already in package.json; exact pins
./node_modules/.bin/prisma generate
CAPTURE_DATABASE_URL=postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture \
  node --conditions=@friday-friday/source capture-prisma.mjs --out captured-<date>.json
```

The probe's five scenario ids: `prisma6-live-query` (the control), `prisma6-reached-silent-query`
and `prisma6-reached-silent-connect` (the P1002 attempts), `prisma6-syns-dropped` (the id keeps
its name as an evidence key; 10.255.255.1 answers EHOSTUNREACH on this network, measured
2026-12-16, so the entry holds Prisma 6's P1001 answer to a refused route, not a SYN drop),
`prisma6-accept-then-reset`.

The NOT NULL probe (`capture-prisma-not-null.mjs`, added 2026-12-15) runs after the same
`queries` phase (it needs the `users` table and the `email_domain` domain). It ALTERs the table
itself — idempotent, throwaway tmpfs: `users.name text NOT NULL` and `users.dom email_domain`,
both NOT NULL in the database and optional in `schema.prisma`'s model (`name String?`,
`dom String?`) — the drift that lets the client send the NULL — and
creates the twin table `users_required` for the required model (Prisma 6.19.3 rejects two models
`@@map`'d to ONE table, measured: "The model with database name "users" could not be defined
because another model or view with this name exists"). One generated client follows ONE schema,
and the P1002 probe's listeners must not re-run over committed evidence, so it is a sibling
script with the same `record`/`describeError`/`describeMapped` conventions and the same upsert:

```sh
./node_modules/.bin/prisma generate   # after editing schema.prisma; output stays in node_modules
CAPTURE_DATABASE_URL=postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture \
  node --conditions=@friday-friday/source capture-prisma-not-null.mjs --out captured-<date>.json
```

Its six scenario ids: `prisma6-not-null-column` (NOT NULL in the database, optional in
`schema.prisma`, an explicit null through the drift), `prisma6-not-null-domain` (the same null
through the domain-typed column), `prisma6-not-null-required-refused` (the column REQUIRED in
`schema.prisma`, null from plain JavaScript — refused with `queryEvents: 0`),
`prisma6-not-null-control` (the valid insert reads back), `prisma6-raw-not-null`
(`$executeRawUnsafe` of an INSERT putting NULL into the NOT NULL column), and
`prisma6-not-null-trigger` (schema and database in agreement, a BEFORE INSERT trigger nulling
the column server-side — the other path to a model-query P2011). Reruns produce byte-identical
entries: fixed probe emails (`.invalid`), explicit row ids in the messages that echo them, the
control deletes its row first, and the trigger drops itself after recording.

The Prisma 7 half runs the same six scenarios through the driver adapters — a SECOND generated
client, in its own standalone project `prisma7/` (own `pnpm-workspace.yaml` = own pnpm root and
lockfile, `minimumReleaseAge: 1440`, the engines' build scripts allowed only there; measured:
`pnpm install` there touches neither this directory's nor the repo root's lockfile). Prisma
7.10.1 + `@prisma/adapter-pg` 7.10.1 over pg 8.23.1, the `prisma-client` generator with an
explicit git-ignored `output` (Prisma 7 also rejects the datasource `url` key — "no longer
supported in schema files"), `PrismaClient` over a `PrismaPg` adapter. Driver id `prisma7`,
scenario ids `prisma7-not-null-*`, same upsert into the ONE evidence document:

```sh
cd prisma7
pnpm install && ./node_modules/.bin/prisma generate   # client lands in prisma7/generated (git-ignored)
CAPTURE_DATABASE_URL=postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture \
  node --conditions=@friday-friday/source capture-prisma7-not-null.mjs --out ../captured-<date>.json
```

The UNIQUE probe (`capture-prisma-unique.mjs`, added 2026-12-15) runs after the same `queries`
phase and provokes the P2002 location shapes that PG's own constraint naming hides. PostgreSQL
named a constraint for each ordinary unique violation the harness has produced, so the unusual
shapes need unusual sources: an EXPRESSION unique index (`create unique index if not exists
users_email_lower_key on users (lower(email))` — PG's detail is then
`Key (lower(email))=(unique-base@capture.invalid) already exists.`, a function call where the
engines' parsers expect a plain field list) and BEFORE INSERT triggers on `users_required`
raising `unique_violation` themselves, once with a parseable DETAIL and no constraint name,
once with a message and NO detail. The probe also creates the NOT NULL probe's drift columns,
the `email_domain` domain and the `users_required` twin table itself (the generated clients'
models expect the `name`/`dom` columns — measured on its first run: without them the creates
fail with a missing-column error before any unique violation), and seeds the base row
`unique-base@capture.invalid`; the expression scenario duplicates it in another letter case.
Its four scenario ids: `prisma6-unique-expression`, `prisma6-unique-raised-detail`,
`prisma6-unique-raised-plain`, and `prisma6-unique-control` (the ordinary duplicate of the
`a@example.com` row the `queries` phase seeds — expected the 2026-11-17 shapes, which proves
the probe reached the server). The triggers drop themselves after recording; reruns are
byte-identical. Same conventions, same upsert:

```sh
./node_modules/.bin/prisma generate   # after editing schema.prisma; output stays in node_modules
CAPTURE_DATABASE_URL=postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture \
  node --conditions=@friday-friday/source capture-prisma-unique.mjs --out captured-<date>.json
```

The Prisma 7 unique half is the sibling `prisma7/capture-prisma7-unique.mjs` over the same
four scenarios (`prisma7-unique-*` ids), the second generated client from the `prisma7/`
project above (its own `pnpm install && prisma generate`):

```sh
cd prisma7
pnpm install && ./node_modules/.bin/prisma generate   # client lands in prisma7/generated (git-ignored)
CAPTURE_DATABASE_URL=postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture \
  node --conditions=@friday-friday/source capture-prisma7-unique.mjs --out ../captured-<date>.json
```

The CONNECTION probes (`capture-prisma-connection.mjs`, added 2026-12-15, and its sibling
`prisma7/capture-prisma7-connection.mjs`) gave the nine hand-transcribed Prisma
connection-failure fixtures (#88/#99, 2026-11-19, scripts kept outside the repo) their harness
run — each is a literal dump of its evidence entry now, pinned by `../test/`
`captured-fixtures.test.ts`. The unreachable and 57P01 techniques are deterministic; a fresh
client (and pool) per scenario, so a killed connection cannot leak into the next one:

- A refused connect needs a port with NO listener: `127.0.0.1:55437`, which both probes first
  assert refuses a raw connect (a foreign listener would otherwise turn the scenario into a
  pass). Prisma 6 answered P1001 from `$connect()` and its codeless lazy shape from the first
  query; adapter-pg answered P1001 with the host/port in the adapter cause.
- The 57P01 scenarios run on a ONE-connection pool (Prisma 6 `connection_limit=1`, adapter-pg
  `max: 1`) whose single connection's `pg_backend_pid()` is read first: the raw scenario
  sleeps via `$queryRawUnsafe('select pg_sleep(8)')` and the control connection
  `pg_terminate_backend`s that pid; the model scenario's `users.findMany()` is too fast to
  catch mid-flight, so a control connection holds `lock table users in access exclusive mode`
  to keep it waiting on the same pooled connection, then the pid is terminated. Prisma 6:
  raw P2010 and the codeless model `PrismaClientUnknownRequestError`; Prisma 7: P2010 and
  P2039, both kind `postgres`.
- ETIMEDOUT (adapter-pg's `SocketTimeout` -> P1008) cannot be produced on the capture
  machine's loopback: a port with no listener on it is refused at once, and past a full
  accept backlog the kernel RESETS within milliseconds (measured 2026-12-16 with a backlog-5 listener whose
  event loop never accepts: 5 of 300 connects completed their handshake, 295 got ECONNRESET,
  all within 11 ms; at a requested 511, the default, three runs completed 128, 248 and
  300 of 300, the excess reset each time) - never a dropped SYN. A non-routable private
  address is no better (10.255.255.1 answered EHOSTUNREACH in 0.46 to 3.5 s across four runs,
  measured 2026-12-15 and 2026-12-16), so the ETIMEDOUT scenarios target `192.0.2.1` (TEST-NET-1, RFC 5737): this
  machine's network silently drops those SYNs, the socket connect retransmits, and Node
  raises ETIMEDOUT after ~75 s. Measured on the 2026-12-15 runs: a raw `net.connect`, a
  plain pg `Pool.query` and the adapter all timed out within 40 ms of one another. Prisma 6
  has no ETIMEDOUT shape either - measured 2026-12-16 (`prisma6-timed-out-connect` and
  `prisma6-timed-out-query`, below): against the same dark TEST-NET-1 address with NO
  connect timeout in the URL, the Rust engine answered P1001 (and its codeless lazy variant
  from the query) after ~5 s of its own, while a raw socket's ETIMEDOUT took ~75 s - the
  engine does not wait for the OS. P1002 "reached but timed out" did not appear; it stays U.
  Both probes assert the address stays dark before recording (a raw `net.connect` to
  `192.0.2.1:5432` must still be pending after ~1.5 s; anything answered and the probe
  prints what came back and exits without recording).

```sh
./node_modules/.bin/prisma generate                       # Prisma 6 half (after pnpm install)
CAPTURE_DATABASE_URL=postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture \
  node --conditions=@friday-friday/source capture-prisma-connection.mjs --out captured-<date>.json
cd prisma7
pnpm install && ./node_modules/.bin/prisma generate   # client lands in prisma7/generated (git-ignored)
CAPTURE_DATABASE_URL=postgresql://postgres:fp-db-capture-throwaway-not-a-secret@127.0.0.1:55432/capture \
  node --conditions=@friday-friday/source capture-prisma7-connection.mjs --out ../captured-<date>.json
```

Prisma 6's six scenario ids: `prisma6-unreachable-connect`, `prisma6-unreachable-query`,
`prisma6-timed-out-connect`, `prisma6-timed-out-query`, `prisma6-raw-admin-shutdown`,
`prisma6-model-admin-shutdown` (86 entries after the 2026-12-16 run from the base document;
the 2026-12-15 run had the four connection scenarios and took the document 80 -> 84). Prisma
7's five: `prisma7-unreachable-query`, `prisma7-connection-reset`, `prisma7-timed-out`,
`prisma7-raw-admin-shutdown`, `prisma7-model-admin-shutdown` (91 after its 2026-12-16 run
over that document; 89 after the 2026-12-15 run). Reruns are byte-identical; the reset
scenario's accept-then-reset listener runs on `127.0.0.1:55439` and closes itself after
recording.

The pg/node connection-shape probe (`capture-connection.mjs`, added 2026-12-16) provoked the
five shapes the 2026-11-17/19 sessions had only hand-transcribed (those fixtures - the DNS,
ETIMEDOUT, ECONNRESET, Bind-08P01 and fetch-failure ones - are literal dumps of its entries
now; the other fourteen non-Prisma Captured fixtures pin to entries the phases above and the
connection probes already held), and then the sixth shape it found on the way: the `write
EPIPE` a pg caller gets when the kernel lets a connect through a saturated accept queue. Six
scenarios, phase `connection-shapes` in `phasesSoFar`, document 91 -> 97; five run dark (no
server needed), one needs the live server, and each carries its own refusal-to-record
precondition. No guard that fires is ever recorded: the probe exits without writing.

- `connect-dns-not-found` (pg): a pg connect to `db.invalid` (RFC 2606 reserved TLD), first
  asserted NOT to resolve with a raw `dns.lookup` - an NXDOMAIN-hijacking resolver would
  silently turn the scenario into a connect.
- `connect-backlog-reset` (pg): a listener whose event loop never accepts, held by a forked
  child with a blocked loop (busy loop with a 60 s deadline, so a crashed parent cannot leave
  an orphan behind), its accept queue saturated first: the probe keeps the handshaked
  connects OPEN - they hold the queue slots - until resets stream, requires a reset to be the
  LAST saturation outcome, then runs the pg connect. The kernel is not uniform about the
  overflow: at backlog 5 it completed 5 to 18 handshakes before the resets began (twelve
  attempts, 2026-12-16), and it answers pg's own connect two ways: the connect reset
  (`ECONNRESET` at connect), or let through - the handshake completes and pg fails on its
  first write (`write EPIPE`, errno -32, syscall `write`). Which way a round goes varies
  between runs: 8 resets and 4 let-throughs in those twelve attempts, and in six later
  whole-probe runs the reset came on rounds 5, 3, 4, 1, 7 and 2. The probe therefore
  repeats the whole provocation, a fresh listener each time, up to 8 rounds, until pg's
  one reset, and refuses to record when none is; the round that did it goes to stderr.
  Measured: the saturation takes 1-2 ms and pg's connect fails within 0-1 ms of it; the
  whole scenario took 233-247 ms in four runs on an awake machine (a child process start
  each; 521 and 760 ms in two runs on a machine that kept falling asleep).
- `connect-backlog-epipe` (pg): the same provocation, repeated up to 16 rounds until pg's
  connect is one the kernel LET through, so pg fails with `write EPIPE` (rounds 1, 4, 1, 3,
  1 and 3 in the same six runs). A socket code no mapper reads: `mapPgError` and `mapDbError`
  answer null in the entry, and `EPIPE` stays unmapped - whether a connect let through a
  saturated queue should count as a connection failure, as the reset does, is the
  maintainer's call. The fixture is `socketWriteEpipe` in `../test/_fixtures.ts`, pinned
  like every Captured one.
- `fetch-refused` (node): `fetch("http://127.0.0.1:55434/")`, the queries phase's
  listener-less port, first asserted to refuse a raw connect (a foreign listener would turn
  the scenario into a request).
- `bind-parameter-count-08P01` (pg): `client.query({ text: "select $1::int as x",
  values: [1, 2] })` against the live server - pg 8.23.1 parses the unnamed statement (the
  server counts the `$n`: one) and binds BOTH values (its `query.js` `prepare()` reconciles
  nothing), and PostgreSQL answers 08P01 protocol_violation. The only scenario that needs the
  server; if the connect fails, the probe prints why and exits WITHOUT recording.
- `connect-syns-dropped` (pg): a pg connect to 192.0.2.1:5432 with NO `connectionTimeoutMillis`
  (the point is Node's own ETIMEDOUT, not pg's codeless "timeout expired" - that shape is the
  `connect-timeout` entry), after the same darkness precondition the Prisma connection probes
  use. Runs LAST: ~75 s of SYN retransmits dominate the probe's wall clock (measured 75000 to
  75010 ms on ten runs through pg; 75004 ms for a raw connect). Its 150 s guard is what a
  machine hits when it SLEEPS inside the connect: on wake the overdue timer runs before the
  pending socket error. Measured 2026-12-16: three runs on a lid-closed laptop that fell
  asleep every few minutes hit the guard (they still wrote a `harness-timeout` entry; the
  probe no longer does), while the same machine, awake for the whole run, raised ETIMEDOUT
  after 75 s. Run it on a machine that stays awake.

```sh
node --conditions=@friday-friday/source capture-connection.mjs --out captured-<date>.json
```

Reruns are byte-identical on a machine that stays awake: six runs of the six-scenario probe
(three of them from a fresh clone) on copies of the committed document produced the
committed entries - all 97 of the document's, its order included (wall-clock durations and
the backlog rounds go to stderr,
never into the entries). A sleep inside the dropped-SYN scenario (above) makes the guard
fire and the probe exit WITHOUT writing, so committed evidence is only ever replaced by a
real capture. The socket errnos are this machine's (macOS: ECONNREFUSED -61, ETIMEDOUT
-60, ECONNRESET -54, EPIPE -32), and the fixtures hold them where the 2026-11-17/19 Linux
transcriptions had -111/-110/-104.

The script connects with each driver, provokes the scenario, runs the live error object through
`mapPgError` and `mapDbError` imported from `../src/index.ts` (plain Node 24 type stripping, run
with `--conditions=@friday-friday/source` like `tooling/gates/src/source-smoke.ts`), and prints
ONE JSON document — also written to the `--out` path.

## What each scenario proves

| scenario id                                   | provocation                                                                                                                                                                   | what it pins                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unique-23505`                                | duplicate insert against `users.email unique`                                                                                                                                 | the 23505 shape per driver (pg `constraint`, postgres-js `constraint_name`)                                                                                                                                                                                                                                                                     |
| `fk-23503`                                    | insert a `posts.user_id` with no user                                                                                                                                         | the 23503 shape per driver                                                                                                                                                                                                                                                                                                                      |
| `notnull-23502-column`                        | insert `posts` without `title`                                                                                                                                                | 23502 where PG names the column (`column` / `column_name`)                                                                                                                                                                                                                                                                                      |
| `notnull-23502-domain`                        | insert `NULL` into a `NOT NULL` domain column                                                                                                                                 | 23502 where PG names NO column (a domain's constraint, `dataType` carries the domain)                                                                                                                                                                                                                                                           |
| `undefined-table-42P01`                       | `select * from nope`                                                                                                                                                          | the 42P01 shape per driver                                                                                                                                                                                                                                                                                                                      |
| `admin-shutdown-57P01`                        | `pg_terminate_backend` on the driver's sleeping session                                                                                                                       | the 57P01 FATAL ErrorResponse shape per driver                                                                                                                                                                                                                                                                                                  |
| `dblink-connect-dead-port`                    | `dblink_connect` (contrib) to a dead port                                                                                                                                     | server-sent 08001, with the libpq failure text on `detail`                                                                                                                                                                                                                                                                                      |
| `dblink-disconnect-never-registered`          | `dblink_disconnect` of a never-registered connection                                                                                                                          | server-sent 08003                                                                                                                                                                                                                                                                                                                               |
| `dblink-undefined-named-connection`           | connect, disconnect, then use the disconnected name                                                                                                                           | 08001 again: even a USED name falls back to connstr parsing once disconnected                                                                                                                                                                                                                                                                   |
| `dblink-connstr-not-a-connection-name`        | `dblink()` / `dblink_connect()` with an unknown connection name                                                                                                               | 08001: dblink falls back to parsing the name as a connstr                                                                                                                                                                                                                                                                                       |
| `dblink-connect-no-such-database`             | `dblink_connect` to a database that does not exist                                                                                                                            | the remote FATAL wrapped into a LOCAL 08001 (remote text on `detail`)                                                                                                                                                                                                                                                                           |
| `dblink-connect-bad-password`                 | `dblink_connect` from the container's scram address with a wrong password                                                                                                     | same wrapping for a remote 28P01                                                                                                                                                                                                                                                                                                                |
| `dblink-exec-dead-port`                       | `dblink_exec` to a dead port                                                                                                                                                  | the 08001 shape from `dblink_get_conn`                                                                                                                                                                                                                                                                                                          |
| `protocol-08P01-startup-bad-length`           | raw TCP: startup packet whose length field is 3                                                                                                                               | the server CLOSES silently - no ErrorResponse at all                                                                                                                                                                                                                                                                                            |
| `protocol-08P01-startup-huge-length`          | raw TCP: startup packet whose length field is 99999 (over the 10 kB maximum)                                                                                                  | the same silent close                                                                                                                                                                                                                                                                                                                           |
| `protocol-08P01-startup-unsupported-protocol` | raw TCP: startup packet with protocol 4.0                                                                                                                                     | FATAL 0A000 feature_not_supported, NOT class 08                                                                                                                                                                                                                                                                                                 |
| `protocol-startup-unknown-minor-negotiated`   | raw TCP: startup packet with protocol 3.2304                                                                                                                                  | no error: NegotiateProtocolVersion (`v`), then authentication continues                                                                                                                                                                                                                                                                         |
| `protocol-invalid-message-type-after-startup` | raw TCP: valid startup, then an invalid frontend message type byte                                                                                                            | the real server-sent 08P01 ("expected SASL response, got message type 126")                                                                                                                                                                                                                                                                     |
| `crash-57P02`                                 | `kill -SEGV` a sibling backend while the driver's session sleeps                                                                                                              | what 57P02 really arrives as: a WARNING notice + a codeless throw / CONNECTION_CLOSED                                                                                                                                                                                                                                                           |
| `cannot-connect-recovery-57P03`               | connect in a tight loop through the crash recovery                                                                                                                            | the 57P03 "in recovery mode" variant - timing-sensitive: the loop passes over a codeless connect death (the crash itself closing the socket; `crash-57P02` holds that shape) and records the first server FATAL; a `harness-timeout` entry means no attempt was refused inside 12 s - re-run the phase                                          |
| `cannot-connect-shutdown-57P03`               | `SIGTERM` (smart shutdown) the postmaster behind a held backend, connect while it drains                                                                                      | the 57P03 "shutting down" variant                                                                                                                                                                                                                                                                                                               |
| `connect-refused`                             | connect to a closed port                                                                                                                                                      | the Node `ECONNREFUSED` shape per driver                                                                                                                                                                                                                                                                                                        |
| `connect-timeout`                             | `connectionTimeoutMillis` / `connect_timeout` against a listener that accepts and stays silent                                                                                | pg's codeless "timeout expired", postgres-js `CONNECT_TIMEOUT`                                                                                                                                                                                                                                                                                  |
| `connect-dns-not-found`                       | a pg connect to `db.invalid` (RFC 2606 reserved TLD; a raw `dns.lookup` must answer ENOTFOUND first)                                                                          | Node's `ENOTFOUND` socket shape through pg unchanged (errno -3008 on this machine)                                                                                                                                                                                                                                                              |
| `connect-backlog-reset`                       | a pg connect to a never-accepting listener (a forked child busy-loops) once the probe saturates its backlog-5 accept queue, handshaked connects held open until resets stream | the kernel RESETS the overflow: ECONNRESET at connect, pg throws the socket error unchanged (errno -54 here; the 2026-11-19 Linux session measured -104); in 4 of 12 measured attempts the connect is let through and pg fails as `write EPIPE` instead (that outcome is `connect-backlog-epipe`), so the probe repeats until it gets the reset |
| `connect-backlog-epipe`                       | the same saturated never-accepting listener, repeated until the kernel lets pg's connect through                                                                              | `write EPIPE` out of pg's `connect()` (errno -32, syscall `write`): the handshake completed after the resets had begun and pg's first write hit a closed connection - unmapped, like every socket code other than the four read                                                                                                                 |
| `connect-syns-dropped`                        | a pg connect to 192.0.2.1 (TEST-NET-1) with NO connect timeout, the address first asserted dark for 1.5 s                                                                     | Node's ETIMEDOUT after ~75 s of dropped SYNs (measured 75000 to 75010 ms on ten runs), pg throws the socket error unchanged (errno -60 here; the Linux session had -110); a 150 s guard, which a machine that sleeps inside the connect hits, makes the probe exit without recording                                                            |
| `bind-parameter-count-08P01`                  | a pg query whose Bind carries more parameters than the statement declares (`select $1::int as x` with values [1, 2])                                                          | the server's 08P01 DELIVERED BY A DRIVER - pg parses the unnamed statement and binds both values ("bind message supplies 2 parameters, but prepared statement \"\" requires 1", postgres.c 1733 exec_bind_message on 16.16; 1731 on 16.15) - a client bug, deliberately unmapped                                                                |
| `fetch-refused`                               | `fetch("http://127.0.0.1:55434/")` against a port first asserted to refuse a raw connect                                                                                      | Node's `TypeError("fetch failed")` whose `cause` is the refused-connect socket error - the chain `mapDbError` walks; `fetchFailedTypeError` dumps it                                                                                                                                                                                            |
| `server-killed-idle-then-query`               | `SIGQUIT` the postmaster under an idle connection, then query                                                                                                                 | pg: a bare codeless client-state error + the 57P01 as a WARNING notice; postgres-js: CONNECTION_CLOSED                                                                                                                                                                                                                                          |
| `prisma6-not-null-column`                     | a Prisma 6 create sending an explicit NULL into `users.name` (NOT NULL in the database, `String?` in schema.prisma — schema/DB drift, the probe's ALTER)                      | P2011 with the column: `meta.constraint: ["name"]`, message tail "fields: (`name`)" — the source reading, live                                                                                                                                                                                                                                  |
| `prisma6-not-null-domain`                     | the same create sending NULL into `users.dom` (of the NOT NULL domain `email_domain`)                                                                                         | P2011 with `meta.constraint: []` — PG names no column for a domain's violation, rendered `fields: ()`                                                                                                                                                                                                                                           |
| `prisma6-not-null-required-refused`           | the column REQUIRED in schema.prisma, `null` from plain JavaScript                                                                                                            | refused before any query, measured: `PrismaClientValidationError` ("Argument `name` must not be null."), no code, `queryEvents: 0`, 0 rows after                                                                                                                                                                                                |
| `prisma6-not-null-control`                    | the same insert with valid values                                                                                                                                             | the row is created and reads back — the probe reached the table (`queryEvents: 3`)                                                                                                                                                                                                                                                              |
| `prisma6-raw-not-null`                        | `$executeRawUnsafe` of an INSERT putting NULL into the NOT NULL column                                                                                                        | P2010 wrapping `meta.code` "23502" — and `meta.message` is PG's DETAIL line ("Failing row contains …"), NOT the "null value in column …" primary message the source reading had put in the fixture                                                                                                                                              |
| `prisma6-not-null-trigger`                    | schema and database in agreement, a BEFORE INSERT trigger sets `NEW.name := null` on `users_required`, the create hands a valid name                                          | P2011 with the column (`meta.constraint: ["name"]`, `modelName "users_required"`), `queryEvents: 1`, 0 rows after — server-side logic, not drift                                                                                                                                                                                                |
| `prisma7-not-null-column`                     | the Prisma 7 create through the same drift (adapter-pg 7.10.1)                                                                                                                | P2011, the adapter cause's `constraint` an own prop holding `undefined`, the engine rendering "(not available)" — the source reading, live                                                                                                                                                                                                      |
| `prisma7-not-null-domain`                     | the Prisma 7 create through the domain-typed column                                                                                                                           | the same shape, PG's "domain email_domain does not allow null values" as the cause's `originalMessage`, still no constraint                                                                                                                                                                                                                     |
| `prisma7-not-null-required-refused`           | the column REQUIRED in schema.prisma, `null` from plain JavaScript                                                                                                            | the client's own `PrismaClientValidationError` and 0 rows after — on Prisma 7 the query count is not the proof (see the trigger row)                                                                                                                                                                                                            |
| `prisma7-not-null-control`                    | the same insert with valid values                                                                                                                                             | the row is created and reads back (`queryEvents: 3`)                                                                                                                                                                                                                                                                                            |
| `prisma7-raw-not-null`                        | `$executeRawUnsafe` of the same INSERT through adapter-pg                                                                                                                     | P2010 wrapping the kind `NullConstraintViolation` (no `code`/`message` pair) — and the wrapper's Message slot carries the PRIMARY "null value in column …" message, unlike Prisma 6's raw P2010                                                                                                                                                 |
| `prisma7-not-null-trigger`                    | the same trigger through adapter-pg                                                                                                                                           | P2011, the adapter cause's `constraint` undefined, "(not available)" — and `queryEvents: 0`: this failed query emitted none while the control's three successful ones emitted 3, so on Prisma 7 a count of 0 does not show that no query was sent                                                                                               |
| `prisma6-unique-expression`                   | a create colliding on the unique index over `lower(email)` (base row `unique-base@capture.invalid`, the create hands `UNIQUE-BASE@capture.invalid`)                           | P2002 `meta.target: ["lower(email)"]` — the engine parsed the expression detail the source reading suspected would fail; message "fields: (`lower(email)`)", maps to Conflict{field "lower(email)"}                                                                                                                                             |
| `prisma6-unique-raised-detail`                | a BEFORE INSERT trigger on `users_required` executing `raise unique_violation using detail = 'Key (email)=(…)'` (no constraint name)                                          | P2002 `meta.target: ["email"]` — the engine parses the secondhand detail like PG's own; message "fields: (`email`)"                                                                                                                                                                                                                             |
| `prisma6-unique-raised-plain`                 | the same trigger raising `unique_violation` with a message and NO detail                                                                                                      | P2002 `meta.target: null` — the source reading's CannotParse, live; the message renders "(not available)" where the reading had guessed the bare "{constraint}" template; maps to Conflict with neither field nor constraint (fixture `prisma6UniqueNullTarget`)                                                                                |
| `prisma6-unique-control`                      | the ordinary duplicate of the seeded `a@example.com` row                                                                                                                      | P2002 `meta.target: ["email"]` — the 2026-11-17 shape reproduced on 16.16 (the probe reached the server)                                                                                                                                                                                                                                        |
| `prisma7-unique-expression`                   | the same expression-index collision through adapter-pg                                                                                                                        | P2002, the adapter cause's `constraint: { index: "users_email_lower_key" }` (PG names the index) → Conflict{constraint}                                                                                                                                                                                                                         |
| `prisma7-unique-raised-detail`                | the raised-detail trigger through adapter-pg                                                                                                                                  | P2002, `constraint: { fields: ["email"] }` — the source-read `{ fields }` shape, live; the cause also carries `originalMessage` "unique_violation" and `table` undefined, both absent from the reading; → Conflict{field "email"} (fixture `prisma7UniqueByFields`)                                                                             |
| `prisma7-unique-raised-plain`                 | the no-detail trigger through adapter-pg                                                                                                                                      | P2002, `constraint` an own prop holding `undefined` (`table` too), message "(not available)" — maps to Conflict with neither field nor constraint (fixture `prisma7UniqueNoConstraint`)                                                                                                                                                         |
| `prisma7-unique-control`                      | the ordinary duplicate of the seeded row through adapter-pg                                                                                                                   | P2002 `constraint: { index: "users_email_key" }` — the 2026-11-17 shape reproduced on 16.16                                                                                                                                                                                                                                                     |
| `prisma6-unreachable-connect`                 | `$connect()` to `127.0.0.1:55437`, a port with no listener (the probe asserts the raw connect refuses first)                                                                  | the P1001 InitializationError, `errorCode` set; the vendor error also owns `retryable` (undefined)                                                                                                                                                                                                                                              |
| `prisma6-unreachable-query`                   | the first query over the same refused URL, whose lazy connect fails                                                                                                           | the same InitializationError with `errorCode` undefined - the codeless lazy shape the mapper reads by text                                                                                                                                                                                                                                      |
| `prisma6-timed-out-connect`                   | `$connect()` against 192.0.2.1 (TEST-NET-1) with NO connect timeout; the probe first asserts the address stays dark (a raw connect still pending after 1.5 s)                 | P1001 InitializationError after ~5 s of the engine's own - a raw socket's ETIMEDOUT takes ~75 s here (measured), so the engine does not wait for the OS; P1002 never surfaced, measured 2026-12-16                                                                                                                                              |
| `prisma6-timed-out-query`                     | `users.findMany()` over the same dark TEST-NET-1 address, again with no connect timeout                                                                                       | the codeless lazy InitializationError, again after ~5 s - the harness's first truly-dropped-SYN answer from Prisma 6 (the older `prisma6-syns-dropped` entry holds the answer to 10.255.255.1's EHOSTUNREACH, not a SYN drop)                                                                                                                   |
| `prisma6-raw-admin-shutdown`                  | `$queryRawUnsafe('select pg_sleep(8)')` on a `connection_limit=1` pool, the single connection's pid read first, then `pg_terminate_backend` from a control                    | P2010 with `meta.code` "57P01" and PG's "FATAL: terminating ..." as `meta.message` - maps to DbUnavailable                                                                                                                                                                                                                                      |
| `prisma6-model-admin-shutdown`                | `users.findMany()` blocked by the control's `lock table users in access exclusive mode`, then the same pid terminated                                                         | `PrismaClientUnknownRequestError`, no code, the SQLSTATE only in the Rust debug text - stays unmapped; the 2026-11-19 shape reproduced                                                                                                                                                                                                          |
| `prisma7-unreachable-query`                   | `users.findMany()` against the same listener-less port (adapter-pg)                                                                                                           | P1001, `cause: { kind: "DatabaseNotReachable", host, port }` - the 2026-11-19 shape reproduced, host/port under the adapter cause only; the live error lacks the `message: "DatabaseNotReachable"` prop the transcription had                                                                                                                   |
| `prisma7-connection-reset`                    | `users.findMany()` against `127.0.0.1:55439`, a listener that accepts then resets                                                                                             | P1017 `ConnectionClosed` - the 2026-11-19 shape reproduced                                                                                                                                                                                                                                                                                      |
| `prisma7-timed-out`                           | `users.findMany()` against `192.0.2.1` (TEST-NET-1; the network silently drops those SYNs), no connect timeout                                                                | ETIMEDOUT after ~75 s (measured) -> `SocketTimeout` -> P1008 - the 2026-11-19 shape reproduced; loopback and private addresses could not produce ETIMEDOUT here (measured)                                                                                                                                                                      |
| `prisma7-raw-admin-shutdown`                  | `$queryRawUnsafe('select pg_sleep(8)')` on a `max: 1` adapter pool, the pid read first, then terminated                                                                       | P2010, kind `postgres`, `code`/`originalCode` "57P01", no "FATAL:" prefix in the wrapper's Message slot - maps to DbUnavailable                                                                                                                                                                                                                 |
| `prisma7-model-admin-shutdown`                | `users.findMany()` blocked by the control's table lock, then the same pid terminated                                                                                          | P2039, kind `postgres`, `modelName` in meta - maps to DbUnavailable; the 2026-11-19 shape reproduced                                                                                                                                                                                                                                            |

Each JSON entry records: the scenario id; the driver (the drivers' versions are in the document's
top-level `drivers` block, Prisma's in its `prisma` block, Prisma 7's in its `prisma7` block; a
`raw-tcp` entry has none); **what
arrived** (a thrown
error / rejected promise, a `notice` or `error` event, or a dropped connection) with `name`,
`message`, constructor name, own enumerable properties, and the full `cause`/`sourceError` chain
in the same fields; the NOT NULL probe's refused/control/trigger entries add `queryEvents`, the
count of Prisma `query` log events the action emitted. Observed: Prisma 6 emitted one per query
including the failing trigger create; Prisma 7's failing trigger create emitted none while the
control's three successful queries emitted three — so on Prisma 7 a count of 0 does not show
that no query was sent; and what `mapPgError` / `mapDbError` returned
for the live error object (tag
plus props; the mapped error's `cause` is the original object shown in the same entry, so it is
not duplicated).

## How a capture feeds the fixtures

1. Diff each entry against the fixture in `../test/_fixtures.ts` **field by field** (`message`,
   `detail`, `hint`, `where`, `file`, `line`, `routine`, `schema`, `table`, `column`,
   `constraint`, `datatype` — PG minor versions move `line` numbers; 16.15 -> 16.16 moved six of
   them and nothing else: the five the 2026-12-15 comparison found, plus postgres.c 1731 ->
   1733 in the Bind-08P01 entry added 2026-12-16).
2. Where a live capture replaces a hand-built `U` shape or shows a fixture wrong, update the
   fixture, its comment (say "Captured (#120, <date>, PostgreSQL <version>, `packages/db/capture`)"
   and what arrived), the tests in `../test/db.test.ts` that pin it, and the `U` list in
   `../README.md`. Never remove a `U` you did not verify.
3. Commit the captured JSON as evidence (it holds no password: error objects carry none — grep
   it anyway before committing).

## Harness findings

Four behaviors the harness itself hit, measured on the 2026-12-15 run:

- The recovery race of `cannot-connect-recovery-57P03` starts just before the `SEGV` and loops
  with no pause. An attempt in flight when the crash lands dies codeless (pg's bare "Connection
  terminated unexpectedly", postgres-js's `CONNECTION_CLOSED`), so the loop passes over a
  codeless death and records the first server FATAL; which of the two a run sees first varies.
  The entry shows the refusal, not the death a client's own first connect may see in that
  window — `crash-57P02` holds that shape.
- A pg query queued with NO explicit `connect()` never settles when pg's implicit connect fails —
  it stays pending after the ECONNREFUSED (pg 8.23.1; with an explicit `connect()` call both
  reject at once). The drizzle-pg refused/timeout probes therefore run over a pg `Pool`
  (drizzle's documented setup), whose queued queries do reject.
- drizzle-postgres-js deadlocks if the single connection is reserved first: with `max: 1`,
  holding `sql.reserve()` leaves drizzle's queries queued behind the reservation forever.
  drizzle runs over the pool itself in this harness.
- dblink runs INSIDE the server, so its outbound targets are container-local addresses: the
  live server is the unix socket / port 5432 there, and the host-side 55432 mapping is just a
  dead port from the container's point of view (the first probes measured exactly that).

## Not part of CI

The capture is not part of `pnpm test` or `pnpm run ci`: it needs a container runtime and it
stops/crashes the server it talks to. A CI job that runs it against a service container is a
possible follow-up; until then, run it by hand when a driver version changes or before trusting a
`U` shape.

## What the 2026-12-15 run could not provoke

Everything else in `captured-2026-12-15.json` was provoked. What stayed out, and why:

- SQLSTATEs `08000`, `08004`, `08006`, `08007` — no server path found: every dblink connection
  failure answers 08001 (or 08003 for the one function without a connstr fallback), and no
  in-query path makes the server raise them (PG's own docs tie 08006 to driver-side detection).
- A driver-delivered 08P01 — as of the 2026-12-15 run: drivers never send a malformed message,
  so the server's real 08P01 needed a raw socket, and what a driver's caller sees for a
  protocol bug is the closed socket. The Bind-mismatch provocation joined on 2026-12-16
  (`bind-parameter-count-08P01`, the connection-shape probe above): pg 8.23.1 parses the
  unnamed statement and binds BOTH values when the values array is longer than the text's
  `$n` list, so a driver DOES deliver a server-sent 08P01 — for the client's own bug.
- The pg FATAL 57P02 ErrorResponse — PG does not send it to clients; twice captured (16.15, 16.16)
  as a WARNING NoticeResponse plus codeless driver throws.
- Prisma `P1002` — attempted (capture-prisma.mjs, Prisma 6.19.3 with a generated client, pinned
  here only): a listener that accepts and never answers with `connect_timeout=2` produced P1001
  from `$connect()` and the codeless lazy-connect shape from the first query; a non-routable
  address and an accept-then-reset listener came out as the same "Can't reach database server"
  shapes (the `prisma6-syns-dropped` id keeps its name as an evidence key, but 10.255.255.1
  answers EHOSTUNREACH on this network — measured 2026-12-15 and 2026-12-16, in 0.46 to 3.5 s —
  so that entry holds Prisma 6's answer to a refused route, not a SYN drop; Prisma 6 has no
  P1008/P1017 — those are Prisma 7 adapter-pg shapes, and adapter-pg's P1008/P1017 were captured
  the same day by the connection probe, `prisma7-timed-out` and `prisma7-connection-reset`
  above). "Reached but timed out" never surfaced — still true after the 2026-12-16 TEST-NET-1
  run (`prisma6-timed-out-connect`/`-query`, above): against truly dropped SYNs with no connect
  timeout the Rust engine answered P1001 after ~5 s of its own, so the fixture keeps its
  docs-sourced message.
- The Prisma `P2011` model-query shapes and the raw `P2010` shapes of both generations were
  source-read `U` until the same day's NOT NULL probes provoked them against this PostgreSQL
  16.16 — Prisma 6 first (`capture-prisma-not-null.mjs`, above), then Prisma 7 through the
  driver adapters (`prisma7/`, a second generated client); the entries are in the evidence
  document and the fixtures say so. The unique-violation location shapes joined them later the
  same day (the unique probes, above): Prisma 6's `meta.target: null` (the trigger-raised 23505
  with NO detail — the reading's `CannotParse`) and adapter-pg's `{ fields }` (the trigger-raised
  23505 with a parseable detail and no constraint name); the expression index's
  `Key (lower(email))=(…)` detail parsed on both generations, contrary to the reading's
  suspicion. So did the nine hand-transcribed Prisma connection-failure fixtures (#88/#99,
  2026-11-19): the connection probe (above) captured all nine against this 16.16 — four field
  for field, five with own-prop rebuild deltas (`retryable` on the two initialization errors,
  `detail`/`column`/`hint` on the two Prisma 7 57P01 causes, and `prisma7Unreachable`'s
  transcribed `message: "DatabaseNotReachable"` prop absent from the live error; the fixtures
  hold the captured form). Still source-read `U`: Prisma's `P1002` (see above) and Prisma 6's MySQL
  `meta.target` string (no MySQL here).
