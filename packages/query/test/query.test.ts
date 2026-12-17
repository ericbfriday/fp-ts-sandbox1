/**
 * `@friday-friday/query` runtime tests, including a REAL query run through query-core's
 * QueryClient (proving `query.error` becomes exactly the tagged error and retry works).
 */
import { err, NotFound, ok, type Result } from "@friday-friday/core"
import { resultQueryOptions, retryUnless, toQueryFn } from "@friday-friday/query"
import { QueryClient, type QueryKey, QueryObserver, skipToken } from "@tanstack/query-core"
import { describe, expect, it } from "vitest"

type NotFoundT = ReturnType<typeof NotFound>

describe("toQueryFn", () => {
  const signal = new AbortController().signal

  it("returns the value on Ok", async () => {
    const qf = toQueryFn<number, NotFoundT>(() => Promise.resolve(ok(42)))
    await expect(qf({ signal })).resolves.toBe(42)
  })

  it("throws the plain tagged error on Err (query.error === E)", async () => {
    const qf = toQueryFn<number, NotFoundT>(() => Promise.resolve(err(NotFound({ id: "1" }))))
    let caught: unknown
    try {
      await qf({ signal })
    } catch (e) {
      caught = e
    }
    expect(caught).toEqual(NotFound({ id: "1" }))
    expect(NotFound.is(caught)).toBe(true)
  })

  it("normalizes Ok(undefined) to null", async () => {
    const qf = toQueryFn<string | undefined, NotFoundT>(() => Promise.resolve(ok(undefined)))
    await expect(qf({ signal })).resolves.toBeNull()
  })

  it("forwards the context signal to the fetcher", async () => {
    const controller = new AbortController()
    let seen: AbortSignal | undefined
    const qf = toQueryFn<number, never>((sig) => {
      seen = sig
      return Promise.resolve(ok(1))
    })
    await qf({ signal: controller.signal })
    expect(seen).toBe(controller.signal)
  })
})

describe("retryUnless", () => {
  const isNotFound = (e: string): boolean => e === "not-found"

  it("retries while the error is not excluded and budget remains", () => {
    const retry = retryUnless<string>(isNotFound, 3)
    expect(retry(0, "not-found")).toBe(false) // excluded -> stop
    expect(retry(0, "boom")).toBe(true)
    expect(retry(2, "boom")).toBe(true)
    expect(retry(3, "boom")).toBe(false) // budget exhausted
  })

  it("default max is 3", () => {
    const retry = retryUnless<string>(() => false)
    expect(retry(2, "e")).toBe(true)
    expect(retry(3, "e")).toBe(false)
  })
})

describe("resultQueryOptions + real query-core run", () => {
  it("fetchQuery resolves the value on Ok", async () => {
    const client = new QueryClient()
    const opts = resultQueryOptions<number, NotFoundT>({
      queryKey: ["user", "1"],
      queryFn: () => Promise.resolve(ok(7))
    })
    await expect(client.fetchQuery({ ...opts, queryKey: opts.queryKey })).resolves.toBe(7)
  })

  it("surfaces the tagged error as query.error on Err", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const opts = resultQueryOptions<number, NotFoundT>({
      queryKey: ["user", "missing"],
      queryFn: () => Promise.resolve(err(NotFound({ id: "404" })))
    })
    await expect(
      client.fetchQuery({ ...opts, queryKey: opts.queryKey, retry: false })
    ).rejects.toEqual(NotFound({ id: "404" }))
  })

  it("accepts an `as const` key and caches under it (getQueryData reads it back)", async () => {
    const client = new QueryClient()
    const opts = resultQueryOptions({
      queryKey: ["user", 1] as const,
      queryFn: (): Promise<Result<{ id: string }, NotFoundT>> => Promise.resolve(ok({ id: "1" }))
    })
    await client.fetchQuery(opts)
    expect(client.getQueryData(opts.queryKey)).toEqual({ id: "1" })
  })

  it("passes TanStack's other options through (staleTime keeps the cache fresh)", async () => {
    let calls = 0
    const client = new QueryClient()
    const opts = resultQueryOptions({
      queryKey: ["fresh"],
      queryFn: (): Promise<Result<number>> => Promise.resolve(ok(++calls)),
      staleTime: Infinity
    })
    await expect(client.fetchQuery(opts)).resolves.toBe(1)
    await expect(client.fetchQuery(opts)).resolves.toBe(1)
    expect(calls).toBe(1)
  })

  it("passes a numeric retry through to query-core", async () => {
    let calls = 0
    const client = new QueryClient()
    const opts = resultQueryOptions({
      queryKey: ["numeric-retry"],
      queryFn: (): Promise<Result<number, string>> => Promise.resolve(err(`fail-${++calls}`)),
      retry: 1,
      retryDelay: 0
    })
    await expect(client.fetchQuery(opts)).rejects.toBe("fail-2")
    expect(calls).toBe(2)
  })

  it("forwards query-core's abort signal to the Result fetcher", async () => {
    let seen: AbortSignal | undefined
    const client = new QueryClient()
    const opts = resultQueryOptions({
      queryKey: ["signal"],
      queryFn: (signal): Promise<Result<number>> => {
        seen = signal
        return Promise.resolve(ok(1))
      }
    })
    await client.fetchQuery(opts)
    expect(seen).toBeInstanceOf(AbortSignal)
  })

  it("retryUnless integrates with query-core retries then surfaces the last error", async () => {
    let calls = 0
    const client = new QueryClient()
    const fetcher = (): Promise<Result<string, string>> => {
      calls++
      return Promise.resolve(err(`fail-${calls}`))
    }
    await expect(
      client.fetchQuery({
        queryKey: ["retried"] as QueryKey,
        // A queryFn must THROW on Err - toQueryFn is exactly that bridge:
        queryFn: toQueryFn(fetcher),
        retry: retryUnless<string>(() => false, 2),
        // Not what this test is about: on query-core's default retryDelay (1 s, then 2 s) it
        // slept three real seconds, 2 s under the default test timeout, and timed out once under
        // load (2026-12-12). What it is about is the retry count and the surfaced error.
        retryDelay: 0
      })
    ).rejects.toEqual("fail-3") // 1 initial + 2 retries
    expect(calls).toBe(3)
  })

  it("queryFn: skipToken disables the query, as TanStack's queryOptions does (#58)", async () => {
    let calls = 0
    const fetcher = (): Promise<Result<number>> => Promise.resolve(ok(++calls))
    const client = new QueryClient()
    const skipped = resultQueryOptions({ queryKey: ["skip", false], queryFn: calls > 0 ? fetcher : skipToken })
    expect(client.defaultQueryOptions(skipped).enabled).toBe(false)
    const live = resultQueryOptions({ queryKey: ["skip", true], queryFn: fetcher })
    expect(client.defaultQueryOptions(live).enabled).toBeUndefined()

    const observer = new QueryObserver(client, resultQueryOptions({ queryKey: ["skip"], queryFn: skipToken }))
    const unsubscribe = observer.subscribe(() => {})
    await Promise.resolve()
    expect(observer.getCurrentResult()).toMatchObject({ status: "pending", fetchStatus: "idle" })
    unsubscribe()
    expect(calls).toBe(0)
  })
})
