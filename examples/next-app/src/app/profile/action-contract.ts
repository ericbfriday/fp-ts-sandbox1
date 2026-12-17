/**
 * What the profile action accepts, and how it refuses. Kept OUT of `actions.ts` on purpose: a
 * `"use server"` file may export async functions only. Next registers every export of such a
 * file as a server action, and its runtime check throws `A "use server" file can only export
 * async functions, found object` when the module first loads — which is when the browser
 * submits the form, so neither `next build` nor a test that calls the action in-process sees
 * it. (Until 2026-12-12 the schema and the `Forbidden` tag sat in `actions.ts`, and every
 * submit of this example answered 500.) `test/server-actions.test.ts` loads each `"use server"`
 * file the way that check does.
 */
import { type ErrorFactory, taggedError } from "@friday-friday/core"
import { z } from "zod"

/** Extension of core's `Forbidden` (ADR-0005): keeps core's `required?` and adds only an OPTIONAL
 * `action?`, so core's (or better-auth's) `Forbidden.is` still narrows it soundly. */
export const Forbidden: ErrorFactory<"Forbidden", { readonly required?: string; readonly action?: string }> =
  taggedError("Forbidden")<{ readonly required?: string; readonly action?: string }>()
export type Forbidden = ReturnType<typeof Forbidden>

export interface ProfileInputValues {
  readonly displayName: string
  readonly bio: string
}

export const ProfileInput: z.ZodObject<{
  displayName: z.ZodString
  bio: z.ZodString
}> = z.object({
  displayName: z.string().min(2, "Display name needs at least 2 characters"),
  bio: z.string().max(280, "Bio must be 280 characters or fewer")
})
