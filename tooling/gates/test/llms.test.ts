/**
 * The llms.txt generation (docs/documentation-guidelines.md §4, §10): the entry-line reader, the
 * package-map order, `render`'s section replacement on fixtures, and — the gate — that the
 * committed llms.txt is exactly what the READMEs generate, so a hand-edited entry or a README
 * whose entry line drifts fails `pnpm test`.
 */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { generate, mapOrder, readmeEntry, readSources, render, type Source } from "../src/llms.ts"

const root = join(import.meta.dirname, "..", "..", "..")

/** A README fixture: H1, pitch paragraph, the entry comment, the first section heading. */
const readme = (entry: string): string =>
  "# @friday-friday/pkg\n\nThe pitch.\n\n<!-- llms " + entry + " -->\n\n## Try it\n"

const source = (dir: string, name: string, readmeText: string | undefined): Source => ({
  dir,
  name,
  readme: readmeText
})

describe("readmeEntry (the entry line a README carries)", () => {
  const dir = "packages/pkg"
  const name = "@friday-friday/pkg"

  it("reads the line between `<!-- llms ` and ` -->` verbatim", () => {
    const line = "- `@friday-friday/pkg` — the package's line, verbatim -> arrows, `code`, em-dash — kept"
    expect(readmeEntry(readme(line), `${dir}/README.md`, name, dir)).toEqual({ line, problems: [] })
  })

  it("accepts the directory form (examples use their directory)", () => {
    const line = "- `packages/pkg` — the directory form"
    expect(readmeEntry(readme(line), `${dir}/README.md`, name, dir)).toEqual({ line, problems: [] })
  })

  it("reports a missing line, naming the README", () => {
    const problems = readmeEntry("# T\n\nPitch.\n\n## Try it\n", `${dir}/README.md`, name, dir).problems
    expect(problems.length).toBe(1)
    expect(problems[0]).toContain("packages/pkg/README.md")
    expect(problems[0]).toContain("no `<!-- llms … -->` entry line")
  })

  it("reports two lines", () => {
    const problems = readmeEntry(
      readme("- `@friday-friday/pkg` — a") + readme("- `@friday-friday/pkg` — b"),
      `${dir}/README.md`,
      name,
      dir
    ).problems
    expect(problems[0]).toContain("2 `<!-- llms … -->` lines, expected exactly one")
  })

  it("reports a line that starts with neither the package name nor the directory", () => {
    const problems =
      readmeEntry(readme("- `@friday-friday/other` — someone else's line"), `${dir}/README.md`, name, dir).problems
    expect(problems[0]).toContain("must start with \"- `@friday-friday/pkg` — \" or \"- `packages/pkg` — \"")
  })

  it("reports `-->` inside the line, which would close the comment early", () => {
    const problems = readmeEntry(readme("- `@friday-friday/pkg` — a --> b -->"), `${dir}/README.md`, name, dir).problems
    expect(problems[0]).toContain("holds `-->`")
  })

  it("does not read the line from inside a fenced code block", () => {
    const shown =
      "# T\n\nPitch.\n\n```md\n<!-- llms - `@friday-friday/pkg` — an example of the line -->\n```\n\n## Try it\n"
    expect(readmeEntry(shown, `${dir}/README.md`, name, dir).problems[0]).toContain("no `<!-- llms … -->` entry line")
    const both = readme("- `@friday-friday/pkg` — the real one") +
      "\n~~~md\n<!-- llms - `@friday-friday/pkg` — an example -->\n~~~\n"
    expect(readmeEntry(both, `${dir}/README.md`, name, dir)).toEqual({
      line: "- `@friday-friday/pkg` — the real one",
      problems: []
    })
  })

  it("reports a comment that is not one physical line", () => {
    const problems = readmeEntry(
      "# T\n\nPitch.\n\n<!-- llms - `@friday-friday/pkg` —\nwrapped -->\n\n## Try it\n",
      `${dir}/README.md`,
      name,
      dir
    ).problems
    expect(problems[0]).toContain("not one physical `<!-- llms … -->` line")
  })
})

describe("mapOrder (the AGENTS.md package map's order)", () => {
  // The map's order is the generated list's order, not the disk's: `packages/b` comes first here
  // while `packages/a` sorts first on disk. A map line that is not one of the given workspace
  // directories (`tooling/plain`) is left out; a workspace the map omits is a problem. Only a
  // heading opens the section: the prose line above it mentions the heading's text.
  const agents = [
    "# Guide",
    "",
    "Read the `## Package map` below first.",
    "",
    "## Package map (implemented)",
    "",
    "Intro prose mentioning `packages/z` mid-sentence — not a map line.",
    "",
    "- `packages/b` — `b-pkg`: b",
    "- `tooling/plain` — a plain dir, not a workspace here",
    "- `packages/a` — `a-pkg`: a",
    "",
    "## Agent skills",
    "",
    "- `packages/late` — in a later section, not the map"
  ].join("\n")

  it("orders the workspaces by the map, not the disk, and drops map lines that are not workspaces", () => {
    expect(mapOrder(agents, ["packages/a", "packages/b", "packages/late"])).toEqual({
      order: ["packages/b", "packages/a"],
      problems: ["packages/late: not in the AGENTS.md package map, so it has no place in the generated list"]
    })
  })

  it("reads to the end of the file when the map is the last section", () => {
    expect(mapOrder("# Guide\n\n## Package map\n\n- `packages/b` — `b-pkg`: b\n", ["packages/b"])).toEqual({
      order: ["packages/b"],
      problems: []
    })
  })

  it("reports a workspace listed twice", () => {
    const twice = "## Package map\n\n- `packages/a` — `a-pkg`\n- `packages/a` — once more\n"
    const { order, problems } = mapOrder(twice, ["packages/a"])
    expect(order).toEqual(["packages/a", "packages/a"])
    expect(problems).toEqual(["packages/a: listed more than once in the AGENTS.md package map"])
  })

  it("reports a missing `## Package map` section", () => {
    expect(mapOrder("# Guide\n\ntext\n", ["packages/a"])).toEqual({
      order: [],
      problems: ["AGENTS.md: no `## Package map` section"]
    })
  })
})

describe("render (the ## Packages section)", () => {
  const llms = "# Suite\n\n## Packages\n\n- `old1`\n- `old2`\n\n## Core conventions\n\n- rule\n"
  const lines = ["- `new1`", "- `new2`"]

  it("replaces the section body with one blank line, the lines, one blank line", () => {
    expect(render(llms, lines).text).toBe(
      "# Suite\n\n## Packages\n\n- `new1`\n- `new2`\n\n## Core conventions\n\n- rule\n"
    )
  })

  it("keeps everything outside the section byte for byte", () => {
    const rendered = render(llms, lines).text ?? ""
    expect(rendered.startsWith("# Suite\n\n## Packages\n")).toBe(true)
    expect(rendered.endsWith("\n\n## Core conventions\n\n- rule\n")).toBe(true)
  })

  it("runs to the end of the file when no `## ` heading follows the section", () => {
    const atEnd = "# Suite\n\n## Packages\n\n- `old`\n"
    expect(render(atEnd, ["- `new`"]).text).toBe("# Suite\n\n## Packages\n\n- `new`\n")
  })

  it("is idempotent", () => {
    const once = render(llms, lines).text ?? ""
    expect(render(once, lines).text).toBe(once)
  })

  it("takes the heading exactly: a section whose title starts with the word is another one", () => {
    expect(render("# Suite\n\n## Packages extra\n\n- x\n", lines)).toEqual({
      text: undefined,
      problems: ["llms.txt: no `## Packages` heading"]
    })
  })

  it("reports a second heading, which it would otherwise leave stale", () => {
    const twice = "# Suite\n\n## Packages\n\n- `a`\n\n## Status\n\n## Packages\n\n- `b`\n"
    expect(render(twice, lines)).toEqual({
      text: undefined,
      problems: [
        "llms.txt: 2 `## Packages` headings, at lines 3, 9; the section is generated, so there can be one"
      ]
    })
  })

  it("names a line in the section that is not an entry instead of dropping it", () => {
    const noted = "# Suite\n\n## Packages\n\n- `old1`\n\nA hand-written note.\n\n## Status\n\nx\n"
    expect(render(noted, lines)).toEqual({
      text: undefined,
      problems: [
        "llms.txt:7: the `## Packages` section is generated and holds a line that is not an entry; move it to another section: A hand-written note."
      ]
    })
    // A list item that is not an entry (an entry starts with a backticked name) is hand-written too.
    const item = "# Suite\n\n## Packages\n\n- `old` — a stale entry, replaced\n- A hand-written note.\n"
    expect(render(item, lines)).toEqual({
      text: undefined,
      problems: [
        "llms.txt:6: the `## Packages` section is generated and holds a line that is not an entry; move it to another section: - A hand-written note."
      ]
    })
  })

  it("reports a file without the heading", () => {
    expect(render("# Suite\n\n## Packagesque\n\ntext\n", lines)).toEqual({
      text: undefined,
      problems: ["llms.txt: no `## Packages` heading"]
    })
  })
})

describe("generate (the whole generation, as a function of what it reads)", () => {
  const agents = "## Package map\n\n- `packages/b` — `b-pkg`: b\n- `packages/a` — `a-pkg`: a\n\n## Next\n"
  const llms = "# Suite\n\n## Packages\n\n- `stale`\n\n## Status\n\nhand-written\n"
  const sources: ReadonlyArray<Source> = [
    source("packages/b", "b-pkg", readme("- `b-pkg` — b's entry")),
    source("packages/a", "a-pkg", readme("- `a-pkg` — a's entry"))
  ]

  it("renders the entry lines in the map's order into the section", () => {
    expect(generate(agents, llms, sources)).toEqual({
      ok: true,
      text: "# Suite\n\n## Packages\n\n- `b-pkg` — b's entry\n- `a-pkg` — a's entry\n\n## Status\n\nhand-written\n",
      lines: ["- `b-pkg` — b's entry", "- `a-pkg` — a's entry"]
    })
  })

  it("fails with one problem per miss, each naming its file", () => {
    const broken: ReadonlyArray<Source> = [
      source("packages/b", "b-pkg", "# b\n\nPitch without the comment.\n"),
      source("packages/a", "a-pkg", undefined),
      source("packages/c", "c-pkg", readme("- `c-pkg` — c's entry"))
    ]
    const problems = generate(agents, llms, broken)
    expect(problems.ok).toBe(false)
    if (problems.ok) return
    expect(problems.problems).toEqual([
      "packages/c: not in the AGENTS.md package map, so it has no place in the generated list",
      "packages/b/README.md: no `<!-- llms … -->` entry line under the pitch paragraph (docs/documentation-guidelines.md §4)",
      "packages/a/README.md: missing — every workspace carries its llms.txt entry line (docs/documentation-guidelines.md §3, §4)"
    ])
  })
})

describe("llms.txt (the gate over the real tree)", () => {
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8")
  const llms = readFileSync(join(root, "llms.txt"), "utf8")
  const sources = readSources()

  /** First differing line of the two texts, as the CLI reports it: number, expected, found, and the fix. */
  const firstDiff = (expected: string, found: string): string => {
    const want = expected.split("\n")
    const have = found.split("\n")
    let at = have.findIndex((line, i) => line !== want[i])
    if (at === -1) at = Math.min(have.length, want.length)
    return `llms.txt:${at + 1} expected: ${want[at] ?? ""}\nllms.txt:${at + 1} found: ${
      have[at] ?? ""
    }\nrun: pnpm run docs:llms`
  }

  it("the committed llms.txt is exactly what the READMEs generate", () => {
    const generated = generate(agents, llms, sources)
    const message = generated.ok ? firstDiff(generated.text, llms) : generated.problems.join("\n")
    expect(generated.ok && generated.text === llms, message).toBe(true)
  })

  it("each README's entry comment sits between two blank lines, before its first `## ` heading", () => {
    for (const s of sources) {
      const lines = (s.readme ?? "").split("\n")
      const comment = lines.findIndex((line) => line.startsWith("<!-- llms "))
      const heading = lines.findIndex((line) => line.startsWith("## "))
      expect(comment, `${s.dir}: comment position`).toBeGreaterThan(0)
      expect(comment, `${s.dir}: the comment must sit before the first section heading`).toBeLessThan(heading)
      expect(lines[comment - 1] ?? "", s.dir).toBe("")
      expect(lines[comment + 1] ?? "", s.dir).toBe("")
    }
  })

  it("the generated order is the package map's order", () => {
    const generated = generate(agents, llms, sources)
    if (!generated.ok) throw new Error(generated.problems.join("\n"))
    const map = mapOrder(agents, sources.map((s) => s.dir)).order
    expect(map.length).toBe(generated.lines.length)
    for (const [i, dir] of map.entries()) {
      const name = sources.find((s) => s.dir === dir)?.name ?? ""
      expect(
        generated.lines[i]?.startsWith(`- \`${name}\` — `) || generated.lines[i]?.startsWith(`- \`${dir}\` — `),
        `line ${i + 1} of the generated list must be ${dir}'s entry`
      ).toBe(true)
    }
  })

  it("the CLI checks without writing, and refuses an argument it does not take", () => {
    const cli = (...args: ReadonlyArray<string>) =>
      spawnSync(process.execPath, [join(root, "tooling/gates/src/llms.ts"), ...args], { encoding: "utf8" })
    const check = cli("--check")
    expect([check.status, check.stdout.trim()]).toEqual([0, "llms.txt: in sync"])
    // A mistyped flag must not fall through to the write.
    const typo = cli("--chek")
    expect(typo.status).toBe(2)
    expect(typo.stderr).toContain("usage: node tooling/gates/src/llms.ts [--check]")
  })
})
