# @friday-friday/query

TanStack Query's `queryFn` contract is throw-or-reject: this adapter turns an AsyncResult
fetcher into query options where `Err` throws the plain tagged error — so `query.error` is
exactly `E`, and `retry` predicates and `throwOnError` work on tags — and tags the query key
so the client infers the error too.

<!-- llms - `@friday-friday/query` — TanStack Query: `toQueryFn` (Err throws the tagged error so `query.error === E`; Ok(undefined) -> null; signal forwarded), `retryUnless`, `resultQueryOptions` (every `QueryObserverOptions` field passes through untouched; returns a `DataTag`-ged `queryKey` so `getQueryData`/`getQueryState(...).error` infer T and E; `queryFn: skipToken` passes through for conditional queries). -->

## Try it

```ts
import { err, NotFound, ok, type Result } from "@friday-friday/core"
import { resultQueryOptions, retryUnless } from "@friday-friday/query"
import { QueryClient } from "@tanstack/query-core"

const users: Record<string, { id: string }> = { u1: { id: "u1" } }
const fetchUser = (id: string, signal: AbortSignal): Promise<Result<{ id: string }, NotFound>> =>
  Promise.resolve(users[id] === undefined ? err(NotFound({ id })) : ok(users[id]))

const userOptions = (id: string) =>
  // T and E nameable up front when you want them explicit; they infer from the fetcher too
  resultQueryOptions<{ id: string }, NotFound>({
    queryKey: ["user", id] as const,
    queryFn: (signal) => fetchUser(id, signal), // the context signal is forwarded into the fetcher
    retry: retryUnless<NotFound>((e) => NotFound.is(e)) // stop retrying what cannot recover
  })

const client = new QueryClient()
await client.fetchQuery(userOptions("u1")) // Ok -> resolves { id: "u1" }
const failure: unknown = await client.fetchQuery(userOptions("u2")).catch((e: unknown) => e)
// Err -> the queryFn THREW the tagged error itself: failure is { _tag: "NotFound", id: "u2" };
// TanStack surfaces it as query.error, so retry / throwOnError / boundaries work on tags.
// Types: useQuery(userOptions(id)).error is NotFound | null, and the DataTag on the key makes
// client.getQueryState(userOptions("u2").queryKey)?.error a NotFound | null | undefined.
```

## Install

```sh
pnpm add @friday-friday/query @tanstack/query-core @friday-friday/core
```

_Not on npm yet — 0.x, unpublished; see the repository README for status._

Using the hooks? Add `@tanstack/react-query` as well: it depends on `query-core` (verified for
5.107.1, whose one runtime dependency it is; the other framework packages follow the same layout,
U) and brings it. The peer here is `query-core` itself, and `@friday-friday/core` rides along with
every adapter (ADR-0006).

## Compatibility

| peer                   | range         | floor tested by CI                                                                                                                                                                  |
| ---------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tanstack/query-core` | `^5.62`       | 5.62.0 (`@tanstack/query-core@5.62.0 @tanstack/react-query@5.62.0` in the peer-floor matrix; devDep `^5.107.1` — 5.0.0 lacks `SkipToken` and the two-arg `DataTag`, bisected, #109) |
| `@friday-friday/core`  | `workspace:^` | workspace                                                                                                                                                                           |

## Errors

Nothing here produces a tag of its own: the union is whatever your fetcher's `E` is, thrown as
plain data into TanStack's error slot.

| tag                              | props           | `/wire` status                                                                                                                            | owner           |
| -------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| (your fetcher's `E`)             | per RFC-0001 §2 | thrown from `queryFn`, becomes `query.error`; the RFC-0001 §6 statuses are server-side and do not apply here                              | your app / core |
| `Panic` (a defect, never in `E`) | `cause`         | a rejected fetcher propagates thrown through `queryFn` (RFC-0001 §3); TanStack retries it like any throw unless `retryUnless` stops on it | core            |

## API

- `toQueryFn(fn)` — a `(signal) => Promise<Result<T, E>>` fetcher becomes a `queryFn`: throws
  the plain tagged error on `Err` (so `query.error` is exactly `E`), resolves `null` on
  `Ok(undefined)` (a query resolving to `undefined` counts as failed), forwards `ctx.signal`.
- `retryUnless(stop, max = 3)` — a TanStack `retry` predicate: keep retrying while `stop(e)` is
  false and the budget holds. Defect-shaped errors (no `_tag`) are retryable by default — you
  decide in `stop`.
- `resultQueryOptions(o)` — swaps your fetcher in as `queryFn` and passes every other
  `QueryObserverOptions` field through untouched (`staleTime`, `enabled`, `select`, `meta`,
  `retry`, `throwOnError`, `as const` keys), typed against `E` (`NoInfer`: a mistyped `retry`
  is reported where it is written). The returned key carries TanStack's `DataTag`, so
  `getQueryData` / `getQueryState(...).error` infer `T` and `E`. `queryFn: skipToken` passes
  through as-is: conditional queries stay disabled exactly as with TanStack's own
  `queryOptions`, and Suspense hooks still reject it.

## When not to use this

- Mutations: there is deliberately no `toMutationFn` — a `mutationFn` may return the Result as
  data and the caller branches on `r.ok` (deferred register, #125). Revisit only if you need
  `mutation.error === E`.
- The hooks stay TanStack's (`useQuery`, `useSuspenseQuery`): this package builds options, it
  does not wrap components or a provider.
- Global error typing: TanStack's own `Register { defaultError: AppError }` augmentation
  (`AppError` is your app's error type;
  [Registering a global Error](https://tanstack.com/query/latest/docs/framework/react/typescript#registering-a-global-error))
  types `error` where no error type is given — a hand-written `useQuery` or `useMutation` then
  reads the registered type. Checked against that guide and against the types at 5.62.0, the
  peer floor, and at 5.107.1. It changes nothing here: `resultQueryOptions` types `E`
  explicitly, so a registration is never consulted and `error` stays the fetcher's `E` (tested
  with one registered type). The supported path is still the per-query `DataTag` key.
- The fetch itself: `@friday-friday/http`'s `fetchResult` is the AsyncResult your `queryFn`
  wraps; `@friday-friday/db` maps driver failures into the tags your `E` can name.

## Traps absorbed

- TanStack's contract: a query function must throw or return a rejected Promise — an `Err`
  returned inside `data` would never trigger retry or boundaries (Design Report §5.4;
  RFC-0001 §5 boundary table: "thrown plain `E`").
- A query that resolves to `undefined` is treated as failed, so `Ok(undefined)` normalizes to
  `null` (Design Report §5.4).
- `resultQueryOptions` is generic over TanStack's own `QueryObserverOptions`, so options pass
  through unchanged and the returned key is `DataTag`-ged like `queryOptions` does it (#36,
  PR #46).
- `queryFn: skipToken` keeps conditional queries working while `useSuspenseQuery` keeps
  rejecting it (#58).
- The peer floor is load-bearing, not cosmetic: 5.0.0 lacks `SkipToken` and the two-arg
  `DataTag` the types rely on (bisected floor 5.62.0, #109).

## Further

GLOSSARY.md · docs/spec/rfc-0001-core.md §5 (the boundary table) ·
docs/decisions/2026-11-19-peer-floors.md · docs/plan/IMPLEMENTATION_PLAN.md (Phase 2) ·
siblings: `packages/http` (the fetcher), `packages/db` (driver tags), `packages/tanstack-start`
(loaders that feed `ensureQueryData`)
