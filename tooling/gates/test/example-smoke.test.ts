/**
 * The example-app smoke's own logic (#119): the pure parts (`actionIdFor` over fixture manifests,
 * `parseArgs`, the check predicates) and the CLI's exit handling, driven against a fixture app
 * tree (fake server-reference-manifest, fake vendored encodeReply, empty package dists) and a
 * stub HTTP server that imitates the built app - started BY the CLI through
 * `--runtime node <stub>`, the way a `--runtime` run starts a server. The real end-to-end run
 * needs `pnpm run build` and `pnpm run build:examples` and is NOT part of `pnpm test`: it runs
 * through `pnpm run smoke:example` and its CI job.
 */
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import {
  actionIdFor,
  duplicateDisplayName,
  flightHasConflict,
  flightHasValidation,
  invalidDisplayName,
  isPortFree,
  isProblemNotFound,
  isRedirectToProfile,
  parseArgs,
  savedDisplayName,
  type ServerReferenceManifest
} from "../src/example-smoke.ts"

const runner = join(import.meta.dirname, "..", "src", "example-smoke.ts")

/** A fixture app tree the CLI can start its stub against, with everything `preconditions` wants. */
const app = mkdtempSync(join(tmpdir(), "example-smoke-app-"))
/** A bare directory: no `.next`, so the CLI must fail with the build hint before spawning anything. */
const noBuild = mkdtempSync(join(tmpdir(), "example-smoke-nobuild-"))
afterAll(() => {
  rmSync(app, { recursive: true, force: true })
  rmSync(noBuild, { recursive: true, force: true })
})

const manifest: ServerReferenceManifest = {
  node: { a1b2c3: { exportedName: "updateProfile" }, d4e5f6: { exportedName: "otherAction" } }
}

writeFileSync(
  join(app, "package.json"),
  JSON.stringify({
    name: "@fixture/example-app",
    private: true,
    dependencies: {
      "@friday-friday/core": "workspace:*",
      "@friday-friday/next": "workspace:*",
      "@friday-friday/schema": "workspace:*"
    }
  })
)
mkdirSync(join(app, ".next", "server"), { recursive: true })
writeFileSync(join(app, ".next", "server", "server-reference-manifest.json"), JSON.stringify(manifest))
for (const pkg of ["core", "next", "schema"]) {
  mkdirSync(join(app, "node_modules", "@friday-friday", pkg, "dist"), { recursive: true })
}
// The fake `next` the CLI's loadEncoder resolves: a vendored encodeReply that re-emitss the
// FormData's fields the way the real one does (prefixed `_1_<field>`), so the stub can read the
// submitted values back out of the multipart body the way the real action handler does.
mkdirSync(join(app, "node_modules", "next", "dist", "bin"), { recursive: true })
writeFileSync(join(app, "node_modules", "next", "dist", "bin", "next"), "")
mkdirSync(join(app, "node_modules", "next", "dist", "compiled", "react-server-dom-webpack"), { recursive: true })
writeFileSync(join(app, "node_modules", "next", "package.json"), JSON.stringify({ name: "next", type: "commonjs" }))
writeFileSync(
  join(app, "node_modules", "next", "dist", "compiled", "react-server-dom-webpack", "client.node.js"),
  "exports.encodeReply = async (args) => {\n" +
    "  const out = new FormData()\n" +
    "  const source = args[1]\n" +
    "  if (source && typeof source.entries === \"function\") {\n" +
    "    for (const [k, v] of source.entries()) out.set('_1_' + k, String(v))\n" +
    "  }\n" +
    "  return out\n" +
    "}\n"
)

// The stub the CLI starts (it reads the `-p <port>` the script appends, like a next start would).
// It answers per value: "Grace Hopper" saves and redirects, the other fixture user's name
// conflicts, anything else fails validation - dispatching on the value, not on call order.
writeFileSync(
  join(app, "stub-server.mjs"),
  String.raw`import { createServer } from "node:http"
const argv = process.argv.slice(2)
const port = Number(argv[argv.indexOf("-p") + 1])
let savedGrace = false
const field = (body, contentType, name) => {
  const boundary = /boundary=([^;]+)/.exec(contentType)
  if (boundary === null) return ""
  const at = body.indexOf('name="' + name + '"')
  if (at < 0) return ""
  const start = body.indexOf("\r\n\r\n", at)
  if (start < 0) return ""
  const end = body.indexOf("\r\n--" + boundary[1], start)
  return end < 0 ? "" : body.slice(start + 4, end)
}
const send = (res, status, headers, body) => {
  res.writeHead(status, headers)
  res.end(body)
}
createServer((req, res) => {
  const url = req.url ?? "/"
  if (process.env.STUB_BREAK === "root" && url === "/") {
    send(res, 200, {}, "broken root")
    return
  }
  if (req.method === "POST" && url === "/profile") {
    let raw = ""
    req.on("data", (chunk) => {
      raw += chunk
    })
    req.on("end", () => {
      const name = field(raw, String(req.headers["content-type"] ?? ""), "_1_displayName")
      if (name === "Grace Hopper") {
        savedGrace = true
        send(res, 200, { "x-action-redirect": "/profile/saved?id=u_1;push" }, "2:{}")
      } else if (name.toLowerCase() === "charles babbage") {
        send(res, 200, {}, '1:{"ok":false,"error":{"_tag":"Conflict","field":"displayName"}}')
      } else {
        send(
          res,
          200,
          {},
          '1:{"ok":false,"error":{"_tag":"ValidationFailure","field":"displayName","message":"Display name needs at least 2 characters"}}'
        )
      }
    })
    return
  }
  if (url === "/") {
    send(res, 307, { location: "/profile" }, "")
    return
  }
  if (url === "/profile") {
    send(
      res,
      200,
      { "content-type": "text/html" },
      '<h1>Profile</h1><form><input name="displayName" value="Ada Lovelace"><textarea name="bio">First programmer.</textarea></form>'
    )
    return
  }
  if (url === "/profile/saved?id=u_1") {
    const shown = savedGrace ? "Grace Hopper" : "Ada Lovelace"
    send(
      res,
      200,
      { "content-type": "text/html" },
      "<h1>Saved</h1><p>Profile u_1 (" + shown + ") was saved.</p><p>First programmer.</p>"
    )
    return
  }
  if (url === "/profile/saved?id=ghost") {
    send(res, 404, {}, "NEXT_NOT_FOUND")
    return
  }
  if (url === "/api/profile?id=u_1") {
    const shown = savedGrace ? "Grace Hopper" : "Ada Lovelace"
    send(res, 200, { "content-type": "application/json" }, JSON.stringify({ id: "u_1", displayName: shown }))
    return
  }
  if (url === "/api/profile?id=ghost") {
    send(res, 404, { "content-type": "application/problem+json" }, JSON.stringify({ tag: "NotFound" }))
    return
  }
  send(res, 500, {}, "stub has no route for " + url)
}).listen(port, "127.0.0.1")
`
)

const diesAtOnce = join(app, "dies-at-once.mjs")
writeFileSync(diesAtOnce, "console.log(\"boom\")\nprocess.exit(1)\n")

interface CliRun {
  readonly code: number
  readonly out: string
  readonly err: string
}

const cli = (
  appDir: string,
  extra: { readonly env?: Record<string, string>; readonly args?: ReadonlyArray<string> } = {}
): CliRun => {
  const child = spawnSync(process.execPath, [runner, "--app", appDir, ...(extra.args ?? [])], {
    encoding: "utf8",
    env: { ...process.env, ...extra.env }
  })
  return { code: child.status ?? 1, out: child.stdout ?? "", err: child.stderr ?? "" }
}

describe("actionIdFor", () => {
  it("takes the node entry whose exportedName names the action; the id differs per build", () => {
    expect(actionIdFor(manifest, "updateProfile")).toBe("a1b2c3")
    expect(actionIdFor(manifest, "otherAction")).toBe("d4e5f6")
  })

  it("is undefined for a manifest that registers no such action (or no node map at all)", () => {
    expect(actionIdFor({ node: { x: { exportedName: "helper" } } }, "updateProfile")).toBeUndefined()
    expect(actionIdFor({}, "updateProfile")).toBeUndefined()
  })
})

describe("check predicates", () => {
  it("isRedirectToProfile accepts the 307/308 with location exactly /profile, nothing else", () => {
    expect(isRedirectToProfile(307, "/profile")).toBe(true)
    expect(isRedirectToProfile(308, "/profile")).toBe(true)
    expect(isRedirectToProfile(200, "/profile")).toBe(false)
    expect(isRedirectToProfile(307, "/")).toBe(false)
    expect(isRedirectToProfile(307, "")).toBe(false)
    expect(isRedirectToProfile(307, "/profile-x")).toBe(false)
    expect(isRedirectToProfile(307, "/profile/extra")).toBe(false)
  })

  it("isProblemNotFound needs the status, the problem+json type and the tag together", () => {
    expect(isProblemNotFound(404, "application/problem+json", "NotFound")).toBe(true)
    expect(isProblemNotFound(200, "application/problem+json", "NotFound")).toBe(false)
    expect(isProblemNotFound(404, "application/json", "NotFound")).toBe(false)
    expect(isProblemNotFound(404, "application/problem+json", "Conflict")).toBe(false)
  })

  it("flightHasConflict reads the tagged Conflict row, and only it", () => {
    expect(flightHasConflict("1:{\"ok\":false,\"error\":{\"_tag\":\"Conflict\",\"field\":\"displayName\"}}")).toBe(true)
    expect(flightHasConflict("1:{\"ok\":true,\"value\":{\"id\":\"u_1\"}}")).toBe(false)
    // a body that merely mentions Conflict, without the tagged row, is not the conflict state
    expect(flightHasConflict("1:[\"a flight row that mentions Conflict in passing\"]")).toBe(false)
    expect(flightHasValidation("1:{\"ok\":false,\"error\":{\"_tag\":\"Conflict\",\"field\":\"displayName\"}}")).toBe(
      false
    )
  })

  it("flightHasValidation reads the ValidationFailure row with its per-field message", () => {
    expect(
      flightHasValidation(
        "1:{\"ok\":false,\"error\":{\"_tag\":\"ValidationFailure\",\"field\":\"displayName\",\"message\":\"Display name needs at least 2 characters\"}}"
      )
    ).toBe(true)
    // the row the real app sends (captured over the wire 2026-12-15): the message and the
    // displayName path live in the issue's `issues` array
    expect(
      flightHasValidation(
        "1:{\"ok\":false,\"error\":{\"_tag\":\"ValidationFailure\",\"issues\":[{\"message\":\"Display name needs at least 2 characters\",\"path\":[\"displayName\"]}]}}"
      )
    ).toBe(true)
    expect(
      flightHasValidation(
        "1:{\"ok\":false,\"error\":{\"_tag\":\"ValidationFailure\",\"field\":\"bio\",\"message\":\"...\"}}"
      )
    ).toBe(false)
    // a body that merely mentions ValidationFailure, without the tagged row, is not the state
    expect(flightHasValidation("1:[\"a flight row that mentions ValidationFailure in passing\"]")).toBe(false)
    expect(
      flightHasConflict(
        "1:{\"ok\":false,\"error\":{\"_tag\":\"ValidationFailure\",\"field\":\"displayName\",\"message\":\"Display name needs at least 2 characters\"}}"
      )
    ).toBe(false)
  })
})

describe("parseArgs", () => {
  it("defaults the app to the repo's example and leaves the runtime unset", () => {
    const parsed = parseArgs([])
    expect(parsed).not.toBe("usage")
    expect(parsed === "usage" ? "" : parsed.app).toBe(
      join(import.meta.dirname, "..", "..", "..", "examples", "next-app")
    )
    expect(parsed === "usage" ? undefined : parsed.runtime).toBeUndefined()
  })

  it("reads --app and, variadic, --runtime (everything after it)", () => {
    const parsed = parseArgs(["--app", "/tmp/app", "--runtime", "bun", "--bun", "/tmp/next"])
    expect(parsed).not.toBe("usage")
    expect(parsed === "usage" ? "" : parsed.app).toBe("/tmp/app")
    expect(parsed === "usage" ? undefined : parsed.runtime).toEqual(["bun", "--bun", "/tmp/next"])
  })

  it("is a usage error for an unknown flag or a valueless --app", () => {
    expect(parseArgs(["--bogus"])).toBe("usage")
    expect(parseArgs(["--app"])).toBe("usage")
  })
})

describe("CLI exit handling", () => {
  it("exits 0 against a passing stub: eleven ok lines, the stub's port free afterwards", async () => {
    const run = cli(app, { args: ["--runtime", "node", join(app, "stub-server.mjs")] })
    expect(run.err).toBe("")
    expect(run.code).toBe(0)
    expect((run.out.match(/^ok   /gm) ?? []).length).toBe(11)
    expect(run.out).toContain("ok   GET / redirects to /profile")
    expect(run.out).toContain(`ok   GET /profile/saved?id=u_1 shows the name the valid submit saved`)
    const port = Number(/on 127\.0\.0\.1:(\d+)/.exec(run.out)?.[1])
    expect(port).toBeGreaterThan(0)
    expect(await isPortFree(port)).toBe(true)
  }, 20_000)

  it("exits 1 with the observed status when a stub answers the wrong status", () => {
    const run = cli(app, {
      env: { STUB_BREAK: "root" },
      args: ["--runtime", "node", join(app, "stub-server.mjs")]
    })
    expect(run.code).toBe(1)
    expect(run.err).toContain("FAIL GET / redirects to /profile")
    expect(run.err).toContain("status 200")
  }, 20_000)

  it("exits 1 with the build hint when the app was never built (no .next)", () => {
    const run = cli(noBuild)
    expect(run.code).toBe(1)
    expect(run.err).toContain(`${noBuild}: .next is missing (run \`pnpm run build:examples\` first)`)
  })

  it("exits 1 with the command's output when the start command dies at once", () => {
    const run = cli(app, { args: ["--runtime", "node", diesAtOnce] })
    expect(run.code).toBe(1)
    expect(run.err).toContain("exited (code 1) before answering")
    expect(run.err).toContain("boom")
  }, 20_000)

  it("exits 1 with a usage line for an unknown flag", () => {
    const run = cli(app, { args: ["--bogus"] })
    expect(run.code).toBe(1)
    expect(run.err).toContain("usage:")
  })

  it(`knows the fixture names it submits (${savedDisplayName} last, because that call mutates)`, () => {
    // The store keeps the valid submit's name, so the valid submit must run last and the final
    // check must read it back; these constants are what both the checks and the stub dispatch on.
    expect(savedDisplayName).toBe("Grace Hopper")
    expect(duplicateDisplayName).toBe("charles babbage")
    expect(invalidDisplayName).toBe("a")
  })
})
