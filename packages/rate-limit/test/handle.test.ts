import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { mockEvent } from "h3"
import { afterEach, describe, expect, it } from "vitest"

import { cloudflareRateLimitCapabilities, durableObjectRateLimitCapabilities, kvRateLimitCapabilities, memoryRateLimitCapabilities } from "../src/capabilities.ts"
import { checkRateLimit, requireRateLimit, useRateLimit } from "../src/index.ts"
import { setRateLimitRuntimeConfig } from "../src/runtime.ts"

afterEach(() => {
  setRateLimitRuntimeConfig({ driver: "memory" })
})

const policy = { limit: 3, window: "1m" } as const

describe("useRateLimit()", () => {
  it("checks, peeks and resets the counter of a key", async () => {
    const upload = useRateLimit("handle-basic", policy)

    const [error, decision] = await upload.check("user-1")
    expect(error).toBeUndefined()
    expect(decision).toMatchObject({ limit: 3, remaining: 2, used: 1, windowMs: 60_000 })
    expect(decision?.resetAt).toBeInstanceOf(Date)

    const [peekError, counter] = await upload.peek("user-1")
    expect(peekError).toBeUndefined()
    expect(counter).toMatchObject({ limit: 3, remaining: 2, used: 1 })
    expect(counter?.resetAt).toBeInstanceOf(Date)

    expect(await upload.reset("user-1")).toEqual([undefined, undefined])
    expect((await upload.peek("user-1"))[1]).toMatchObject({ used: 0 })
  })

  it("counts a key with the limit of the call", async () => {
    const hooks = useRateLimit("handle-key-limit", policy)

    expect((await hooks.check("hook-1", { limit: 5 }))[1]).toMatchObject({ limit: 5, remaining: 4 })
    expect((await hooks.check("hook-2"))[1]).toMatchObject({ limit: 3, remaining: 2 })
  })

  it("spends the cost and returns the limited error with seconds in retryAfter", async () => {
    const upload = useRateLimit("handle-cost", policy)

    expect((await upload.check("user-1", { cost: 3 }))[1]).toMatchObject({ remaining: 0 })
    const [error] = await upload.check("user-1")
    expect(error).toMatchObject({ code: "RATE_LIMIT_LIMITED", data: { limit: 3, remaining: 0 } })
    expect(error?.code === "RATE_LIMIT_LIMITED" ? error.data.resetAt : undefined).toBeInstanceOf(Date)
    expect(error?.code === "RATE_LIMIT_LIMITED" ? error.data.retryAfter : undefined).toBeLessThanOrEqual(60)
  })

  it("shares its counter with checkRateLimit() for the same name and policy", async () => {
    const event = mockEvent("https://example.com/upload")
    const upload = useRateLimit("handle-twin", policy)

    await checkRateLimit(event, "handle-twin", { ...policy, key: "user-1" })
    expect((await upload.peek("user-1"))[1]).toMatchObject({ used: 1 })
  })

  it("reads the policy of the build for useRateLimit(name) and shares the counter with requireRateLimit()", async () => {
    setRateLimitRuntimeConfig({ driver: "memory", policies: { "handle-one-arg": policy } })
    const event = mockEvent("https://example.com/upload")
    const upload = useRateLimit("handle-one-arg")

    await requireRateLimit(event, "handle-one-arg", { ...policy, key: "user-1" })
    expect((await upload.peek("user-1"))[1]).toMatchObject({ limit: 3, used: 1 })
    expect(upload.capabilities).toBe(memoryRateLimitCapabilities)
  })

  it("waits for the runtime config when the handle is created at module scope", async () => {
    const early = useRateLimit("handle-early")
    expect(early.capabilities).toMatchObject({ peek: false })
    setRateLimitRuntimeConfig({ driver: "memory", policies: { "handle-early": policy } })

    expect(early.capabilities).toBe(memoryRateLimitCapabilities)
    expect((await early.check("user-1"))[1]).toMatchObject({ limit: 3, remaining: 2 })
  })

  it("throws a clear error when the build wrote no policy", async () => {
    const orphan = useRateLimit("handle-orphan")

    await expect(orphan.check("user-1")).rejects.toThrow("has no policy at run time")
  })

  it("validates the name and the options like the guards", () => {
    expect(() => useRateLimit(" ", policy)).toThrow()
    expect(() => useRateLimit("handle-bad", { ...policy, cost: 2 } as never)).toThrow("does not support the \"cost\" option")
  })

  it("reports the capabilities of the driver and never throws", () => {
    const upload = useRateLimit("handle-capabilities", policy)
    expect(upload.capabilities).toBe(memoryRateLimitCapabilities)

    setRateLimitRuntimeConfig({ driver: "durable-object" })
    expect(upload.capabilities).toBe(durableObjectRateLimitCapabilities)

    setRateLimitRuntimeConfig({ driver: "cloudflare-binding" })
    expect(upload.capabilities).toBe(cloudflareRateLimitCapabilities)
    expect(useRateLimit("handle-hour", { limit: 3, window: "1h" }).capabilities).toBe(durableObjectRateLimitCapabilities)

    setRateLimitRuntimeConfig({ driver: "kv" })
    expect(upload.capabilities).not.toBe(kvRateLimitCapabilities)
    expect(upload.capabilities).toMatchObject({ cost: false, peek: false, reset: false })
    expect(inspectCapabilities(upload.capabilities)?.reasons.peek).toContain("not known yet")
  })

  it("returns an unavailable error for a Cloudflare driver without its binding", async () => {
    setRateLimitRuntimeConfig({ driver: "durable-object" })
    const upload = useRateLimit("handle-missing", policy)

    expect(await upload.check("user-1")).toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE" }, undefined])
    expect(await upload.peek("user-1")).toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE" }, undefined])
    expect(await upload.reset("user-1")).toMatchObject([{ code: "RATE_LIMIT_UNAVAILABLE" }, undefined])
  })

  it("does not count while prerendering", async () => {
    setRateLimitRuntimeConfig({ driver: "memory" }, undefined, true)
    const upload = useRateLimit("handle-prerender", policy)

    expect((await upload.check("user-1"))[1]).toMatchObject({ limit: 3, remaining: 3 })
    expect(await upload.peek("user-1")).toMatchObject([{ code: "RATE_LIMIT_OPERATION_UNSUPPORTED" }, undefined])
    expect(await upload.reset("user-1")).toMatchObject([{ code: "RATE_LIMIT_OPERATION_UNSUPPORTED" }, undefined])
  })
})
