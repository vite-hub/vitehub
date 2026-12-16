import { mockEvent } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createOperationRegistry } from "@vite-hub/internal/operations"

import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { durableObjectRateLimitDriver, rateLimitDurableObjectBinding } from "../src/drivers/durable-object.ts"
import { requireRateLimit } from "../src/index.ts"
import { rateLimitOperations } from "../src/operations.ts"
import { setRateLimitRuntimeConfig } from "../src/runtime.ts"
import { memoryDurableObjects } from "./fixtures/memory-durable-object.ts"

const resetAt = new Date("2026-05-22T09:01:00.000Z")
const cloudflareReason = "The Cloudflare Rate Limiting binding of the cloudflare-binding driver exposes only limit(), which consumes a token. It cannot read or reset a counter. It checks a local cached count and shares updates asynchronously within each location, so calls can pass the limit. Remove rateLimit.driver to count in the durable-object driver, which can."
const registry = createOperationRegistry([{ operations: rateLimitOperations }])

function call(name: string, input: unknown, sections: "all" | readonly string[] = "all") {
  return registry.call(name, input, { app: { access: { mode: "app", sections }, user: null }, caller: "http" })
}

afterEach(() => {
  vi.useRealTimers()
  setRateLimitRuntimeConfig({ driver: "memory" })
})

describe("rate-limit operations", () => {
  it("reads and resets the counters of requireRateLimit() without consuming a token", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse("2026-05-22T09:00:30.000Z"))
    setRateLimitRuntimeConfig({ driver: "memory" })
    const event = mockEvent("https://example.com/login")
    Object.assign(event.req, { ip: "192.0.2.10" })
    await requireRateLimit(event, "op-login", { limit: 5, window: "1m" })

    const peek = { key: "192.0.2.10", name: "op-login" }
    expect(await call("rate-limit.peek", peek)).toEqual(expect.objectContaining({
      ok: true,
      output: {
        counters: [{ limit: 5, remaining: 4, resetAt, used: 1, window: "1m", windowMs: 60_000 }],
        key: "192.0.2.10",
        name: "op-login",
        driver: "memory",
        scope: "process",
        status: "known",
      },
    }))
    expect(await call("rate-limit.peek", peek)).toMatchObject({ ok: true, output: { counters: [{ used: 1 }] } })

    expect(await call("rate-limit.reset", peek)).toEqual(expect.objectContaining({ ok: true, output: { key: "192.0.2.10", name: "op-login", driver: "memory", scope: "process", status: "reset" } }))
    expect(await call("rate-limit.peek", peek)).toMatchObject({ ok: true, output: { counters: [{ remaining: 5, used: 0 }] } })
  })

  it("redacts credentials in the echoed key", async () => {
    const result = await call("rate-limit.peek", { key: "Bearer sk-live-secret", name: "api" })
    expect(result).toMatchObject({ ok: true, output: { key: "Bearer [redacted]", status: "unused" } })
    expect(JSON.stringify(result)).not.toContain("sk-live-secret")
  })

  it("reads and resets the Durable Object counter of a key that another isolate used", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse("2026-05-22T09:00:30.000Z"))
    setRateLimitRuntimeConfig({ driver: "durable-object", namespace: "app" })
    const env = { [rateLimitDurableObjectBinding]: memoryDurableObjects() }
    const other = durableObjectRateLimitDriver({ binding: env[rateLimitDurableObjectBinding], namespace: "app" })
    await other.consume({ algorithm: "fixed-window", cost: 1, key: "192.0.2.20", limit: 5, name: "do-login", windowMs: 60_000 })
    await other.consume({ algorithm: "fixed-window", cost: 1, key: "192.0.2.20", limit: 5, name: "do-login", windowMs: 60_000 })

    await runWithActiveCloudflareEnv(env, async () => {
      const target = { key: "192.0.2.20", name: "do-login" }
      expect(await call("rate-limit.peek", target)).toEqual(expect.objectContaining({
        ok: true,
        output: {
          counters: [{ limit: 5, remaining: 3, resetAt, used: 2, window: "1m", windowMs: 60_000 }],
          ...target,
          driver: "durable-object",
          scope: "global",
          status: "known",
        },
      }))
      expect(await call("rate-limit.reset", target)).toEqual(expect.objectContaining({ ok: true, output: { ...target, driver: "durable-object", scope: "global", status: "reset" } }))
      expect(await call("rate-limit.peek", target)).toMatchObject({ ok: true, output: { counters: [], status: "known" } })
    })
  })

  it("reports that the Durable Object counter is unavailable without its binding", async () => {
    setRateLimitRuntimeConfig({ driver: "durable-object" })
    expect(await call("rate-limit.peek", { key: "192.0.2.1", name: "login" })).toMatchObject({
      ok: true,
      output: { driver: "durable-object", reason: expect.stringContaining("VITEHUB_RATE_LIMIT"), status: "unavailable" },
    })
  })

  it("reports that the Cloudflare provider cannot read or reset counters", async () => {
    setRateLimitRuntimeConfig({ driver: "cloudflare-binding" })
    for (const operation of ["rate-limit.peek", "rate-limit.reset"]) {
      expect(await call(operation, { key: "192.0.2.1", name: "login" })).toEqual(expect.objectContaining({
        ok: true,
        output: { key: "192.0.2.1", name: "login", driver: "cloudflare-binding", reason: cloudflareReason, status: "unsupported" },
      }))
    }
  })

  it.each([
    { key: "", name: "login" },
    { key: "a", name: " " },
    { key: "a" },
    { name: "login" },
  ])("rejects the input %j", async input => {
    expect(await call("rate-limit.peek", input)).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })
  })

  it("answers only to a call whose access includes the rate-limits section", async () => {
    const input = { key: "192.0.2.1", name: "login" }
    expect(await call("rate-limit.peek", input, ["kv"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(await call("rate-limit.reset", input, ["rate-limits"])).toMatchObject({ ok: true })
  })

  it("marks peek as a read and reset as destructive, in the rate-limit CLI namespace", () => {
    expect(registry.operations.map(operation => [operation.name, operation.kind, operation.cli?.command?.[0] ?? operation.name.split(".")[0]])).toEqual([
      ["rate-limit.peek", "read", "rate-limit"],
      ["rate-limit.reset", "destructive", "rate-limit"],
    ])
  })
})
