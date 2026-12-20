import { mockEvent } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/limiter.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/limiter.ts")>()
  return {
    ...actual,
    createRateLimiter: vi.fn(actual.createRateLimiter),
  }
})

import { getCloudflareRateLimitBindingName } from "../src/drivers/cloudflare.ts"
import { rateLimitDurableObjectBinding } from "../src/drivers/durable-object.ts"
import { checkRateLimit, createRateLimiter, requireRateLimit } from "../src/index.ts"
import { setRateLimitRuntimeConfig } from "../src/runtime.ts"
import { memoryDurableObjects } from "./fixtures/memory-durable-object.ts"

import type { H3Event } from "h3"

afterEach(() => {
  setRateLimitRuntimeConfig({ driver: "memory" })
  vi.mocked(createRateLimiter).mockClear()
})

function requestEvent(env: Record<string, unknown>): H3Event {
  return Object.assign(mockEvent("https://example.com/upload", { headers: { "cf-connecting-ip": "198.51.100.9" } }), { env })
}

describe("Cloudflare Rate Limiter caching", () => {
  it("reuses the cached limiter for repeated Cloudflare binding calls with the same binding and policy", async () => {
    setRateLimitRuntimeConfig({ driver: "cloudflare-binding" })
    const limit = vi.fn(async () => ({ success: true }))
    const binding = { limit }
    const event = requestEvent({ [getCloudflareRateLimitBindingName("uploads")]: binding })

    await checkRateLimit(event, "uploads", { limit: 10, window: "1m" })
    await requireRateLimit(event, "uploads", { limit: 10, window: "1m" })
    await checkRateLimit(event, "uploads", { limit: 10, window: "60s" })

    expect(createRateLimiter).toHaveBeenCalledTimes(1)
    expect(limit).toHaveBeenCalledTimes(3)
  })

  it("reuses the cached limiter for repeated Durable Object calls with the same namespace and policy", async () => {
    setRateLimitRuntimeConfig({ driver: "durable-object", namespace: "prod" })
    const binding = memoryDurableObjects()
    const event = requestEvent({ [rateLimitDurableObjectBinding]: binding })

    await checkRateLimit(event, "uploads", { key: "user-1", limit: 5, window: "1m" })
    await requireRateLimit(event, "uploads", { key: "user-1", limit: 5, window: "1m" })
    await checkRateLimit(event, "uploads", { key: "user-2", limit: 5, window: "60s" })

    expect(createRateLimiter).toHaveBeenCalledTimes(1)
  })

  it("isolates limiters across different bindings, names, policies, and Durable Object namespaces", async () => {
    setRateLimitRuntimeConfig({ driver: "cloudflare-binding" })
    const firstBinding = { limit: vi.fn(async () => ({ success: true })) }
    const secondBinding = { limit: vi.fn(async () => ({ success: true })) }
    const uploadsKey = getCloudflareRateLimitBindingName("uploads")
    const exportsKey = getCloudflareRateLimitBindingName("exports")

    await checkRateLimit(requestEvent({ [uploadsKey]: firstBinding }), "uploads", { limit: 10, window: "1m" })
    await checkRateLimit(requestEvent({ [uploadsKey]: secondBinding }), "uploads", { limit: 10, window: "1m" })
    await checkRateLimit(requestEvent({ [exportsKey]: firstBinding }), "exports", { limit: 10, window: "1m" })
    await checkRateLimit(requestEvent({ [uploadsKey]: firstBinding }), "uploads", { limit: 20, window: "1m" })
    await checkRateLimit(requestEvent({ [uploadsKey]: firstBinding }), "uploads", { limit: 10, window: "10s" })
    await checkRateLimit(requestEvent({ [uploadsKey]: firstBinding }), "uploads", { failure: "allow", limit: 10, window: "1m" })

    expect(createRateLimiter).toHaveBeenCalledTimes(6)
    expect(firstBinding.limit).toHaveBeenCalledTimes(5)
    expect(secondBinding.limit).toHaveBeenCalledTimes(1)

    vi.mocked(createRateLimiter).mockClear()
    const durableObject = memoryDurableObjects()
    const doEvent = requestEvent({ [rateLimitDurableObjectBinding]: durableObject })

    setRateLimitRuntimeConfig({ driver: "durable-object", namespace: "prod" })
    await checkRateLimit(doEvent, "uploads", { key: "user", limit: 1, window: "1m" })
    await checkRateLimit(doEvent, "exports", { key: "user", limit: 1, window: "1m" })
    await checkRateLimit(doEvent, "uploads", { algorithm: "sliding-window", key: "user", limit: 1, window: "1m" })
    expect(createRateLimiter).toHaveBeenCalledTimes(3)

    setRateLimitRuntimeConfig({ driver: "durable-object", namespace: "staging" })
    const [, staging] = await checkRateLimit(doEvent, "uploads", { key: "user", limit: 1, window: "1m" })
    expect(staging).toMatchObject({ remaining: 0, used: 1 })
    expect(createRateLimiter).toHaveBeenCalledTimes(4)
  })

  it("bounds cached limiters per binding when policies are generated dynamically", async () => {
    setRateLimitRuntimeConfig({ driver: "cloudflare-binding" })
    const binding = { limit: vi.fn(async () => ({ success: true })) }
    const event = requestEvent({ [getCloudflareRateLimitBindingName("dynamic")]: binding })

    for (let limit = 1; limit <= 257; limit++) {
      await checkRateLimit(event, "dynamic", { limit, window: "1m" })
    }
    expect(createRateLimiter).toHaveBeenCalledTimes(257)

    // Still cached (entry 257).
    await checkRateLimit(event, "dynamic", { limit: 257, window: "1m" })
    expect(createRateLimiter).toHaveBeenCalledTimes(257)

    // Evicted oldest entry (entry 1) is recreated on demand.
    await checkRateLimit(event, "dynamic", { limit: 1, window: "1m" })
    expect(createRateLimiter).toHaveBeenCalledTimes(258)
  })
})
