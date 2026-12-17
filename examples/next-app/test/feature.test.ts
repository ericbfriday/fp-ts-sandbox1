/**
 * Issue #9 exit criteria, proven on the wire:
 * - invalid FormData -> ValidationFailure FIELD errors as data (returned, not thrown)
 * - missing session -> Err in the action state (Forbidden)
 * - duplicate display name -> Err in the action state (Conflict{field: "displayName"})
 * - valid save -> `redirect()` sentinel THROWN out of action() (survives the try/catch)
 * - route handler -> 200 json on Ok, 404 problem+json on Err (toResponse)
 *
 * - form rendering -> field errors from schema's `toFieldErrors`, a human message otherwise
 *
 * No mock: `redirect()` is the REAL next/navigation sentinel, recognised by its `digest`.
 */
import {
  Conflict,
  err,
  Forbidden as CoreForbidden,
  NotFound,
  ok,
  Unauthenticated as CoreUnauthenticated
} from "@friday-friday/core"
import { toDefect } from "@friday-friday/core/wire"
import { toValidationFailure } from "@friday-friday/schema"
import { describe, expect, it } from "vitest"

/* oxlint-disable no-unsafe-type-assertion -- wire probes: Next error shapes are structurally accessed in tests */

import { GET } from "../src/app/api/profile/route"
import { Forbidden, type ProfileInputValues } from "../src/app/profile/action-contract"
import { updateProfile } from "../src/app/profile/actions"
import { formErrorsOf } from "../src/app/profile/form-errors"
import { remembering, submittedValuesOf } from "../src/app/profile/form-values"
import { getProfile, saveProfile } from "../src/lib/profiles"
import { signIn, signOut, Unauthenticated } from "../src/lib/session"

const formData = (overrides: Record<string, string> = {}): FormData => {
  const fd = new FormData()
  fd.set("displayName", overrides["displayName"] ?? "Grace Hopper")
  fd.set("bio", overrides["bio"] ?? "Compiler pioneer.")
  return fd
}

/** `redirect()`'s target, read from the REAL sentinel's digest (`NEXT_REDIRECT;<type>;<url>;<status>;`). */
const redirectOf = (e: unknown): string | null => {
  const d = typeof e === "object" && e !== null && "digest" in e ? e.digest : undefined
  return typeof d === "string" && d.startsWith("NEXT_REDIRECT;") ? d.split(";").slice(2, -2).join(";") : null
}

describe("action: ValidationFailure field errors as data", () => {
  it("too-short displayName -> ok:false with issues (state survives)", async () => {
    const state = await updateProfile({ ok: null }, formData({ displayName: "G" }))
    expect(state.ok).toBe(false) // never vacuous: the assertions below only run on an Err
    if (state.ok === false) {
      const issues = (state.error as { issues?: ReadonlyArray<{ message?: string; path?: ReadonlyArray<unknown> }> })
        .issues
      expect(Array.isArray(issues)).toBe(true)
      expect(String(issues?.[0]?.message)).toContain("at least 2")
    }
  })

  it("too-long bio -> field error on bio", async () => {
    const state = await updateProfile({ ok: null }, formData({ bio: "x".repeat(281) }))
    expect(state.ok).toBe(false) // never vacuous: the assertions below only run on an Err
    if (state.ok === false) {
      const issues = (state.error as { issues?: ReadonlyArray<{ path?: ReadonlyArray<unknown> }> }).issues
      expect(issues?.[0]?.path?.[0]).toBe("bio")
    }
  })
})

describe("action: session guard (exit criterion)", () => {
  it("missing session -> Err(Forbidden) in the action state, never a throw", async () => {
    signOut("u_1")
    try {
      const state = await updateProfile({ ok: null }, formData())
      expect(state.ok).toBe(false)
      if (state.ok === false) expect(Forbidden.is(state.error)).toBe(true)
    } finally {
      // Later tests (the redirect proof, the route handler) need the one live session back.
      signIn("u_1")
    }
  })
})

describe("action: store Conflict (exit criterion)", () => {
  it("duplicate display name -> Err(Conflict{field}) in the state, never a throw", async () => {
    // u_2's display name, upper-cased: saveProfile compares lower-cased names of OTHER profiles,
    // so this is the failing call, not the handling of a hand-built Conflict.
    const state = await updateProfile({ ok: null }, formData({ displayName: "CHARLES BABBAGE" }))
    expect(state.ok).toBe(false) // never vacuous: the assertions below only run on an Err
    if (state.ok === false) {
      expect(Conflict.is(state.error)).toBe(true) // structural guard, never instanceof
      if (Conflict.is(state.error)) expect(state.error.field).toBe("displayName")
      // The state the UI reads: form-errors.ts's form-level sentence for Conflict.
      expect(formErrorsOf(state).form).toBe("That display name is already taken.")
    }
  })
})

describe("action: redirect after save (exit criterion)", () => {
  it("valid save -> redirect sentinel THROWN (survives mapAsync's Panic wrap and the triage)", async () => {
    await expect(updateProfile({ ok: null }, formData())).rejects.toSatisfy((e) =>
      redirectOf(e) === "/profile/saved?id=u_1"
    )
  })

  it("redirect target is the saved profile url", async () => {
    let caught: unknown
    try {
      await updateProfile({ ok: null }, formData({ displayName: "Grace Hopper 2" }))
    } catch (e) {
      caught = e
    }
    expect(redirectOf(caught)).toBe("/profile/saved?id=u_1")
  })
})

describe("action: a profile may keep its own name", () => {
  it("saving your own current display name is a save, not a Conflict", async () => {
    // The store's rule skips the profile being saved (`p.id !== id`), so a name is compared with
    // the OTHER profiles only. Without that clause a save that changes nothing would be a
    // Conflict: the name matches the profile's own, verbatim or in another letter case.
    const current = await getProfile("u_1")
    expect(current.ok).toBe(true)
    if (!current.ok) return
    const name = current.value.displayName
    // Another spelling of it, whichever way the stored one is written.
    const recased = name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase()
    for (const displayName of [name, recased]) {
      await expect(updateProfile({ ok: null }, formData({ displayName }))).rejects.toSatisfy((e) =>
        redirectOf(e) === "/profile/saved?id=u_1"
      )
    }
    expect(await getProfile("u_1")).toEqual(ok({ ...current.value, displayName: recased, bio: "Compiler pioneer." }))
    // Later tests read u_1: put its name back.
    expect((await saveProfile("u_1", current.value)).ok).toBe(true)
  })
})

describe("route handler: toResponse problem+json", () => {
  it("existing profile -> 200 json", async () => {
    const req = new Request("http://localhost/api/profile?id=u_1")
    const res = await GET(req as never)
    expect(res.status).toBe(200)
    // The redirect tests earlier in this file mutate the fixture store; id is the stable key.
    expect(await res.json()).toMatchObject({ id: "u_1" })
  })

  it("missing profile -> 404 problem+json with the tagged error", async () => {
    const req = new Request("http://localhost/api/profile?id=ghost")
    const res = await GET(req as never)
    expect(res.status).toBe(404)
    expect(res.headers.get("content-type")).toContain("application/problem+json")
    const body = (await res.json()) as Record<string, unknown>
    expect(body["tag"]).toBe("NotFound")
    expect(body["id"]).toBe("ghost")
  })

  it("the problem body is reconstructible (plain data)", async () => {
    const req = new Request("http://localhost/api/profile?id=ghost")
    const res = await GET(req as never)
    const body = (await res.json()) as Record<string, unknown>
    // body minus problem metadata == the server's tagged error (lossless round-trip)
    const { type, title, status, detail, tag, ...safeProps } = body
    void type
    void title
    void status
    void detail
    expect({ _tag: tag, ...safeProps }).toEqual(NotFound({ resource: "profile", id: "ghost" }))
  })

  it("getProfile itself is plain-data Result (JSON round-trip wire contract)", async () => {
    const r = await getProfile("u_1")
    // The store may have been mutated by earlier action tests; the CONTRACT is that the
    // Result survives JSON.stringify/parse unchanged, whatever the values are.
    expect(JSON.parse(JSON.stringify(r))).toEqual(r)
  })
})

describe("form errors (what profile-form renders)", () => {
  it("idle and Ok states render nothing", () => {
    expect(formErrorsOf({ ok: null })).toEqual({ fields: {} })
    expect(formErrorsOf(ok({ id: "u_1", displayName: "Ada", bio: "" }))).toEqual({ fields: {} })
  })

  it("ValidationFailure -> schema's toFieldErrors buckets per field; root issues are form-level", () => {
    const failure = toValidationFailure([
      { message: "Display name needs at least 2 characters", path: ["displayName"] },
      { message: "Bio must be 280 characters or fewer", path: ["bio"] },
      { message: "Something about the whole form", path: [] }
    ])
    expect(formErrorsOf(err(failure))).toEqual({
      form: "Something about the whole form",
      fields: {
        displayName: ["Display name needs at least 2 characters"],
        bio: ["Bio must be 280 characters or fewer"]
      }
    })
  })

  it("every non-validation error renders a human sentence, never [object Object]", () => {
    const states = [
      err(Forbidden({ action: "updateProfile" })),
      err(NotFound({ resource: "profile", id: "u_1" })),
      err(Conflict({ field: "displayName" })),
      err(toDefect(new Error("db down")))
    ]
    for (const state of states) {
      const { form, fields } = formErrorsOf(state)
      expect(fields).toEqual({})
      expect(form).toMatch(/^[A-Z][^{}]+\.$/)
      expect(form).not.toContain("[object")
    }
  })
})

describe("form values (what the form hands back after a submit)", () => {
  it("reads the two fields the form sends", () => {
    expect(submittedValuesOf(formData({ displayName: "G", bio: "Pioneer." }))).toEqual({
      displayName: "G",
      bio: "Pioneer."
    })
  })

  it("a missing field, or a file, reads as empty", () => {
    const missing = new FormData()
    expect(submittedValuesOf(missing)).toEqual({ displayName: "", bio: "" })
    const file = formData()
    file.set("bio", new File(["x"], "notes.txt", { type: "text/plain" }))
    expect(submittedValuesOf(file).bio).toBe("")
  })

  it("the form's action records what was submitted and returns the server action's state unchanged", async () => {
    const recorded: Array<ProfileInputValues> = []
    const state = await remembering((values) => recorded.push(values), updateProfile)(
      { ok: null },
      formData({ displayName: "G" })
    )
    expect(recorded).toEqual([{ displayName: "G", bio: "Compiler pioneer." }])
    // The real action's answer to the same submit: a returned ValidationFailure, not a throw.
    expect(state).toEqual(await updateProfile({ ok: null }, formData({ displayName: "G" })))
    expect(state.ok).toBe(false)
  })

  it("a valid submit is thrown out of the wrapper as the redirect sentinel, recorded first", async () => {
    const recorded: Array<ProfileInputValues> = []
    await expect(
      remembering((values) => recorded.push(values), updateProfile)({ ok: null }, formData())
    ).rejects.toSatisfy((e) => redirectOf(e) === "/profile/saved?id=u_1")
    expect(recorded).toEqual([{ displayName: "Grace Hopper", bio: "Compiler pioneer." }])
  })
})

describe("fixed vocabulary (ADR-0005, #91)", () => {
  it("the store fails with core's NotFound, naming the resource", async () => {
    const r = await getProfile("ghost")
    expect(r).toEqual(err(NotFound({ resource: "profile", id: "ghost" })))
  })

  it("extensions of fixed tags add only optional props, so core's guards narrow them soundly", () => {
    // Compiles only while every prop is optional (pnpm run check typechecks this file).
    const forbidden: CoreForbidden = Forbidden({})
    const unauthenticated: CoreUnauthenticated = Unauthenticated({})
    expect(Forbidden.tag).toBe(CoreForbidden.tag)
    expect(Unauthenticated.tag).toBe(CoreUnauthenticated.tag)
    expect(CoreForbidden.is(Forbidden({ action: "updateProfile" }))).toBe(true)
    expect(CoreUnauthenticated.is(Unauthenticated({ where: "updateProfile" }))).toBe(true)
    expect([forbidden, unauthenticated].map((e) => e._tag)).toEqual(["Forbidden", "Unauthenticated"])
  })
})
