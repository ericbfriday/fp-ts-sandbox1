import { Conflict } from "@friday-friday/core"
import * as Barrel from "./barrel.ts"

export function check(e: unknown): boolean {
  return e instanceof Barrel.NotFound || e instanceof Conflict
}
