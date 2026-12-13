import fc from "fast-check"
import { expect } from "vitest"

import type { QueueRetryDeadResult } from "../../src/types.ts"

export const keys = ["a", "b"] as const
export type Key = typeof keys[number] | undefined
export type Result = "fail" | "fatal" | "ok"

export const jobKey = fc.constantFrom<Key>(...keys, undefined)
export const finish = fc.record({ kind: fc.constant("finish"), pick: fc.nat({ max: 7 }), result: fc.constantFrom<Result>("ok", "fail", "fail", "fatal") })

export function checkRetryDead(result: QueueRetryDeadResult, dead: { id: string, key: string | null | undefined }[], held: (key: typeof keys[number]) => boolean): Set<string> {
  expect(result.retried + result.skipped.length).toBe(dead.length)
  const skipped = new Set(result.skipped)
  for (const name of keys) {
    const keyed = dead.filter(job => job.key === name)
    const revived = keyed.filter(job => !skipped.has(job.id))
    expect(revived.length, `dead jobs of key ${name} that retryDead revived`).toBe(keyed.length && !held(name) ? 1 : 0)
  }
  for (const job of dead) {
    if (job.key == null) expect(skipped.has(job.id)).toBe(false)
  }
  return skipped
}
