"use client"

/**
 * The form face of the feature: useActionState drives the server action; ValidationFailure
 * field errors arrive as DATA (form state survives — report §5.1 trap 3). What to show for each
 * state lives in `form-errors.ts` (schema's `toFieldErrors` + a human message per error tag).
 *
 * What was typed survives a rejected submit. React resets a form's uncontrolled fields to their
 * `defaultValue`s when an action returns without throwing ("Returning a validation error instead
 * of throwing also triggers this reset", says its `<form>` reference), so the form keeps what it
 * submitted and hands those values back as the defaults: the reference's own remedy. The part of
 * that which is pure lives in `form-values.ts`, and the feature test covers it.
 */
import { type ReactElement, useActionState, useState } from "react"
import { updateProfile } from "../../app/profile/actions"
import type { ProfileInputValues } from "./action-contract"
import { formErrorsOf } from "./form-errors"
import { remembering } from "./form-values"

export function ProfileForm(props: {
  readonly initialDisplayName: string
  readonly initialBio: string
}): ReactElement {
  // What was last submitted, once anything was. The server action itself is unchanged.
  const [submitted, setSubmitted] = useState<ProfileInputValues | null>(null)
  const [state, formAction, pending] = useActionState(remembering(setSubmitted, updateProfile), { ok: null })
  const { form, fields } = formErrorsOf(state)
  const displayName = fields["displayName"]
  const bio = fields["bio"]
  const values: ProfileInputValues = submitted ?? {
    displayName: props.initialDisplayName,
    bio: props.initialBio
  }

  return (
    <form action={formAction}>
      {form !== undefined && <p role="alert">{form}</p>}
      <label>
        Display name
        <input name="displayName" defaultValue={values.displayName} />
      </label>
      {displayName !== undefined && <p role="alert">{displayName.join(", ")}</p>}
      <label>
        Bio
        <textarea name="bio" defaultValue={values.bio} />
      </label>
      {bio !== undefined && <p role="alert">{bio.join(", ")}</p>}
      <button type="submit" disabled={pending}>
        Save
      </button>
    </form>
  )
}
