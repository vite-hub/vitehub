import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { HTTPError, mockEvent } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import { durableObjectRateLimitCapabilities } from "../src/capabilities.ts"
import { durableObjectRateLimitDriver, rateLimitDurableObjectBinding } from "../src/drivers/durable-object.ts"
import { createRateLimiter, peekRateLimit, requireRateLimit, resetRateLimit } from "../src/index.ts"
import { createRateLimitCounter } from "../src/internal/durable-object-counter.ts"
import { setRateLimitRuntimeConfig } from "../src/runtime.ts"
import { hubRateLimit } from "../src/vite.ts"
import { memoryDurableObjects } from "./fixtures/memory-durable-object.ts"

import type { RateLimitCounterState } from "../src/internal/durable-object-counter.ts"

const roots: string[] = []

afterEach(async () => {
  setRateLimitRuntimeConfig({ driver: "memory" })
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(async root => await rm(root, { force: true, recursive: true })))
})

describe("Durable Object Rate Limit sliding window", () => {
  it("blocks a boundary burst of 5 requests at :55 followed by 6 requests at :01", async () => {
    const timestamps = [
      Date.UTC(2026, 11, 8, 18, 59, 55, 2),
      Date.UTC(2026, 11, 8, 18, 59, 55, 57),
      Date.UTC(2026, 11, 8, 18, 59, 55, 68),
      Date.UTC(2026, 11, 8, 18, 59, 55, 77),
      Date.UTC(2026, 11, 8, 18, 59, 55, 83),
      Date.UTC(2026, 11, 8, 19, 0, 1, 2),
      Date.UTC(2026, 11, 8, 19, 0, 1, 19),
      Date.UTC(2026, 11, 8, 19, 0, 1, 32),
      Date.UTC(2026, 11, 8, 19, 0, 1, 41),
      Date.UTC(2026, 11, 8, 19, 0, 1, 50),
      Date.UTC(2026, 11, 8, 19, 0, 1, 55),
    ]
    let clock = timestamps[0]!
    const limiter = createRateLimiter({
      algorithm: "sliding-window",
      driver: durableObjectRateLimitDriver({ binding: memoryDurableObjects(() => clock) }),
      limit: 5,
      name: "x",
      window: "1m",
    })

    const expectedReset = new Date(timestamps[0]! + 60_000)
    for (let index = 0; index < 5; index++) {
      clock = timestamps[index]!
      const [error, decision] = await limiter.consume({ key: "k" })
      expect(error).toBeUndefined()
      expect(decision).toMatchObject({
        limit: 5,
        remaining: 4 - index,
        resetAt: expectedReset,
        used: index + 1,
        windowMs: 60_000,
      })
    }

    for (let index = 5; index < timestamps.length; index++) {
      clock = timestamps[index]!
      const [error, decision] = await limiter.consume({ key: "k" })
      expect(decision).toBeUndefined()
      expect(error).toMatchObject({
        code: "RATE_LIMIT_LIMITED",
        data: {
          limit: 5,
          remaining: 0,
          resetAt: expectedReset,
          retryAfter: 54,
          used: index + 1,
          windowMs: 60_000,
        },
      })
    }
  })

  it("admits requests again as older hits leave the sliding window", async () => {
    const start = Date.UTC(2026, 11, 8, 18, 59, 55, 0)
    let clock = start
    const limiter = createRateLimiter({
      algorithm: "sliding-window",
      driver: durableObjectRateLimitDriver({ binding: memoryDurableObjects(() => clock) }),
      limit: 3,
      name: "uploads",
      window: "1m",
    })

    await limiter.consume({ key: "user" })
    clock = start + 1_000
    await limiter.consume({ key: "user" })
    clock = start + 2_000
    await limiter.consume({ key: "user" })

    clock = start + 59_999
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([
      { code: "RATE_LIMIT_LIMITED", data: { remaining: 0, resetAt: new Date(start + 60_000), retryAfter: 1 } },
      undefined,
    ])

    clock = start + 60_000
    await expect(limiter.consume({ key: "user" })).resolves.toMatchObject([
      undefined,
      { remaining: 0, resetAt: new Date(start + 61_000) },
    ])

    clock = start + 62_000
    await expect(limiter.peek({ key: "user" })).resolves.toMatchObject([
      undefined,
      { remaining: 2, resetAt: new Date(start + 120_000) },
    ])
  })

  it("computes exact retryAfter for multi-cost requests across staggered hits", async () => {
    let clock = 10_000
    const limiter = createRateLimiter({
      algorithm: "sliding-window",
      driver: durableObjectRateLimitDriver({ binding: memoryDurableObjects(() => clock) }),
      limit: 5,
      name: "exports",
      window: "1m",
    })

    await expect(limiter.consume({ cost: 1, key: "user" })).resolves.toMatchObject([undefined, { remaining: 4 }])
    clock = 25_000
    await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([undefined, { remaining: 1 }])
    clock = 30_000
    await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([
      {
        code: "RATE_LIMIT_LIMITED",
        data: {
          remaining: 1,
          resetAt: new Date(70_000),
          retryAfter: 55,
          used: 7,
        },
      },
      undefined,
    ])
    clock = 85_000
    await expect(limiter.consume({ cost: 3, key: "user" })).resolves.toMatchObject([undefined, { remaining: 2 }])
  })

  it("preserves fixed-window behavior and keeps fixed and sliding windows separate on one key", async () => {
    let clock = Date.UTC(2026, 11, 8, 18, 59, 55, 0)
    const binding = memoryDurableObjects(() => clock)
    const driver = durableObjectRateLimitDriver({ binding })
    const fixed = createRateLimiter({ driver, limit: 5, name: "api", window: "1m" })
    const sliding = createRateLimiter({ algorithm: "sliding-window", driver, limit: 5, name: "api", window: "1m" })

    for (let call = 0; call < 5; call++) {
      await expect(fixed.consume({ key: "k" })).resolves.toMatchObject([undefined, { limit: 5 }])
      await expect(sliding.consume({ key: "k" })).resolves.toMatchObject([undefined, { limit: 5 }])
    }

    clock = Date.UTC(2026, 11, 8, 19, 0, 1, 0)
    await expect(fixed.consume({ key: "k" })).resolves.toMatchObject([undefined, { remaining: 4, used: 1 }])
    await expect(sliding.consume({ key: "k" })).resolves.toMatchObject([{ code: "RATE_LIMIT_LIMITED" }, undefined])

    await sliding.reset({ key: "k" })
    await expect(fixed.peek({ key: "k" })).resolves.toMatchObject([undefined, { remaining: 4, used: 1 }])
    await expect(sliding.peek({ key: "k" })).resolves.toMatchObject([undefined, { remaining: 5, used: 0 }])
  })

  it("enforces sliding-window through requireRateLimit, peekRateLimit, and resetRateLimit on Cloudflare", async () => {
    const start = Date.UTC(2026, 11, 8, 18, 59, 55, 0)
    let clock = start
    vi.spyOn(Date, "now").mockImplementation(() => clock)
    setRateLimitRuntimeConfig({ driver: "durable-object", namespace: "prod" })
    const env = { [rateLimitDurableObjectBinding]: memoryDurableObjects(() => clock) }
    const event = Object.assign(mockEvent("https://example.com/upload"), { env })
    const policy = { algorithm: "sliding-window", key: "k", limit: 2, window: "1m" } as const

    await requireRateLimit(event, "uploads", policy)
    await requireRateLimit(event, "uploads", policy)
    clock = Date.UTC(2026, 11, 8, 19, 0, 1, 0)
    const refused = await requireRateLimit(event, "uploads", policy).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(HTTPError)
    expect(refused).toMatchObject({ status: 429 })
    expect((refused as HTTPError).headers?.get("Retry-After")).toBe("54")

    await runWithActiveCloudflareEnv(env, async () => {
      await expect(peekRateLimit("uploads", "k")).resolves.toMatchObject({
        counters: [{ limit: 2, remaining: 0, resetAt: new Date(start + 60_000), used: 3, window: "1m", windowMs: 60_000 }],
        driver: "durable-object",
        scope: "global",
        status: "known",
      })
      await expect(resetRateLimit("uploads", "k")).resolves.toMatchObject({ driver: "durable-object", scope: "global", status: "reset" })
      await expect(peekRateLimit("uploads", "k")).resolves.toMatchObject({ counters: [], status: "known" })
    })
  })

  it("reschedules the alarm for newer sliding hits and clears storage once all hits expire", () => {
    let clock = 1_000
    let state: RateLimitCounterState = { fixed: [], sliding: [] }
    const alarms: number[] = []
    let cleared = 0
    let ids = 0
    const counter = createRateLimitCounter({
      clear: () => {
        cleared += 1
        state = { fixed: [], sliding: [] }
      },
      read: () => structuredClone(state),
      setAlarm: (time) => {
        alarms.push(time)
      },
      write: (next) => {
        state = structuredClone(next)
      },
    }, { newId: () => String(++ids), now: () => clock })

    expect(counter.consume(2, 10_000, 1, "sliding-window")).toMatchObject({ allowed: true, resetAt: 11_000 })
    expect(alarms).toEqual([11_000])

    clock = 6_000
    expect(counter.consume(2, 10_000, 1, "sliding-window")).toMatchObject({ allowed: true, resetAt: 11_000 })
    expect(alarms).toEqual([11_000])

    clock = 11_000
    counter.alarm()
    expect(cleared).toBe(0)
    expect(alarms).toEqual([11_000, 16_000])

    clock = 16_000
    counter.alarm()
    expect(cleared).toBe(1)
    expect(counter.windows()).toEqual([])
  })

  it("reports sliding-window capability and allows Cloudflare builds with sliding-window policies", async () => {
    expect(durableObjectRateLimitCapabilities["sliding-window"]).toBe(true)
    expect(durableObjectRateLimitCapabilities["token-bucket"]).toBe(false)

    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-do-sliding-"))
    roots.push(root)
    await writeFile(join(root, "upload.ts"), [
      'import { requireRateLimit } from "@vite-hub/rate-limit"',
      "export async function upload(event) {",
      '  await requireRateLimit(event, "upload", { algorithm: "sliding-window", limit: 5, window: "1m" })',
      "}",
      "",
    ].join("\n"))

    const plugin = hubRateLimit()
    const resolvedConfig = {
      build: { outDir: "dist" },
      command: "build",
      nitro: { preset: "cloudflare-module" },
      plugins: [],
      resolve: { alias: [] },
      root,
    }
    await (plugin.configResolved as (config: unknown) => Promise<void>)(resolvedConfig as never)

    const manifest = JSON.parse(await readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8"))
    expect(manifest).toEqual({
      rateLimits: [{
        capabilities: expect.objectContaining({ "fixed-window": true, "sliding-window": true, "token-bucket": false }),
        driver: "durable-object",
        enforcement: "strict",
        name: "upload",
        rejectedAttempts: "counted",
        scope: "global",
      }],
      schemaVersion: 4,
    })
  })
})
