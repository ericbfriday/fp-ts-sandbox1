/**
 * Example-app smoke (#119): the BUILT example app is started and exercised over HTTP.
 *
 *   node tooling/gates/src/example-smoke.ts [--app <dir>] [--runtime <command...>]
 *                                                             (pnpm run smoke:example; needs build)
 *
 * Why this exists: on 2026-12-15 a bug where EVERY submit of examples/next-app's profile form
 * answered 500 was caught only by a hand-run browser - `next build` and every existing gate were
 * green, because nothing in CI ever RAN the built app. This gate runs it. It finds a free
 * loopback port, starts the built app there directly (`node <app>/node_modules/next/dist/bin/next
 * start --hostname 127.0.0.1 -p <port>`, spawned in its own process group), waits for it to
 * answer, and checks over plain HTTP:
 *
 * - the routes the example's README documents: GET / -> 307 to /profile; /profile renders the
 *   form with the fixture values; /profile/saved?id=u_1 -> 200, ?id=ghost -> 404; the route
 *   handler answers 200 JSON and 404 application/problem+json with tag NotFound;
 * - the profile form's server action, called the way the browser calls it: POST /profile with
 *   the Next-Action header and a body encoded by `encodeReply`. The encoder is next's OWN
 *   vendored react-server-dom-webpack client, resolved by path from the app's installed next -
 *   NOT a react-server-dom-webpack dependency (a second copy could drift from the protocol the
 *   server's own decoder speaks). The action id is read from the build's
 *   `.next/server/server-reference-manifest.json` (it differs per build). A Conflict form state
 *   for the other fixture user's name and a ValidationFailure form state with the per-field
 *   message must come back as data; a valid submit must carry the redirect out as
 *   x-action-redirect.
 *
 * The valid submit MUTATES the app's in-memory store, so it runs last and the final check reads
 * the saved name back through the saved page. Afterwards the server's whole process group is
 * stopped (SIGTERM, escalating to SIGKILL after a grace period) and the port must be free again -
 * a port still held at the end is a failure of this check; listening PIDs are reported from lsof
 * as diagnostics, and nothing outside the group this script started is ever signalled. A signal
 * the script survives (SIGTERM, SIGINT) stops the server before it dies; a SIGKILL cannot be
 * handled and does orphan the server, which sits in its own process group by design.
 *
 * What this check cannot see: hydration and any client-side error, the typed value the browser
 * keeps in the fields after a rejected submit, the browser following the redirect, the pending
 * button state - all of that is browser-only; this check speaks plain HTTP.
 *
 * `--runtime <command...>` replaces `node <next bin>` as the command that starts the server (the
 * script still appends `start --hostname 127.0.0.1 -p <port>`). It exists so the same checks can
 * be MEASURED under other runtimes (bun, deno); it adds no CI row and claims no support - whether
 * the example app ever runs on anything but Node is the maintainer's call (ADR-0004).
 *
 * Needs `pnpm run build` (the packages' dist) and `pnpm run build:examples` (.next) first.
 */
/* oxlint-disable no-console -- CLI tool: stdout/stderr are the interface */
import { spawn, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { type AddressInfo, createServer } from "node:net"
import { join } from "node:path"

const READY_TIMEOUT_MS = 30_000
const POLL_MS = 250
const STOP_GRACE_MS = 5_000
const PORT_FREE_TIMEOUT_MS = 3_000
const TAIL_CHARS = 4_000

/** The display name the valid submit saves; the store keeps it, so that submit must run last. */
export const savedDisplayName = "Grace Hopper"
/** u_2's display name (case-insensitively): the submit that must answer Err(Conflict). */
export const duplicateDisplayName = "charles babbage"
/** A one-character display name: the submit that must answer Err(ValidationFailure). */
export const invalidDisplayName = "a"

const savedBio = "Rear admiral; coined the term compiler."

/** The parts of Next's `server-reference-manifest.json` the action-id lookup reads. */
export interface ServerReferenceManifest {
  readonly node?: Readonly<Record<string, { readonly exportedName?: string }>>
}

/** The id Next registered the named server action under for THIS build, else undefined. */
export const actionIdFor = (
  manifest: ServerReferenceManifest,
  exportedName: string
): string | undefined =>
  Object.entries(manifest.node ?? {}).find(([, entry]) => entry.exportedName === exportedName)?.[0]

/** Whether a response is the root page's redirect to the profile form: 307 or 308 with location
 * exactly `/profile` (the value the app sends; a redirect to `/profile-x` must not pass). */
export const isRedirectToProfile = (status: number, location: string): boolean =>
  (status === 307 || status === 308) && location === "/profile"

/** Whether a response is the route handler's problem+json 404 for a missing profile. */
export const isProblemNotFound = (status: number, contentType: string, tag: string): boolean =>
  status === 404 && contentType.includes("application/problem+json") && tag === "NotFound"

/** Whether a flight payload carries the action's Err(Conflict) form state for displayName: the
 * tagged row the app sends is `{"ok":false,"error":{"_tag":"Conflict","field":"displayName"}}`. */
export const flightHasConflict = (body: string): boolean =>
  body.includes("\"_tag\":\"Conflict\"") && body.includes("displayName")

/** Whether a flight payload carries the action's Err(ValidationFailure) and its per-field message:
 * the tagged row the app sends is `{"ok":false,"error":{"_tag":"ValidationFailure","issues":[...]}}`. */
export const flightHasValidation = (body: string): boolean =>
  body.includes("\"_tag\":\"ValidationFailure\"") &&
  body.includes("displayName") &&
  body.includes("Display name needs at least 2 characters")

/** A free loopback port: bind a listener on port 0, read the port, close. */
export const findFreePort = (host = "127.0.0.1"): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", (err: Error): void => {
      reject(new Error(`could not find a free loopback port: ${err.message}`))
    })
    probe.listen(0, host, () => {
      // oxlint-disable-next-line no-unsafe-type-assertion -- a TCP listener's address is an AddressInfo
      const port = (probe.address() as AddressInfo).port
      probe.close(() => {
        resolve(port)
      })
    })
  })

/** Whether a TCP listener can bind the port again - the port is free. */
export const isPortFree = (port: number, host = "127.0.0.1"): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer()
    probe.once("error", () => {
      resolve(false)
    })
    probe.listen(port, host, () => {
      probe.close(() => {
        resolve(true)
      })
    })
  })

/** `lsof -nP -iTCP:<port> -sTCP:LISTEN`, for diagnostics only; "" when lsof is absent. */
export const lsofListeners = (port: number): string => {
  const listed = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" })
  return listed.status === 0 ? listed.stdout.trim() : ""
}

const delay = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** Retries `isPortFree` over a grace period: the kernel releases a killed listener quickly. */
export const waitPortFree = async (port: number, timeoutMs: number = PORT_FREE_TIMEOUT_MS): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await isPortFree(port)) return true
    if (Date.now() >= deadline) return false
    await delay(POLL_MS)
  }
}

export interface StartedServer {
  /** The server process's pid; it is its process group's leader, so the group is `-pid`. */
  readonly pid: number
  /** The command line that was spawned, for messages. */
  readonly command: string
  /** The exit code, resolving once the process exits (null when it could not be spawned). */
  readonly exited: () => Promise<number | null>
  /** The last characters of the server's combined stdout+stderr, for failure messages. */
  readonly tail: () => string
  /** SIGTERMs the process group, escalates to SIGKILL after a grace period, waits for the exit. */
  readonly stop: () => Promise<void>
}

const STILL_RUNNING = Symbol("server still running")

/**
 * Starts the app's server in its own process group (`detached`), its stdout/stderr buffered down
 * to the last `TAIL_CHARS` characters. Default command: `node <app>/node_modules/next/dist/bin/next`;
 * `runtime` replaces it. `start --hostname 127.0.0.1 -p <port>` is always appended, so the app
 * binds the loopback interface only.
 */
export const startServer = (
  app: string,
  port: number,
  runtime?: ReadonlyArray<string>
): StartedServer => {
  const command = runtime ?? [process.execPath, join(app, "node_modules", "next", "dist", "bin", "next")]
  const tail = [...command, "start", "--hostname", "127.0.0.1", "-p", String(port)].join(" ")
  const child = spawn(command[0] ?? "", [...command.slice(1), "start", "--hostname", "127.0.0.1", "-p", String(port)], {
    cwd: app,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"]
  })
  let output = ""
  const onChunk = (chunk: Buffer | string): void => {
    output = (output + String(chunk)).slice(-TAIL_CHARS)
  }
  child.stdout?.on("data", onChunk)
  child.stderr?.on("data", onChunk)
  child.on("error", (err: Error): void => {
    output = `${output}\ncould not spawn the server: ${err.message}`.slice(-TAIL_CHARS)
  })
  let exitedPromise: Promise<number | null> | undefined
  const exited = (): Promise<number | null> => {
    exitedPromise ??= new Promise<number | null>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve(child.exitCode)
        return
      }
      child.once("exit", (code) => {
        resolve(code)
      })
      child.once("error", () => {
        resolve(null)
      })
    })
    return exitedPromise
  }
  const killGroup = (signal: NodeJS.Signals): void => {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, signal)
    } catch {
      // the group is already gone - nothing of ours is left to signal
    }
  }
  const stop = (): Promise<void> =>
    (async () => {
      killGroup("SIGTERM")
      const outcome = await Promise.race([exited(), delay(STOP_GRACE_MS).then(() => STILL_RUNNING)])
      if (outcome !== STILL_RUNNING) return
      killGroup("SIGKILL")
      await exited()
    })()
  return { pid: child.pid ?? -1, command: tail, exited, tail: (): string => output.trim(), stop }
}

export interface Readiness {
  readonly up: boolean
  /** The exit code when the server died before answering; null when it only ran out of time. */
  readonly exitCode: number | null
}

const answersHttp = async (url: string): Promise<boolean> => {
  try {
    // Any answer at all means the server is up; what the answer says is the checks' business.
    await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(2_000) })
    return true
  } catch {
    return false
  }
}

/** Polls `GET <base>/` until it answers, the server exits first, or `timeoutMs` (30 s) pass. */
export const waitReady = async (
  base: string,
  exited: () => Promise<number | null>,
  timeoutMs: number = READY_TIMEOUT_MS
): Promise<Readiness> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await answersHttp(`${base}/`)) return { up: true, exitCode: null }
    const gone = await Promise.race([
      exited().then((code): Readiness => ({ up: false, exitCode: code })),
      delay(POLL_MS).then((): null => null)
    ])
    if (gone !== null) return gone
    if (Date.now() >= deadline) return { up: false, exitCode: null }
  }
}

/** Encodes a server-action call's arguments into a request body, the way next's client does. */
export type EncodeReply = (args: ReadonlyArray<unknown>) => Promise<FormData | string>

/**
 * Resolves `encodeReply` from the app's OWN installed next, by path. next's `exports` map does
 * not expose the compiled client, and the check must not depend on a standalone
 * react-server-dom-webpack package: a second copy could drift from the protocol the server's
 * own vendored decoder speaks, so resolving next's copy keeps the two in lockstep.
 */
export const loadEncoder = (app: string): EncodeReply => {
  const requireFromApp = createRequire(join(app, "package.json"))
  const vendored: unknown = requireFromApp("next/dist/compiled/react-server-dom-webpack/client.node.js")
  // oxlint-disable-next-line no-unsafe-type-assertion -- probed below, with a clear message
  const encodeReply = (vendored as { encodeReply?: EncodeReply }).encodeReply
  if (typeof encodeReply !== "function") {
    throw new Error(`${app}: next's vendored react-server-dom-webpack client exports no encodeReply`)
  }
  return (args) => encodeReply(args)
}

/**
 * What must exist before the check can run: the app's `.next` build, the suite packages' `dist`
 * (next start resolves them through the app's node_modules), and the `next` install the default
 * start command points at.
 */
export const preconditions = (app: string): ReadonlyArray<string> => {
  const problems: Array<string> = []
  if (!existsSync(join(app, ".next"))) {
    problems.push(`${app}: .next is missing (run \`pnpm run build:examples\` first)`)
  }
  if (existsSync(join(app, "package.json"))) {
    // oxlint-disable-next-line no-unsafe-type-assertion -- package.json is the shape npm defines
    const manifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as {
      readonly dependencies?: Readonly<Record<string, string>>
    }
    for (const dep of Object.keys(manifest.dependencies ?? {}).filter((d) => d.startsWith("@friday-friday/"))) {
      if (!existsSync(join(app, "node_modules", dep, "dist"))) {
        problems.push(`${dep}: dist is missing (run \`pnpm run build\` first)`)
      }
    }
  }
  if (!existsSync(join(app, "node_modules", "next", "dist", "bin", "next"))) {
    problems.push(`${app}: next is not installed (run \`pnpm install\` first)`)
  }
  return problems
}

export interface CheckFailure {
  readonly check: string
  readonly expected: string
  readonly observed: string
}

const ascii = (text: string): string => text.replace(/[^\x20-\x7E]/g, "?")

/** A bounded, one-line, quoted excerpt of a response body, for failure messages. */
const excerpt = (body: string, max = 160): string =>
  JSON.stringify(`${ascii(body.replace(/\s+/g, " ").trim()).slice(0, max)}${body.length > max ? "..." : ""}`)

const jsonField = (body: string, key: string): string | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null || !(key in parsed)) return undefined
  // oxlint-disable-next-line no-unsafe-type-assertion -- narrowed to a non-null object above
  const value = (parsed as Record<string, unknown>)[key]
  return typeof value === "string" ? value : undefined
}

interface FetchResponse {
  readonly status: number
  readonly contentType: string
  readonly location: string
  readonly body: string
}

/**
 * Runs every check against `base` - any server that answers there, real or stub. Prints one
 * `ok   <check>` line per passing check and a FAIL line with expected and observed for a failing
 * one; returns the failures (empty when everything passed). The valid submit runs last because
 * it is the one call that mutates the app's store, and the final check reads its effect back
 * through a page.
 */
export const runChecks = async (
  base: string,
  actionId: string | undefined,
  encode: EncodeReply
): Promise<ReadonlyArray<CheckFailure>> => {
  const failures: Array<CheckFailure> = []
  const check = (name: string, passed: boolean, expected: string, observed: string): void => {
    if (passed) {
      console.log(`ok   ${name}`)
      return
    }
    console.log(`FAIL ${name}`)
    console.log(`     expected: ${expected}`)
    console.log(`     observed: ${observed}`)
    failures.push({ check: name, expected, observed })
  }
  const get = async (path: string): Promise<FetchResponse> => {
    const res = await fetch(base + path, { redirect: "manual" })
    return {
      status: res.status,
      contentType: res.headers.get("content-type") ?? "",
      location: res.headers.get("location") ?? "",
      body: await res.text()
    }
  }
  const postAction = async (
    displayName: string
  ): Promise<{ readonly status: number; readonly redirect: string; readonly body: string }> => {
    const form = new FormData()
    form.set("displayName", displayName)
    form.set("bio", savedBio)
    // encodeReply resolves to the BODY itself: a FormData (which fetch sends as multipart) when
    // the call's arguments carry one, else the flight string; fetch sets the content type.
    const body = await encode([{ ok: null }, form])
    const res = await fetch(`${base}/profile`, {
      method: "POST",
      redirect: "manual",
      headers: { "Next-Action": actionId },
      body
    })
    return {
      status: res.status,
      redirect: res.headers.get("x-action-redirect") ?? "",
      body: await res.text()
    }
  }

  const root = await get("/")
  check(
    "GET / redirects to /profile",
    isRedirectToProfile(root.status, root.location),
    "status 307 or 308 with location /profile",
    `status ${root.status}, location ${root.location || "(none)"}`
  )

  const form = await get("/profile")
  const formMarkers = ["<h1>Profile</h1>", "name=\"displayName\"", "Ada Lovelace", "First programmer."]
  const missingMarkers = formMarkers.filter((marker) => !form.body.includes(marker))
  check(
    "GET /profile renders the form with the fixture values",
    form.status === 200 && missingMarkers.length === 0,
    `status 200 showing ${formMarkers.join(", ")}`,
    `status ${form.status}, missing: ${missingMarkers.length === 0 ? "none" : missingMarkers.join(" | ")}`
  )

  const saved = await get("/profile/saved?id=u_1")
  check(
    "GET /profile/saved?id=u_1 shows the saved profile",
    saved.status === 200 && saved.body.includes("Ada Lovelace") && saved.body.includes("First programmer."),
    "status 200 showing Ada Lovelace's profile",
    `status ${saved.status}, shows Ada Lovelace: ${String(saved.body.includes("Ada Lovelace"))}`
  )

  const ghostPage = await get("/profile/saved?id=ghost")
  check(
    "GET /profile/saved?id=ghost answers 404",
    ghostPage.status === 404,
    "status 404 (the notFound() sentinel page)",
    `status ${ghostPage.status}`
  )

  const profileJson = await get("/api/profile?id=u_1")
  check(
    "GET /api/profile?id=u_1 answers 200 JSON",
    profileJson.status === 200 &&
      profileJson.contentType.includes("application/json") &&
      jsonField(profileJson.body, "displayName") === "Ada Lovelace",
    "status 200 application/json with displayName Ada Lovelace",
    `status ${profileJson.status}, content-type ${profileJson.contentType || "(none)"}, displayName ${
      jsonField(profileJson.body, "displayName") ?? "(none)"
    }`
  )

  const problemJson = await get("/api/profile?id=ghost")
  const tag = jsonField(problemJson.body, "tag")
  check(
    "GET /api/profile?id=ghost answers 404 problem+json NotFound",
    isProblemNotFound(problemJson.status, problemJson.contentType, tag ?? ""),
    "status 404, application/problem+json, \"tag\": \"NotFound\"",
    `status ${problemJson.status}, content-type ${problemJson.contentType || "(none)"}, tag ${tag ?? "(none)"}`
  )

  check(
    "the build registers the updateProfile server action",
    actionId !== undefined,
    "a node entry with exportedName updateProfile in .next/server/server-reference-manifest.json",
    actionId === undefined ? "no such entry - the action cannot be called over HTTP" : `id ${actionId}`
  )
  const actionChecks = [
    "POST updateProfile with the other profile's name answers Conflict",
    "POST updateProfile with a one-character name answers ValidationFailure",
    "POST updateProfile with a valid name redirects to the saved page",
    "GET /profile/saved?id=u_1 shows the name the valid submit saved"
  ]
  if (actionId === undefined) {
    for (const name of actionChecks) console.log(`skip ${name}: no action id in the build`)
    return failures
  }

  const conflict = await postAction(duplicateDisplayName)
  check(
    actionChecks[0] ?? "",
    conflict.status === 200 && flightHasConflict(conflict.body),
    "status 200 with a \"_tag\":\"Conflict\" row naming field displayName (the failure came back as data)",
    `status ${conflict.status}, has the tagged Conflict row: ${
      String(conflict.body.includes("\"_tag\":\"Conflict\""))
    }, excerpt ${excerpt(conflict.body)}`
  )

  const invalid = await postAction(invalidDisplayName)
  check(
    actionChecks[1] ?? "",
    invalid.status === 200 && flightHasValidation(invalid.body),
    "status 200 with a ValidationFailure row for displayName (\"Display name needs at least 2 characters\")",
    `status ${invalid.status}, mentions ValidationFailure: ${
      String(invalid.body.includes("ValidationFailure"))
    }, excerpt ${excerpt(invalid.body)}`
  )

  const valid = await postAction(savedDisplayName)
  check(
    actionChecks[2] ?? "",
    valid.status === 200 && valid.redirect.includes("/profile/saved?id=u_1"),
    "status 200 with x-action-redirect /profile/saved?id=u_1 (the redirect rides the action's response)",
    `status ${valid.status}, x-action-redirect ${valid.redirect || "(none)"}`
  )

  const afterSave = await get("/profile/saved?id=u_1")
  check(
    actionChecks[3] ?? "",
    afterSave.status === 200 && afterSave.body.includes(savedDisplayName),
    `status 200 showing ${savedDisplayName} (the store kept the save)`,
    `status ${afterSave.status}, shows ${savedDisplayName}: ${String(afterSave.body.includes(savedDisplayName))}`
  )

  return failures
}

export interface ParsedArgs {
  readonly app: string
  readonly runtime?: ReadonlyArray<string>
}

/** `--app <dir>` and `--runtime <command...>` (everything after it); app defaults to the repo's example. */
export const parseArgs = (argv: ReadonlyArray<string>): ParsedArgs | "usage" => {
  let app: string | undefined
  let runtime: ReadonlyArray<string> | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--app") {
      const value = argv[i + 1]
      if (value === undefined) return "usage"
      app = value
      i += 1
    } else if (arg === "--runtime") {
      runtime = argv.slice(i + 1)
      break
    } else {
      return "usage"
    }
  }
  const resolvedApp = app ?? join(import.meta.dirname, "..", "..", "..", "examples", "next-app")
  return runtime === undefined ? { app: resolvedApp } : { app: resolvedApp, runtime }
}

const usage = (code: number): never => {
  console.error("usage: node tooling/gates/src/example-smoke.ts [--app <dir>] [--runtime <command...>]")
  process.exit(code)
}

/** Parses or dies with the usage line - the CLI's own view of `parseArgs`. */
const argsOrExit = (argv: ReadonlyArray<string>): ParsedArgs => {
  const parsed = parseArgs(argv)
  return parsed === "usage" ? usage(1) : parsed
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The exit code `exitSoon` has scheduled, if any. A signal landing in the drain window must
 * not change it, and the handler's line must not misreport it. */
let scheduledExit: number | undefined

/**
 * Exits without waiting for the fetch keep-alive sockets (the app's server advertises
 * `Keep-Alive: timeout=5`, which pins the event loop for ~5 s after the last response). The
 * output so far is far under a pipe buffer's 64 KiB, so the queued console writes reach the
 * pipe within the delay; nothing is lost.
 */
const exitSoon = (code: number): void => {
  scheduledExit = code
  setTimeout(() => process.exit(code), 50)
}

/** The server this run started, if any - what the signal handlers stop before dying. */
let activeServer: StartedServer | undefined

/** Set once a signal is being handled: later signals are ignored, and `main` does not report a
 * failure for a wait that this stop interrupted - the handler line already says why we die. */
let signalled = false

/** True while a stop is in flight (the handler's or `main`'s teardown) - a signal landing in
 * that window must not exit at once, which would abandon the graceful stop. */
let stopInFlight = false

const stopAndExit = (signal: NodeJS.Signals): void => {
  if (signalled) return
  signalled = true
  if (scheduledExit !== undefined) {
    // The run has decided and its exit is already scheduled (inside the drain window): the
    // signal changes nothing, and this line must not promise a code the run did not choose.
    console.error(`smoke:example: ${signal} - the run has already finished; its exit ${scheduledExit} stands`)
    return
  }
  const server = activeServer
  activeServer = undefined
  if (server === undefined) {
    if (!stopInFlight) process.exit(1)
    console.error(`smoke:example: ${signal} - the server is already being stopped; exiting 1 when it lands`)
    return
  }
  console.error(`smoke:example: ${signal} - stopping the server, then exiting 1`)
  stopInFlight = true
  void server.stop().then(() => exitSoon(1))
}

const main = async (): Promise<void> => {
  // The server runs in its own process group, so a signal to this one would orphan it; stop the
  // group first, then die. A SIGKILL cannot be handled - it does orphan the server (the header
  // comment says so).
  process.on("SIGTERM", () => stopAndExit("SIGTERM"))
  process.on("SIGINT", () => stopAndExit("SIGINT"))
  const parsed = argsOrExit(process.argv.slice(2))
  if (parsed.runtime !== undefined && parsed.runtime.length === 0) usage(1)
  const app = parsed.app
  const problems = preconditions(app)
  if (problems.length > 0) {
    console.error(problems.join("\n"))
    process.exit(1)
  }
  let port: number
  try {
    port = await findFreePort()
  } catch (err) {
    console.error(messageOf(err))
    process.exit(1)
  }
  const base = `http://127.0.0.1:${port}`
  const server = startServer(app, port, parsed.runtime)
  activeServer = server
  console.log(`smoke:example ${app} under ${parsed.runtime?.[0] ?? "node"} on 127.0.0.1:${port}`)
  const fatal: Array<string> = []
  let failures: ReadonlyArray<CheckFailure> = []
  try {
    let actionId: string | undefined
    let encode: EncodeReply | undefined
    try {
      // oxlint-disable-next-line no-unsafe-type-assertion -- the manifest is next's own JSON shape
      const manifest = JSON.parse(
        readFileSync(join(app, ".next", "server", "server-reference-manifest.json"), "utf8")
      ) as ServerReferenceManifest
      actionId = actionIdFor(manifest, "updateProfile")
      encode = loadEncoder(app)
    } catch (err) {
      fatal.push(`${app}: could not read the server action from the build: ${messageOf(err)}`)
    }
    if (encode !== undefined) {
      const ready = await waitReady(base, server.exited)
      // When a signal interrupted the wait (or the checks), the handler has already printed why
      // we are stopping - that state is the stop's doing, not a finding, so nothing is added.
      if (!signalled && !ready.up) {
        fatal.push(
          ready.exitCode === null ?
            `the server did not answer GET ${base}/ within ${READY_TIMEOUT_MS / 1000}s; its last output:\n${
              server.tail() || "(none)"
            }`
            : `the server exited (code ${ready.exitCode}) before answering GET ${base}/; its output:\n${
              server.tail() || "(none)"
            }`
        )
      } else if (!signalled) {
        try {
          failures = await runChecks(base, actionId, encode)
        } catch (err) {
          // a signal mid-checks kills the server under the in-flight requests - those errors are
          // the stop's doing, not findings
          if (!signalled) {
            fatal.push(`checking the app failed: ${messageOf(err)}\nserver output:\n${server.tail() || "(none)"}`)
          }
        }
      }
    }
  } finally {
    activeServer = undefined
    stopInFlight = true
    try {
      await server.stop()
    } catch (err) {
      fatal.push(`stopping the server failed: ${messageOf(err)}`)
    }
    if (!(await waitPortFree(port))) {
      const listeners = lsofListeners(port)
      fatal.push(
        `port ${port} is still listening after the server was stopped${
          listeners === "" ? "" : `; listening:\n${listeners}`
        }`
      )
    }
  }
  // A signalled run exits 1 even when the interrupted wait left nothing to report: the handler
  // line is the reason, and the handler's own exit is also 1 - both agree whichever lands first.
  if (fatal.length > 0 || failures.length > 0) {
    console.error(
      `\n${
        [
          ...fatal,
          ...failures.map(
            (f) => `FAIL ${f.check}\n     expected: ${f.expected}\n     observed: ${f.observed}`
          )
        ].join("\n\n")
      }`
    )
    exitSoon(1)
    return
  }
  if (signalled) {
    exitSoon(1)
    return
  }
  console.log("the port is free again")
  exitSoon(0)
}

if (import.meta.main) void main()
