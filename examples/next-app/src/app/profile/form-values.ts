/**
 * What the profile form's fields hold after a submit. Pure, so the feature test covers it without
 * rendering React.
 *
 * React resets a form's uncontrolled fields to their `defaultValue`s when an action returns
 * without throwing: "Returning a validation error instead of throwing also triggers this reset",
 * says its `<form>` reference. Until 2026-12-15 a rejected submit put "Ada Lovelace" back in the
 * display-name field. The remedy the reference names is what the form does now: keep what it
 * submitted, and hand those values back as the defaults.
 */
import type { ActionFn } from "@friday-friday/next"
import type { Profile, ProfileError } from "../../lib/profiles"
import type { Forbidden, ProfileInputValues } from "./action-contract"

/** The server action `actions.ts` exports, as `useActionState` drives it. */
export type ProfileAction = ActionFn<Profile, Forbidden | ProfileError>

/** The values the form sent, each field as `FormData.get` reads it; a missing field, or a file, is the empty string. */
export function submittedValuesOf(formData: FormData): ProfileInputValues {
  const read = (name: string): string => {
    const value = formData.get(name)
    return typeof value === "string" ? value : ""
  }
  return { displayName: read("displayName"), bio: read("bio") }
}

/**
 * The action the form hands to `useActionState`: `record` receives what was submitted, then the
 * server action runs unchanged and its state is returned as it is.
 */
export function remembering(record: (values: ProfileInputValues) => void, run: ProfileAction): ProfileAction {
  return async (previous, formData) => {
    record(submittedValuesOf(formData))
    return run(previous, formData)
  }
}
