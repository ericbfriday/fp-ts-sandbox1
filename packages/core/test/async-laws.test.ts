import { andThen, err, map, ok, orElse } from "@friday-friday/core"
import { andThenAsync, mapAsync, orElseAsync, tapAsync, tapErrAsync } from "@friday-friday/core/async"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { arbResult } from "./_fixtures.ts"

const arbFn = fc.func(fc.integer())
const arbKleisli = fc.func(arbResult)

describe("mapAsync functor laws", () => {
  it("identity", async () => {
    await fc.assert(fc.asyncProperty(arbResult, async (r) => {
      expect(await mapAsync(Promise.resolve(r), async (x) => x)).toStrictEqual(r)
    }))
  })

  it("composition", async () => {
    await fc.assert(fc.asyncProperty(arbResult, arbFn, arbFn, async (r, f, g) => {
      const mapped = mapAsync(r, async (x) => f(x))
      expect(await mapAsync(mapped, async (y) => g(y))).toStrictEqual(await mapAsync(r, (x) => g(f(x))))
    }))
  })
})

describe("andThenAsync monad laws", () => {
  it("left identity", async () => {
    await fc.assert(fc.asyncProperty(fc.integer(), arbKleisli, async (a, f) => {
      expect(await andThenAsync(ok(a), async (x) => f(x))).toStrictEqual(f(a))
    }))
  })

  it("right identity", async () => {
    await fc.assert(fc.asyncProperty(arbResult, async (r) => {
      expect(await andThenAsync(Promise.resolve(r), ok)).toStrictEqual(r)
    }))
  })

  it("associativity", async () => {
    await fc.assert(fc.asyncProperty(arbResult, arbKleisli, arbKleisli, async (r, f, g) => {
      const left = andThenAsync(andThenAsync(r, async (x) => f(x)), g)
      const right = andThenAsync(r, (x) => andThenAsync(Promise.resolve(f(x)), g))
      expect(await left).toStrictEqual(await right)
    }))
  })
})

describe("orElseAsync recovery laws", () => {
  it("left identity", async () => {
    await fc.assert(fc.asyncProperty(fc.string(), arbKleisli, async (e, f) => {
      expect(await orElseAsync(err(e), async (x) => f(x))).toStrictEqual(f(e))
    }))
  })

  it("right identity", async () => {
    await fc.assert(fc.asyncProperty(arbResult, async (r) => {
      expect(await orElseAsync(Promise.resolve(r), err)).toStrictEqual(r)
    }))
  })

  it("associativity", async () => {
    await fc.assert(fc.asyncProperty(arbResult, arbKleisli, arbKleisli, async (r, f, g) => {
      const left = orElseAsync(orElseAsync(r, async (e) => f(e)), g)
      const right = orElseAsync(r, (e) => orElseAsync(Promise.resolve(f(e)), g))
      expect(await left).toStrictEqual(await right)
    }))
  })
})

describe("async duals", () => {
  it("both calling styles agree with the synchronous combinators", async () => {
    await fc.assert(fc.asyncProperty(arbResult, arbFn, arbKleisli, async (r, f, k) => {
      const input = Promise.resolve(r)
      expect(await mapAsync(r, f)).toStrictEqual(map(r, f))
      expect(await mapAsync(async (x: number) => f(x))(input)).toStrictEqual(map(r, f))
      expect(await andThenAsync(r, k)).toStrictEqual(andThen(r, k))
      expect(await andThenAsync(async (x: number) => k(x))(input)).toStrictEqual(andThen(r, k))
      expect(await orElseAsync(r, k)).toStrictEqual(orElse(r, k))
      expect(await orElseAsync(async (e: string) => k(e))(input)).toStrictEqual(orElse(r, k))
    }))
  })

  it("taps preserve the input and observe only the matching branch exactly once", async () => {
    await fc.assert(fc.asyncProperty(arbResult, async (r) => {
      for (const dataFirst of [true, false]) {
        const values: Array<number> = []
        const errors: Array<string> = []
        const onOk = async (x: number) => {
          values.push(x)
        }
        const onErr = async (e: string) => {
          errors.push(e)
        }
        const input = Promise.resolve(r)
        expect(await (dataFirst ? tapAsync(r, onOk) : tapAsync(onOk)(input))).toBe(r)
        expect(await (dataFirst ? tapErrAsync(r, onErr) : tapErrAsync(onErr)(input))).toBe(r)
        expect(values).toStrictEqual(r.ok ? [r.value] : [])
        expect(errors).toStrictEqual(r.ok ? [] : [r.error])
      }
    }))
  })
})
