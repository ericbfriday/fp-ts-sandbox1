/**
 * `/gen` type tests (RFC-0001 §4).
 *
 * A `gen` body infers its error type from its `yield* $(…)` arguments, at any number of steps.
 * The trap is an `ok()` step: `ok()` is declared to return `Ok<T>`, so `yield* $(ok(1))` leaves
 * `$`'s `E` with nothing to infer and the whole result becomes `Result<T, unknown>` — the first
 * test annotates the generator's return type for that reason, and the last two pin the rule.
 * Identical on TS 6.0.3, 7.0.2 and 7.1.0-beta (probed 2026-12-12): not a TS 7 quirk. An earlier
 * version of this comment blamed multi-step bodies; those probe bodies all contained an `ok()`.
 */
import { type AsyncResult, Conflict, type Err, err, NotFound, ok, type Result } from "@friday-friday/core"
import { $, gen, genAsync } from "@friday-friday/core/gen"
import { describe, expectTypeOf, test } from "vitest"

type NotFoundT = ReturnType<typeof NotFound>
type ConflictT = ReturnType<typeof Conflict>
declare const infallible: (n: number) => Result<number, never>

describe("gen types", () => {
  test("gen infers T and E from an annotated generator body", () => {
    expectTypeOf(gen(function*(): Generator<Err<NotFoundT>, string, unknown> {
      const a: number = yield* $(ok(1))
      const b: string = yield* $(err(NotFound({ id: "1" })))
      return `${a}${b}`
    })).toEqualTypeOf<Result<string, NotFoundT>>()
  })

  test("single-source bodies infer without annotation", () => {
    expectTypeOf(gen(function*() {
      const b: string = yield* $(err(NotFound({ id: "1" })))
      return b
    })).toEqualTypeOf<Result<string, NotFoundT>>()
  })

  test("multi-step bodies infer without annotation when every step can fail", () => {
    expectTypeOf(gen(function*() {
      const a: number = yield* $(err(NotFound({ id: "1" })))
      const b: string = yield* $(err(Conflict({ field: "name" })))
      return `${a}${b}`
    })).toEqualTypeOf<Result<string, NotFoundT | ConflictT>>()
  })

  test("one ok() step makes the whole body's error type unknown", () => {
    expectTypeOf(gen(function*() {
      const a: number = yield* $(ok(1))
      const b: string = yield* $(err(NotFound({ id: "1" })))
      return `${a}${b}`
    })).toEqualTypeOf<Result<string, unknown>>()
  })

  test("a step declared Result<T, never> does not trigger it", () => {
    expectTypeOf(gen(function*() {
      const a: number = yield* $(infallible(1))
      const b: string = yield* $(err(NotFound({ id: "1" })))
      return `${a}${b}`
    })).toEqualTypeOf<Result<string, NotFoundT>>()
  })

  test("genAsync infers T and E from the async generator body", () => {
    expectTypeOf(genAsync(async function*(): AsyncGenerator<Err<NotFoundT>, number, unknown> {
      const a: number = yield* $(await Promise.resolve(ok(1)))
      return a + 1
    })).toEqualTypeOf<AsyncResult<number, NotFoundT>>()
  })
})
