import { describe, expect, it } from "vitest"

import { resolveAttemptPolicy, runAttempts } from "../src/runtime/attempts.ts"

describe("runAttempts", () => {
  it("does not count the setup of a retry against its timeout, and never runs a timed-out handler late", async () => {
    const policy = resolveAttemptPolicy({ retries: { delay: "1ms", limit: 1 }, timeout: "20ms" })
    const started: number[] = []
    const result = await runAttempts(policy, async ({ attempt, signal }) => {
      started.push(attempt)
      if (attempt === 1) throw new Error("first")
      expect(signal.aborted).toBe(false)
      return "done"
    }, undefined, async (attempt) => {
      if (attempt === 2) await new Promise(resolve => setTimeout(resolve, 100))
    })

    expect(result).toBe("done")
    expect(started).toEqual([1, 2])
  })
})
