/**
 * Saved page — the target of the profile action's post-save redirect (`/profile/saved?id=<id>`),
 * so a valid save lands on real content instead of Next's 404 (regression-gated by
 * test/redirect-targets.test.ts). Demonstrates the loader face a second time on plain Result
 * flow: `searchParams` is a Promise in Next 16 (awaited here — shape per the installed
 * next@16.4.6 typegen), and `getProfile` -> `orNotFound` turns a missing or foreign id into the
 * `notFound()` sentinel past any try/catch. A GET can arrive here directly, so the page guards
 * itself like the profile page and shows only the signed-in user's own profile.
 */
import { err, matchTag, NotFound } from "@friday-friday/core"
import { orNotFound } from "@friday-friday/next"
import type { ReactElement } from "react"
import { getProfile } from "../../../lib/profiles"
import { requireSession } from "../../../lib/session"

/** Search param values as Next delivers them (string for `?id=x`, Array<string> for repeats). */
type SearchParams = Record<string, string | Array<string> | undefined>

export default async function SavedPage(props: {
  readonly searchParams: Promise<SearchParams>
}): Promise<ReactElement> {
  const params = await props.searchParams
  const id = params["id"]
  // A missing or non-string id fails the load below; orNotFound raises notFound() for it,
  // so there is no separate hand-rolled branch for a bad query string.
  const requested = typeof id === "string" ? id : ""
  // Guard first, then load — plain Result flow, no throws in user code. A failed guard and a
  // foreign id are both reported as NotFound (the page does not reveal whether that profile
  // exists), so orNotFound handles both and `ok` is the only case left.
  const guard = requireSession("u_1", "savedPage")
  const own = guard.ok && guard.value.userId === requested
  const loaded = own ? await getProfile(requested) : err(NotFound({ resource: "profile", id: requested }))
  return matchTag(orNotFound(loaded), {
    ok: (profile) => (
      <main>
        <h1>Saved</h1>
        <p>
          Profile {profile.id} ({profile.displayName}) was saved.
        </p>
        <p>{profile.bio}</p>
      </main>
    )
  })
}
