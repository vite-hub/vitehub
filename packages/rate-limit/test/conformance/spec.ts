import { describe, expect, it } from "vitest"

import { inspectCapabilities } from "../../../runtime/src/capabilities.ts"
import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"

import type { RateLimitConformanceHost } from "./host.ts"

const minute = 60_000

function sequence(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 2 ** 32
  }
}

export function defineRateLimitConformanceSuite(host: RateLimitConformanceHost): void {
  const { capabilities } = host
  const fixed = () => host.create({ limit: 3, window: "1m" })

  defineCapabilityConformance({
    capabilities,
    facts: ["cost", "exactCost", "fixed-window", "sliding-window", "token-bucket"],
    operations: {
      peek: async () => await fixed().peek({ key: "capabilities" }),
      refund: async () => {
        const [error, decision] = await fixed().consume({ key: "capabilities" })
        return error ? [error, undefined] : await decision.refund()
      },
      reset: async () => await fixed().reset({ key: "capabilities" }),
    },
    primitive: "RATE_LIMIT",
  })

  describe(`${host.name} rate limit conformance`, () => {
    it("lists the algorithms of its capabilities", () => {
      const algorithms = (["fixed-window", "sliding-window", "token-bucket"] as const).filter(name => capabilities[name])
      expect(fixed().capabilities.algorithms).toEqual(algorithms)
    })

    it("allows the limit and refuses the next call", async () => {
      const limiter = fixed()
      for (let call = 0; call < 3; call++) await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 3 }])
      await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { limit: 3 } }, undefined])
    })

    it("keeps the counts of one key apart from another key", async () => {
      const limiter = host.create({ limit: 1, window: "1m" })
      await limiter.consume({ key: "first" })
      await expect(limiter.consume({ key: "second" })).resolves.toMatchObject([undefined, { limit: 1 }])
    })

    it.runIf(host.windowReset)("allows calls again in the next window", async () => {
      const limiter = host.create({ limit: 1, window: "1m" })
      await limiter.consume({ key: "user" })
      await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      host.advance(minute)
      await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 1 }])
    })

    it.runIf(host.counts)("reports remaining, resetAt and retryAfter", async () => {
      const limiter = host.create({ limit: 2, window: "1m" })
      const [, first] = await limiter.consume({ key: "user" })
      expect(first).toMatchObject({ remaining: 1, used: 1 })
      expect(first?.resetAt).toBeInstanceOf(Date)
      await limiter.consume({ key: "user" })
      const [error] = await limiter.consume({ key: "user" })
      expect(error?.code).toBe("RATE_LIMIT_LIMITED")
      expect(error?.code === "RATE_LIMIT_LIMITED" ? error.data : undefined).toMatchObject({ remaining: 0 })
      expect(error?.code === "RATE_LIMIT_LIMITED" ? error.data.retryAfter : 0).toBeGreaterThan(0)
    })

    it.runIf(!host.counts)("leaves out the counts that the driver cannot tell", async () => {
      const [, decision] = await host.create({ limit: 2, window: "1m" }).consume({ key: "user" })
      expect(decision).toMatchObject({ limit: 2 })
      expect(decision?.remaining).toBeUndefined()
      expect(decision?.resetAt).toBeUndefined()
    })

    it.runIf(host.capabilities.exactCost)("spends the cost of a call", async () => {
      const limiter = host.create({ limit: 5, window: "1m" })
      await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([undefined, { limit: 5 }])
      await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      await expect(limiter.consume({ cost: 2, key: "user" })).resolves.toMatchObject([undefined, { limit: 5 }])
      await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
    })

    it.runIf(host.counts)("counts the cost in remaining", async () => {
      const [, decision] = await host.create({ limit: 5, window: "1m" }).consume({ cost: 3, key: "user" })
      expect(decision).toMatchObject({ remaining: 2, used: 3 })
    })

    it("refuses a cost above the limit", async () => {
      const limiter = host.create({ limit: 2, window: "1m" })
      await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 2 }])
    })

    it.each([0, -1, 1.5, Number.NaN])("throws for the cost %s", async (cost) => {
      await expect(fixed().consume({ cost, key: "user" })).rejects.toMatchObject({ code: "RATE_LIMIT_COST_INVALID" })
    })

    it.runIf(fixed().capabilities.keyLimit)("counts with the limit of the call", async () => {
      const limiter = host.create({ limit: 1, window: "1m" })
      await expect(limiter.consume({ key: "tenant", limit: 3 })).resolves.toMatchObject([undefined, { limit: 3 }])
      await expect(limiter.consume({ key: "tenant", limit: 3 })).resolves.toMatchObject([undefined, { limit: 3 }])
      await expect(limiter.consume({ key: "tenant" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { limit: 1 } }, undefined])
      await expect(limiter.consume({ key: "tenant", limit: 3 })).resolves.toMatchObject([undefined, { limit: 3 }])
      await expect(limiter.consume({ key: "tenant", limit: 3 })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED", data: { limit: 3 } }, undefined])
    })

    it.runIf(!fixed().capabilities.keyLimit)("throws for a limit of the call that is not the limit of the policy", async () => {
      await expect(fixed().consume({ key: "tenant", limit: 4 })).rejects.toMatchObject({ code: "RATE_LIMIT_KEY_LIMIT_UNSUPPORTED" })
      await expect(fixed().consume({ key: "tenant", limit: 3 })).resolves.toMatchObject([undefined, { limit: 3 }])
    })

    it.each([0, -1, 1.5, Number.NaN])("throws for the limit %s", async (limit) => {
      await expect(fixed().consume({ key: "user", limit })).rejects.toMatchObject({ code: "RATE_LIMIT_KEY_LIMIT_INVALID" })
    })

    it.runIf(capabilities.peek)("reads a counter without consuming a token", async () => {
      const limiter = host.create({ limit: 3, window: "1m" })
      await limiter.consume({ cost: 2, key: "user" })
      await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { limit: 3, remaining: 1, used: 2 }])
      await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([undefined, { used: 2 }])
    })

    it.runIf(capabilities.reset)("starts a new window after reset", async () => {
      const limiter = host.create({ limit: 1, window: "1m" })
      await limiter.consume({ key: "user" })
      await expect(limiter.reset({ key: "user" })).resolves.toEqual([undefined, undefined])
      await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 1 }])
    })

    it.runIf(capabilities.refund)("gives back the cost of a call", async () => {
      const limiter = host.create({ limit: 3, window: "1m" })
      const [, decision] = await limiter.consume({ cost: 3, key: "user" })
      await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      await expect(decision?.refund()).resolves.toEqual([undefined, undefined])
      await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([undefined, { limit: 3 }])
    })

    it("never allows more than the limit for 50 concurrent calls", async () => {
      const limiter = host.create({ limit: 10, window: "1m" })
      const results = await Promise.all(Array.from({ length: 50 }, async () => await limiter.consume({ key: "user" })))
      const allowed = results.filter(([error]) => !error).length
      expect(allowed).toBeLessThanOrEqual(10)
      expect(allowed).toBeGreaterThan(0)
    })

    for (const algorithm of ["sliding-window", "token-bucket"] as const) {
      it.runIf(!capabilities[algorithm])(`fails at the start for ${algorithm} with the reason`, () => {
        const reason = inspectCapabilities(capabilities)?.reasons[algorithm]
        expect(reason).toBeTruthy()
        expect(() => host.create({ algorithm, limit: 1, window: "1m" })).toThrow(reason)
      })
    }

    it("fails at the start for an unknown algorithm", () => {
      expect(() => host.create({ algorithm: "leaky" as never, limit: 1, window: "1m" })).toThrow("algorithm must be")
    })

    describe.runIf(capabilities["sliding-window"])("sliding window", () => {
      it("keeps a burst at the end of one window out of the next window", async () => {
        const limiter = host.create({ algorithm: "sliding-window", limit: 4, window: "1m" })
        host.advance(minute - 1_000)
        for (let call = 0; call < 4; call++) await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 4 }])
        host.advance(2_000)
        await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      })

      it("allows calls again when the old calls leave the window", async () => {
        const limiter = host.create({ algorithm: "sliding-window", limit: 2, window: "1m" })
        await limiter.consume({ key: "user" })
        await limiter.consume({ key: "user" })
        host.advance(2 * minute)
        await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 2 }])
      })

      it("allows at most the limit in any window", async () => {
        const limiter = host.create({ algorithm: "sliding-window", limit: 5, window: "1m" })
        const random = sequence(7)
        const allowedAt: number[] = []
        let clock = 0
        for (let call = 0; call < 400; call++) {
          const step = Math.floor(random() * 9_000)
          host.advance(step)
          clock += step
          const [error] = await limiter.consume({ key: "user" })
          if (!error) allowedAt.push(clock)
        }
        expect(allowedAt.length).toBeGreaterThan(5)
        for (const start of allowedAt) {
          const inWindow = allowedAt.filter(at => at >= start && at < start + minute).length
          expect(inWindow, `window at ${start}`).toBeLessThanOrEqual(host.slidingExact ? 5 : 9)
        }
      })

      it.runIf(capabilities.refund)("gives back a call of the window", async () => {
        const limiter = host.create({ algorithm: "sliding-window", limit: 1, window: "1m" })
        const [, decision] = await limiter.consume({ key: "user" })
        await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
        await decision?.refund()
        await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 1 }])
      })
    })

    describe.runIf(capabilities["token-bucket"])("token bucket", () => {
      it("allows a burst of the limit, then one call for each refilled token", async () => {
        const limiter = host.create({ algorithm: "token-bucket", limit: 4, window: "1m" })
        for (let call = 0; call < 4; call++) await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 4 }])
        const [error] = await limiter.consume({ key: "user" })
        expect(error?.code === "RATE_LIMIT_LIMITED" ? error.data.retryAfter : 0).toBe(15)
        host.advance(15_000)
        await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([undefined, { limit: 4 }])
        await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      })

      it("never holds more tokens than the limit", async () => {
        const limiter = host.create({ algorithm: "token-bucket", limit: 2, window: "1m" })
        await limiter.consume({ key: "user" })
        host.advance(10 * minute)
        await limiter.consume({ key: "user" })
        await limiter.consume({ key: "user" })
        await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      })

      it("spends the cost from the bucket", async () => {
        const limiter = host.create({ algorithm: "token-bucket", limit: 6, window: "1m" })
        await expect(limiter.consume({ cost: 4, key: "user" })).resolves.toMatchObject([undefined, { remaining: 2 }])
        await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])
      })

      it("allows at most the limit plus the refill in any window", async () => {
        const limiter = host.create({ algorithm: "token-bucket", limit: 5, window: "1m" })
        const random = sequence(11)
        const allowedAt: number[] = []
        let clock = 0
        for (let call = 0; call < 400; call++) {
          const step = Math.floor(random() * 9_000)
          host.advance(step)
          clock += step
          const [error] = await limiter.consume({ key: "user" })
          if (!error) allowedAt.push(clock)
        }
        for (const start of allowedAt) {
          const inWindow = allowedAt.filter(at => at >= start && at < start + minute).length
          expect(inWindow, `window at ${start}`).toBeLessThanOrEqual(10)
        }
      })
    })
  })
}
