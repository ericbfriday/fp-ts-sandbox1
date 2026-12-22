/**
 * Publish gate (#65, #51 story 22): `checkPackage` packs a directory with pnpm and checks the
 * tarball, so these tests drive it with throwaway fixture packages and assert on the failures it
 * reports. Each fixture differs from a passing one by exactly one defect.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { bareImports, checkPackage, stripComments, stripSource } from "../src/publish-gate.ts"

const scratch = mkdtempSync(join(tmpdir(), "publish-gate-test-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

type Json = string | number | boolean | null | ReadonlyArray<Json> | { readonly [key: string]: Json }

const good = {
  name: "fixture-pkg",
  version: "0.0.0",
  license: "MIT",
  type: "module",
  repository: { type: "git", url: "git+https://github.com/example/fixture.git", directory: "packages/fixture" },
  exports: {
    ".": { "@friday-friday/source": "./src/index.ts", types: "./dist/index.d.ts", default: "./dist/index.js" },
    "./test/golden": { "@friday-friday/source": "./test/golden.ts" },
    "./package.json": "./package.json"
  },
  publishConfig: {
    exports: {
      ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      "./package.json": "./package.json"
    }
  },
  files: ["dist"],
  peerDependencies: { "peer-dep": "^1" }
} as const

let count = 0
/** Writes a fixture package (manifest + dist) and returns its directory. */
const fixture = (
  manifest: { readonly [key: string]: Json },
  js = `import { x } from "peer-dep"\nexport const a = x\n`,
  dts = "export declare const a: number\n"
): string => {
  count += 1
  const dir = join(scratch, `fixture-${count}`)
  mkdirSync(join(dir, "dist"), { recursive: true })
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest, null, 2))
  writeFileSync(join(dir, "dist", "index.js"), js)
  writeFileSync(join(dir, "dist", "index.d.ts"), dts)
  return dir
}

describe("stripComments (declarations)", () => {
  // A blanked comment becomes spaces; runs of spaces are irrelevant to what these tests assert.
  const squash = (text: string): string => text.replace(/ +/g, " ")
  const keepsLength = (text: string, stripped: string): void => expect(stripped.length).toBe(text.length)

  it("blanks line and block comments and keeps newlines", () => {
    const text = "export declare const a: number // from \"line\"\n/* import \"block\" */\n"
    const stripped = stripComments(text)
    keepsLength(text, stripped)
    expect(squash(stripped)).toBe("export declare const a: number \n \n")
  })

  it("keeps a comment marker inside a string, an escaped quote included", () => {
    const text = `declare const s: "http://x/*y*/" | 'a\\' // not a comment'\n`
    expect(stripComments(text)).toBe(text)
  })

  it("tracks template literals and nested ${…}: comment markers in template text are text", () => {
    const text = "type T = `a//b${\"//x\"}${`inner ${U} /* text */`}c\n` // trailing\n"
    const stripped = stripComments(text)
    keepsLength(text, stripped)
    expect(squash(stripped)).toBe("type T = `a//b${\"//x\"}${`inner ${U} /* text */`}c\n` \n")
  })

  it("with `strings`, blanks what is inside string and template literals as well", () => {
    const text = "const s = \"a/*b*/c\" + 'd//e' + `f${\"g\"}h\\n\nj`\n"
    const stripped = stripComments(text, true)
    keepsLength(text, stripped)
    // The quotes, the `${` and `}`, the backslash escape's two characters and both newlines are counted:
    // what goes blank is the literal text only.
    expect(stripped).toBe("const s = \"       \" + '    ' + ` ${\" \"}   \n `\n")
    expect(stripComments(text)).toBe(text)
  })

  it("leaves type-only imports and re-exports", () => {
    const text = "import type { A } from \"types-only\"\nexport type * from \"type-star\"\n"
    expect(stripComments(text)).toBe(text)
  })
})

describe("bareImports (code only — comments and strings are not imports)", () => {
  const dir = join(scratch, "imports")
  const write = (files: Readonly<Record<string, string>>): string => {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return dir
  }

  it("reads every import form from JS: static, namespace, dynamic, re-export, import.meta aside", () => {
    expect(bareImports(write({
      "a.js": `import "side-effect"\nimport { a as b } from "pkg-a"\nimport * as ns from "pkg-b/sub"\n` +
        `export const load = () => import("pkg-c")\nexport * from "pkg-d"\nconsole.log(import.meta.url)\n`
    }))).toEqual(["side-effect", "pkg-a", "pkg-b", "pkg-c", "pkg-d"])
  })

  it("ignores an import shown in a comment or a string in JS", () => {
    expect(bareImports(write({
      "a.js": `/**\n * import { z } from "zod"\n */\n// import "left-pad"\n` +
        `export const shown = 'import "in-string"'\nconst t = \`from "tpl"\`\n`
    }))).toEqual([])
  })

  it("ignores an import shown in a declaration's TSDoc but reads a type re-export", () => {
    expect(bareImports(write({
      "index.d.ts": `/**\n * import { z } from "zod"\n * \`\`\`\n */\nexport type { A } from "types-only"\n`
    }))).toEqual(["types-only"])
  })

  it("reads a static import from a declaration and skips relative and node: specifiers", () => {
    expect(bareImports(write({
      "index.d.ts": `import type { R } from "./internal.js"\nimport { readFileSync } from "node:fs"\n` +
        `export declare const load: (p: string) => import("undici").Request\n`
    }))).toEqual(["undici"])
  })

  it("looks only at JavaScript and declaration files", () => {
    expect(bareImports(write({ "README.md": "import { x } from \"pkg-a\"\n", "map.js.map": "{\"x\":\"y\"}\n" })))
      .toEqual([])
  })
})

describe("stripSource", () => {
  it("drops the source condition and every entry left with no target", () => {
    expect(stripSource(good.exports)).toEqual(good.publishConfig.exports)
  })

  it("keeps string targets and nested conditions in order", () => {
    expect(
      stripSource({
        ".": { "@friday-friday/source": "./src/a.ts", types: "./a.d.ts", "react-server": "./a.js", default: "./b.js" },
        "./x": "./x.js"
      })
    ).toEqual({ ".": { types: "./a.d.ts", "react-server": "./a.js", default: "./b.js" }, "./x": "./x.js" })
  })
})

describe("checkPackage (packs the directory, checks the tarball)", { timeout: 60_000 }, () => {
  it("passes a package whose packed manifest is clean", () => {
    expect(checkPackage(fixture(good))).toEqual([])
  })

  it("fails when the packed manifest keeps the source condition", () => {
    const { publishConfig: _, ...leaky } = good
    const failures = checkPackage(fixture(leaky))
    expect(failures.join("\n")).toMatch(/@friday-friday\/source/)
  })

  it("fails without repository.directory (npm provenance, IDEA §8)", () => {
    const failures = checkPackage(fixture({ ...good, repository: { type: "git", url: good.repository.url } }))
    expect(failures.join("\n")).toMatch(/repository/)
  })

  it("fails when an export target is not in the tarball (publint --strict)", () => {
    const failures = checkPackage(fixture({
      ...good,
      publishConfig: { exports: { ".": { types: "./dist/index.d.ts", default: "./dist/missing.js" } } }
    }))
    expect(failures.join("\n")).toMatch(/publint[\s\S]*missing\.js/)
  })

  it("fails when an entry resolves under no ESM resolution (attw --profile esm-only)", () => {
    const failures = checkPackage(fixture({
      ...good,
      publishConfig: { exports: { ...good.publishConfig.exports, "./custom": { custom: "./dist/index.js" } } }
    }))
    expect(failures.join("\n")).toMatch(/attw[\s\S]*\/custom/)
  })

  it("fails when packed code imports a package it does not declare", () => {
    const failures = checkPackage(fixture(good, `import { x } from "undeclared-dep/sub"\nexport const a = x\n`))
    expect(failures.join("\n")).toMatch(/undeclared-dep/)
  })

  // The build keeps TSDoc in dist; an `@example` may import a devDependency. A comment is not code.
  it("passes when a doc comment in dist shows an import of an undeclared package", () => {
    const doc = "/**\n * @example\n * ```ts\n * import { object } from \"zod\"\n * ```\n */\n"
    expect(
      checkPackage(
        fixture(
          good,
          `${doc}import { x } from "peer-dep"\nexport const a = x\n`,
          `${doc}export declare const a: number\n`
        )
      )
    ).toEqual([])
  })

  it("passes when a string in dist merely mentions an import", () => {
    expect(
      checkPackage(
        fixture(good, `import { x } from "peer-dep"\nexport const shown = 'import "undeclared-dep"'\nexport { x }\n`)
      )
    ).toEqual([])
  })

  it("fails when the declarations re-export a type from an undeclared package", () => {
    const failures = checkPackage(fixture(good, undefined, "export type { A } from \"undeclared-dep\"\n"))
    expect(failures.join("\n")).toMatch(/undeclared-dep/)
  })

  // In the workspace pnpm rewrites `workspace:^` to a real range; one it cannot resolve must fail
  // the gate (pnpm refuses to pack it), never reach a tarball.
  it("fails when a dependency's workspace protocol cannot be rewritten", () => {
    const failures = checkPackage(fixture({ ...good, peerDependencies: { "peer-dep": "workspace:^" } }))
    expect(failures.join("\n")).toMatch(/workspace/)
  })
})
