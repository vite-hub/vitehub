import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createStorage } from "unstorage"
import type { Driver } from "unstorage"
import memoryDriver from "unstorage/drivers/memory"

import type { Result } from "@vite-hub/runtime"

function expectKVSuccess<TResult>(result: Result<TResult>): TResult {
  const [error, value] = result
  expect(error).toBeUndefined()
  // SAFETY: The preceding assertion verifies the success branch of Result.
  return value as TResult
}

const mountedDrivers: {
  cloudflare?: Record<string, unknown>
  fsLite?: Record<string, unknown>
  upstash?: Record<string, unknown>
} = {}

let cloudflareDriver: Driver | undefined
let fsLiteDriver: Driver | Error | undefined
let upstashEval: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>> | undefined
let upstashGetdel: ReturnType<typeof vi.fn<(key: string) => Promise<unknown>>> | undefined
let upstashScan: ReturnType<typeof vi.fn> | undefined
let upstashSetIfAbsent: ReturnType<typeof vi.fn<(key: string, value: string, ttl?: number) => Promise<boolean>>> | undefined
// SAFETY: Tests install and restore an optional Deno runtime shim on globalThis.
const originalDeno = (globalThis as typeof globalThis & { Deno?: unknown }).Deno

function resetStorage() {
  cloudflareDriver = undefined
  fsLiteDriver = undefined
  delete mountedDrivers.cloudflare
  delete mountedDrivers.fsLite
  delete mountedDrivers.upstash
  upstashEval = undefined
  upstashGetdel = undefined
  upstashScan = undefined
  upstashSetIfAbsent = undefined
}

function createInspectableDriver(name: "upstash") {
  return (options: Record<string, unknown> = {}) => {
    mountedDrivers[name] = options
    return {
      ...memoryDriver(),
      async getAndDeleteItem(key: string) {
        return await upstashGetdel?.(key) ?? null
      },
      async incrementItem(key: string, ttl: number): Promise<number> {
        return Number(await upstashEval?.(key, ttl) ?? 1)
      },
      async setIfAbsentItem(key: string, value: string, ttl?: number) {
        return await upstashSetIfAbsent?.(key, value, ttl) ?? true
      },
    }
  }
}

function createDriverWithoutOptionalMethods(): Driver {
  const data = new Map<string, unknown>()

  // SAFETY: This fixture implements every required Driver method below.
  return {
    name: "minimal",
    options: {},
    async clear(base = "") {
      for (const key of data.keys()) {
        if (key.startsWith(base)) data.delete(key)
      }
    },
    async getItem(key) {
      return data.has(key) ? data.get(key) : null
    },
    async getKeys(base = "") {
      return Array.from(data.keys()).filter(key => key.startsWith(base))
    },
    async hasItem(key) {
      return data.has(key)
    },
    async removeItem(key) {
      data.delete(key)
    },
    async setItem(key, value) {
      data.set(key, value)
    },
  } as Driver
}

function createDenoOpenKvMock() {
  const data = new Map<string, unknown>()
  const close = vi.fn()
  const openKv = vi.fn(async () => ({
    close,
    delete: async ([key]: [string]) => {
      data.delete(key)
    },
    get: async ([key]: [string]) => ({
      // SAFETY: The mock accepts and returns the single-string key shape used by this adapter.
      key: [key] as [string],
      value: data.has(key) ? data.get(key) : null,
      versionstamp: data.has(key) ? "00000000000000010000" : null,
    }),
    list: async function* () {
      for (const [key, value] of data) {
        // SAFETY: Mock data keys are strings and the adapter reads a one-element Deno tuple.
        yield { key: [key] as [string], value }
      }
    },
    set: vi.fn(async ([key]: [string], value: unknown, _options?: { expireIn: number }) => {
      data.set(key, value)
    }),
  }))

  return { close, data, openKv }
}

vi.mock("unstorage/drivers/fs-lite", () => ({
  default: vi.fn((options: Record<string, unknown> = {}) => {
    mountedDrivers.fsLite = options
    if (fsLiteDriver instanceof Error) throw fsLiteDriver
    return fsLiteDriver || memoryDriver()
  }),
}))

vi.mock("@vite-hub/kv/runtime/upstash-driver", () => ({
  default: vi.fn(createInspectableDriver("upstash")),
}))

vi.mock("unstorage/drivers/cloudflare-kv-binding", () => ({
  default: vi.fn((options: Record<string, unknown> = {}) => {
    mountedDrivers.cloudflare = options
    return cloudflareDriver || memoryDriver()
  }),
}))

vi.mock("unstorage/drivers/upstash", () => ({
  default: vi.fn(() => ({
    ...memoryDriver(),
    getInstance: () => ({ eval: upstashEval, getdel: upstashGetdel, scan: upstashScan }),
  })),
}))

describe("kv runtime", () => {
  beforeEach(async () => {
    vi.resetModules()
    resetStorage()
    // SAFETY: Tests install and restore an optional Deno runtime shim on globalThis.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = originalDeno
  })

  afterEach(() => {
    delete process.env.KV_REST_API_URL
    delete process.env.KV_REST_API_TOKEN
    delete process.env.VITEHUB_HOST
    // SAFETY: Tests install and restore an optional Deno runtime shim on globalThis.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = originalDeno
  })

  it("rejects inherited store names", async () => {
    const { createHostedKVStorage } = await import("../src/runtime/hosted-storage.ts")

    expect(() => createHostedKVStorage({ store: { driver: "fs-lite", base: "/tmp" } }, "constructor"))
      .toThrow(expect.objectContaining({ code: "KV_STORE_NOT_FOUND", message: "The KV store \"constructor\" is not configured." }))
  })

  it("returns provider failures as KV results", async () => {
    process.env.VITEHUB_HOST = "local"
    const cause = new Error("provider unavailable")
    // SAFETY: The fixture extends a complete minimal Driver with the optional methods under test.
    fsLiteDriver = {
      ...memoryDriver(),
      async getItem() { throw cause },
    }
    const { kv } = await import("../src/runtime/storage.ts")

    const [error, value] = await kv.get("settings")

    expect(value).toBeUndefined()
    expect(error).toMatchObject({
      cause,
      code: "KV_OPERATION_FAILED",
      docs: "https://vitehub.dev/docs/kv/diagnostics/kv_operation_failed",
      fix: expect.stringContaining("error.cause"),
      why: "kv.get() failed on the \"default\" store.",
    })
  })

  it("returns provider initialization failures as KV results", async () => {
    process.env.VITEHUB_HOST = "local"
    const cause = new Error("provider initialization unavailable")
    fsLiteDriver = cause
    const { kv } = await import("../src/runtime/storage.ts")

    const [error, value] = await kv.get("settings")

    expect(value).toBeUndefined()
    expect(error).toMatchObject({
      cause,
      code: "KV_OPERATION_FAILED",
      docs: "https://vitehub.dev/docs/kv/diagnostics/kv_operation_failed",
      fix: expect.stringContaining("error.cause"),
      why: "kv.get() failed on the \"default\" store.",
    })

    fsLiteDriver = memoryDriver()
    expectKVSuccess(await kv.set("settings", "recovered"))
    expect(expectKVSuccess(await kv.get("settings"))).toBe("recovered")
  })

  it("falls back to hosted env config when the generated config import cannot load", async () => {
    process.env.KV_REST_API_URL = "https://upstash.example.com"
    process.env.KV_REST_API_TOKEN = "upstash-token"

    const { kv } = await import("../src/runtime/storage.ts")
    expectKVSuccess(await kv.set("notes/hello", "world"))

    expect(expectKVSuccess(await kv.get("notes/hello"))).toBe("world")
    expect(mountedDrivers.upstash).toMatchObject({
      driver: "upstash",
      token: "upstash-token",
      url: "https://upstash.example.com",
    })
  })

  it("reads Upstash runtime credentials under either env name", async () => {
    const { resolveRuntimeKVOptions } = await import("../src/runtime/upstash.ts")
    const masked = { store: { base: "app", driver: "upstash" as const, token: "********", url: "********" } }

    expect(resolveRuntimeKVOptions(masked, {
      UPSTASH_REDIS_REST_TOKEN: "upstash-token",
      UPSTASH_REDIS_REST_URL: "https://upstash.example.com",
    })).toEqual({ store: { base: "app", driver: "upstash", token: "upstash-token", url: "https://upstash.example.com" } })
    expect(resolveRuntimeKVOptions(masked, {
      KV_REST_API_TOKEN: "vercel-token",
      KV_REST_API_URL: "https://vercel.example.com",
      UPSTASH_REDIS_REST_TOKEN: "upstash-token",
      UPSTASH_REDIS_REST_URL: "https://upstash.example.com",
    })).toEqual({ store: { base: "app", driver: "upstash", token: "vercel-token", url: "https://vercel.example.com" } })
    expect(resolveRuntimeKVOptions(masked, {
      KV_REST_API_URL: "https://stale.example.com",
      UPSTASH_REDIS_REST_TOKEN: "upstash-token",
      UPSTASH_REDIS_REST_URL: "https://upstash.example.com",
    })).toEqual({ store: { base: "app", driver: "upstash", token: "upstash-token", url: "https://upstash.example.com" } })
    expect(resolveRuntimeKVOptions({ store: { base: "app", driver: "upstash", token: "********", url: "https://configured.example.com" } }, {
      KV_REST_API_TOKEN: "stale-token",
      UPSTASH_REDIS_REST_TOKEN: "upstash-token",
      UPSTASH_REDIS_REST_URL: "https://upstash.example.com",
    })).toEqual({ store: { base: "app", driver: "upstash", token: "upstash-token", url: "https://configured.example.com" } })
    expect(() => resolveRuntimeKVOptions(masked, {
      KV_REST_API_URL: "https://vercel.example.com",
      UPSTASH_REDIS_REST_TOKEN: "upstash-token",
    })).toThrow(
      "Upstash KV needs the runtime environment variable `KV_REST_API_URL` or `UPSTASH_REDIS_REST_URL`.",
    )
    expect(() => resolveRuntimeKVOptions(masked, {})).toThrow(
      "Upstash KV needs the runtime environment variable `KV_REST_API_URL` or `UPSTASH_REDIS_REST_URL`.",
    )
  })

  it("exposes atomic Upstash operations through the KV helper", async () => {
    process.env.KV_REST_API_URL = "https://upstash.example.com"
    process.env.KV_REST_API_TOKEN = "upstash-token"
    upstashGetdel = vi.fn(async () => '{"singleUse":true}')
    upstashEval = vi.fn(async () => 2)
    const { kv } = await import("../src/runtime/storage.ts")

    expect(expectKVSuccess(await kv.getAndDelete<{ singleUse: boolean }>("verification"))).toEqual({ singleUse: true })
    expect(expectKVSuccess(await kv.increment("attempts", 60))).toBe(2)
    expect(upstashGetdel).toHaveBeenCalledWith("verification")
    expect(upstashEval).toHaveBeenCalledWith("attempts", 60)
  })

  it("reads numeric-looking strings back as text with { type: \"text\" }", async () => {
    process.env.KV_REST_API_URL = "https://upstash.example.com"
    process.env.KV_REST_API_TOKEN = "upstash-token"
    upstashGetdel = vi.fn(async () => "123456")
    const { kv } = await import("../src/runtime/storage.ts")

    expectKVSuccess(await kv.set("invite", "123456"))
    expect(expectKVSuccess(await kv.get("invite"))).toBe(123456)
    expect(expectKVSuccess(await kv.get("invite", { type: "text" }))).toBe("123456")
    expect(expectKVSuccess(await kv.get("missing", { type: "text" }))).toBeNull()
    expect(expectKVSuccess(await kv.getAndDelete("code", { type: "text" }))).toBe("123456")
    upstashGetdel.mockResolvedValueOnce('{"singleUse":true}')
    expect(expectKVSuccess(await kv.getAndDelete("verification", { type: "text" }))).toBe('{"singleUse":true}')
    upstashGetdel.mockResolvedValueOnce("null")
    expect(expectKVSuccess(await kv.getAndDelete("null-token", { type: "text" }))).toBe("null")
    upstashGetdel.mockResolvedValueOnce(null)
    expect(expectKVSuccess(await kv.getAndDelete("used", { type: "text" }))).toBeNull()
  })

  it("writes a missing key once through the KV helper", async () => {
    process.env.KV_REST_API_URL = "https://upstash.example.com"
    process.env.KV_REST_API_TOKEN = "upstash-token"
    upstashSetIfAbsent = vi.fn(async () => true)
    const { kv } = await import("../src/runtime/storage.ts")

    expect(expectKVSuccess(await kv.setIfAbsent("uploads/ticket", { user: "a" }, { ttl: 60 }))).toBe(true)
    expect(upstashSetIfAbsent).toHaveBeenCalledWith("uploads:ticket", "{\"user\":\"a\"}", 60)
    upstashSetIfAbsent.mockResolvedValueOnce(false)
    expect(expectKVSuccess(await kv.setIfAbsent("uploads/ticket", 1))).toBe(false)
    expect(upstashSetIfAbsent).toHaveBeenLastCalledWith("uploads:ticket", "1", undefined)
    expectKVSuccess(await kv.setIfAbsent("uploads/ticket", 1, { ttl: "2m" }))
    expect(upstashSetIfAbsent).toHaveBeenLastCalledWith("uploads:ticket", "1", 120)

    expect((await kv.setIfAbsent("uploads/ticket", 1, { ttl: 0 }))[0]).toMatchObject({ code: "KV_INVALID_TTL" })
    expect(upstashSetIfAbsent).toHaveBeenCalledTimes(3)
  })

  it("returns invalid arguments as KV results", async () => {
    process.env.KV_REST_API_URL = "https://upstash.example.com"
    process.env.KV_REST_API_TOKEN = "upstash-token"
    upstashEval = vi.fn(async () => 1)
    const { kv } = await import("../src/runtime/storage.ts")

    const [ttlError, count] = await kv.increment("attempts", 0)
    expect(count).toBeUndefined()
    expect(ttlError).toMatchObject({
      code: "KV_INVALID_TTL",
      docs: "https://vitehub.dev/docs/kv/diagnostics/kv_invalid_ttl",
      fix: expect.any(String),
      why: expect.any(String),
    })
    expect((await kv.list({ limit: 0 }))[0]).toMatchObject({ code: "KV_INVALID_LIMIT" })
    expect(upstashEval).not.toHaveBeenCalled()
  })

  it("rejects a legacy clear argument without deleting any keys", async () => {
    process.env.VITEHUB_HOST = "local"
    fsLiteDriver = createDriverWithoutOptionalMethods()
    const { kv } = await import("../src/runtime/storage.ts")
    expectKVSuccess(await kv.set("drafts:1", true))
    expectKVSuccess(await kv.set("settings:1", true))

    // @ts-expect-error Exercise a legacy JavaScript caller.
    const [error] = await kv.clear("drafts")
    expect(error).toMatchObject({ code: "KV_INVALID_CLEAR_OPTIONS" })
    expect(expectKVSuccess(await kv.get("drafts:1"))).toBe(true)
    expect(expectKVSuccess(await kv.get("settings:1"))).toBe(true)
  })

  it("accepts only a positive ttl as a set() option", async () => {
    process.env.KV_REST_API_URL = "https://upstash.example.com"
    process.env.KV_REST_API_TOKEN = "upstash-token"
    const { kv } = await import("../src/runtime/storage.ts")

    expectKVSuccess(await kv.set("session", "value", { ttl: 60 }))
    expectKVSuccess(await kv.set("session", "value", { ttl: "1h" }))
    for (const ttl of [0, -1, Number.NaN, "0s", "60", "soon"]) expect((await kv.set("session", "value", { ttl: ttl as never }))[0]).toMatchObject({ code: "KV_INVALID_TTL" })
    // SAFETY: A JavaScript caller can pass options that the type rejects.
    const cloudflareOptions = { expirationTtl: 60 } as { ttl?: number }
    expect((await kv.set("session", "value", cloudflareOptions))[0]).toMatchObject({
      code: "KV_INVALID_OPTION",
      why: "kv.set() does not accept the option `expirationTtl`. It accepts only `ttl`.",
    })
    expect((await kv.setIfAbsent("claim", "value", cloudflareOptions))[0]).toMatchObject({ code: "KV_INVALID_OPTION" })
  })

  it("throws config errors instead of returning them", async () => {
    process.env.VITEHUB_HOST = "local"
    const { kv } = await import("../src/runtime/storage.ts")

    await expect(kv.store("missing").get("settings")).rejects.toMatchObject({ code: "KV_STORE_NOT_FOUND" })
  })

  it("maps atomic operations to native Upstash commands", async () => {
    upstashGetdel = vi.fn(async () => '"single-use"')
    upstashEval = vi.fn(async () => 1)
    const { default: createUpstashKVDriver } = await import("../src/runtime/upstash-driver.ts")
    const driver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://upstash.example.com" })

    await expect(driver.getAndDeleteItem?.("verification")).resolves.toBe('"single-use"')
    await expect(driver.incrementItem?.("attempts", 60)).resolves.toBe(1)
    expect(upstashGetdel).toHaveBeenCalledWith("app:verification")
    expect(upstashEval).toHaveBeenCalledWith(expect.stringContaining("redis.call('INCR'"), ["app:attempts"], ["60"])
    const script = String(upstashEval?.mock.calls[0]?.[0])
    expect(script).toContain("redis.call('EXISTS'")
    expect(script).toContain("negative and '9007199254740992' or '9007199254740991'")
    expect(script).toContain("local at_positive_boundary = not negative and digits == boundary")
    expect(script.indexOf("if beyond or at_positive_boundary")).toBeLessThan(script.indexOf("redis.call('INCR'"))
    expect(script).toContain("if existed == 0")
    expect(script).toContain("redis.call('EXPIRE'")
    await expect(driver.incrementItem?.("attempts", 0)).rejects.toMatchObject({ code: "KV_INVALID_TTL" })
    await expect(driver.incrementItem?.("attempts", 1e21)).rejects.toMatchObject({ code: "KV_INVALID_TTL" })
    expect(upstashEval).toHaveBeenCalledOnce()

    upstashEval = vi.fn(async () => Number.MAX_SAFE_INTEGER + 1)
    const unsafeDriver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://upstash.example.com" })
    await expect(unsafeDriver.incrementItem?.("attempts", 60)).rejects.toThrow("safe integer range")
  })

  it("normalizes atomic operation keys like ordinary storage operations", async () => {
    process.env.KV_REST_API_URL = "https://upstash.example.com"
    process.env.KV_REST_API_TOKEN = "upstash-token"
    upstashGetdel = vi.fn(async () => "single-use")
    upstashEval = vi.fn(async () => 1)
    const { kv } = await import("../src/runtime/storage.ts")

    await kv.getAndDelete("token/path")
    await kv.increment("attempt/path", 60)
    expect(upstashGetdel).toHaveBeenCalledWith("token:path")
    expect(upstashEval).toHaveBeenCalledWith("attempt:path", 60)
  })

  it("runs atomic operations on the default local store, and rejects them on Deno KV", async () => {
    process.env.VITEHUB_HOST = "local"
    const { default: createFsLiteDriver } = await vi.importActual<typeof import("unstorage/drivers/fs-lite")>("unstorage/drivers/fs-lite")
    fsLiteDriver = createFsLiteDriver({ base: ".vitehub/data/kv" })
    const { kv } = await import("../src/runtime/storage.ts")
    const id = crypto.randomUUID()

    expect(await kv.increment(`attempts:${id}`, 60)).toEqual([undefined, 1])
    expect(await kv.increment(`attempts:${id}`, 60)).toEqual([undefined, 2])
    expectKVSuccess(await kv.set(`verification:${id}`, { user: "ada" }))
    expect(await kv.getAndDelete(`verification:${id}`)).toEqual([undefined, { user: "ada" }])
    expect(await kv.getAndDelete(`verification:${id}`)).toEqual([undefined, null])
    expect(await kv.deleteIfEquals(`attempts:${id}`, 1)).toEqual([undefined, false])
    expect(await kv.deleteIfEquals(`attempts:${id}`, 2)).toEqual([undefined, true])

    const { createHostedKVStorage } = await import("../src/runtime/hosted-storage.ts")
    const denoStorage = createHostedKVStorage({ store: { driver: "deno-kv" } })
    expect(denoStorage.getAndDeleteItem).toBeUndefined()
    expect(denoStorage.incrementItem).toBeUndefined()
  })

  it("honors explicit hosting before ambient Deno KV detection", async () => {
    process.env.VITEHUB_HOST = "local"
    const { openKv } = createDenoOpenKvMock()
    // SAFETY: This test provides the only Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }

    const { kv } = await import("../src/runtime/storage.ts")
    expectKVSuccess(await kv.set("explicit-host", "fs-lite"))

    expect(expectKVSuccess(await kv.get("explicit-host"))).toBe("fs-lite")
    expect(mountedDrivers.fsLite).toMatchObject({
      base: ".vitehub/data/kv",
      driver: "fs-lite",
    })
    expect(openKv).not.toHaveBeenCalled()
  })

  it("does not make the lazy driver thenable", async () => {
    const { createLazyKVRuntimeDriver } = await import("../src/runtime/driver.ts")
    // SAFETY: The test inspects optional Driver properties that are intentionally outside the lazy driver's declared contract.
    const driver = createLazyKVRuntimeDriver({
      store: {
        binding: "KV",
        driver: "cloudflare",
      },
    })

    const resolved = await Promise.race([
      Promise.resolve(driver).then(value => ({ status: "resolved", value })),
      new Promise(resolve => setTimeout(() => resolve({ status: "timeout" }), 25)),
    ])

    expect(resolved).toEqual({ status: "resolved", value: driver })
    expect(await driver).toBe(driver)
    expect(mountedDrivers.cloudflare).toBeUndefined()
  })

  it("reads one key at a time when the resolved driver lacks getItems", async () => {
    fsLiteDriver = createDriverWithoutOptionalMethods()

    const { createLazyKVRuntimeDriver } = await import("../src/runtime/driver.ts")
    const lazyDriver = createLazyKVRuntimeDriver({
      store: {
        base: ".vitehub/data/kv",
        driver: "fs-lite",
      },
    })
    const lazyStorage = createStorage({ driver: lazyDriver })

    await lazyStorage.setItem("one", "first")
    await lazyStorage.setItem("two", "second")

    await expect(lazyStorage.getItems(["one", "two"])).resolves.toEqual([
      { key: "one", value: "first" },
      { key: "two", value: "second" },
    ])
  })

  it("leaves unsupported optional methods undefined on the lazy proxy", async () => {
    cloudflareDriver = createDriverWithoutOptionalMethods()

    const { createLazyKVRuntimeDriver } = await import("../src/runtime/driver.ts")
    // SAFETY: The test exercises optional Driver methods through their standard unstorage types.
    const driver = createLazyKVRuntimeDriver({
      store: {
        binding: "KV",
        driver: "cloudflare",
      },
    }) as Driver & Record<string, unknown>

    await driver.getItem("missing")

    expect(driver.getItemRaw).toBeUndefined()
    expect(driver.getMeta).toBeUndefined()
    expect(driver.setItemRaw).toBeUndefined()
    expect(driver.removeItems).toBeUndefined()
    expect(driver.getItems).toEqual(expect.any(Function))
    expect(driver.setItems).toEqual(expect.any(Function))
    expect(driver.watch).toBeUndefined()
  })

  it("exposes optional methods supported by the configured driver", async () => {
    const metadata = {
      mtime: new Date("2026-01-01T00:00:00.000Z"),
      size: 5,
    }
    // SAFETY: The fixture extends a complete minimal Driver with the optional methods under test.
    fsLiteDriver = {
      ...createDriverWithoutOptionalMethods(),
      getItemRaw: vi.fn(async () => Buffer.from("hello")),
      getMeta: vi.fn(async () => metadata),
      setItemRaw: vi.fn(async () => {}),
    } as Driver

    const { createLazyKVRuntimeDriver } = await import("../src/runtime/driver.ts")
    // SAFETY: The test inspects optional Driver properties that are intentionally outside the lazy driver's declared contract.
    const driver = createLazyKVRuntimeDriver({
      store: {
        base: ".vitehub/data/kv",
        driver: "fs-lite",
      },
    }) as Driver & Record<string, unknown>

    expect(driver.getItemRaw).toEqual(expect.any(Function))
    expect(driver.getMeta).toEqual(expect.any(Function))
    expect(driver.setItemRaw).toEqual(expect.any(Function))
    expect(driver.getItems).toEqual(expect.any(Function))
    expect(driver.watch).toBeUndefined()

    await expect(driver.getItemRaw?.("greeting", {})).resolves.toEqual(Buffer.from("hello"))
    await expect(driver.getMeta?.("greeting", {})).resolves.toBe(metadata)
    await expect(driver.setItemRaw?.("greeting", Buffer.from("hello"), {})).resolves.toBeUndefined()
  })

  it("reads a stored Deno undefined as null, as kv.get() documents for no value", async () => {
    const { data, openKv } = createDenoOpenKvMock()
    data.set("native-undefined", undefined)
    // SAFETY: This test provides the only Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }
    const { createHostedKVStorage } = await import("../src/runtime/hosted-storage.ts")
    const storage = createHostedKVStorage({ store: { driver: "deno-kv" } })
    expect(await storage.hasItem("native-undefined")).toBe(true)
    expect(await storage.getItem("native-undefined")).toBeNull()
    expect(await storage.getItem("missing")).toBeNull()
  })

  it("rejects empty keys and dot segments before they reach the provider", async () => {
    const { data, openKv } = createDenoOpenKvMock()
    // SAFETY: This test provides the only Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }
    process.env.VITEHUB_HOST = "deno"
    const { kv } = await import("../src/runtime/storage.ts")
    for (const key of ["", ":", "/", "a/../b", "./a"]) {
      const [error] = await kv.set(key, "empty key")
      expect(error).toMatchObject({ code: "KV_INVALID_KEY", message: expect.stringContaining(JSON.stringify(key)), fix: expect.stringContaining("users:alice") })
      for (const [keyError] of [await kv.get(key), await kv.has(key), await kv.delete(key), await kv.getMany(["ok", key]), await kv.setMany([{ key, value: 1 }]), await kv.setIfAbsent(key, 1), await kv.increment(key, 60), await kv.getAndDelete(key), await kv.deleteIfEquals(key, 1), await kv.lock(key, { ttl: 60 }).acquire()]) {
        expect(keyError).toMatchObject({ code: "KV_INVALID_KEY" })
      }
    }
    expect(data.size).toBe(0)
  })

  it("loads Deno KV through the lazy KV Store driver", async () => {
    const { openKv } = createDenoOpenKvMock()
    // SAFETY: This test provides the only Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }

    const { createLazyKVRuntimeDriver } = await import("../src/runtime/driver.ts")
    const lazyStorage = createStorage({
      driver: createLazyKVRuntimeDriver({
        store: {
          driver: "deno-kv",
        },
      }),
    })

    await lazyStorage.setItem("lazy:one", "ok")

    expect(await lazyStorage.getItem("lazy:one")).toBe("ok")
    expect(openKv).toHaveBeenCalledWith(undefined)
  })

  it("maps the KV Store surface onto native Deno KV without exposing queue or watch handles", async () => {
    const { close, data, openKv } = createDenoOpenKvMock()
    // SAFETY: This test provides the only Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }

    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")
    // SAFETY: The adapter implements Driver and the record intersection permits checks for deliberately omitted Deno APIs.
    const driver = createDenoKVDriver({ driver: "deno-kv", path: ":memory:" }) as Driver & Record<string, unknown>
    const storage = createStorage({ driver })

    await storage.setItem("users:42:profile", { name: "Ada" })
    await storage.setItem("users:42:prefs", { theme: "system" })
    await storage.setItem("users:7:profile", { name: "Grace" })
    data.set("nullable", null)

    expect(await storage.getItem("users:42:profile")).toEqual({ name: "Ada" })
    expect(await storage.hasItem("users:42:prefs")).toBe(true)
    expect(await driver.getItem("nullable")).toBeNull()
    expect(await driver.hasItem?.("nullable", {})).toBe(true)
    expect(await storage.getKeys("users:42:")).toEqual(["users:42:prefs", "users:42:profile"])
    expect(driver.enqueue).toBeUndefined()
    expect(driver.listenQueue).toBeUndefined()
    expect(driver.watch).toBeUndefined()

    await driver.clear?.("users:42:", {})

    expect(await storage.hasItem("users:42:profile")).toBe(false)
    expect(await storage.hasItem("users:7:profile")).toBe(true)

    await driver.dispose?.()
    expect(openKv).toHaveBeenCalledWith(":memory:")
    expect(close).toHaveBeenCalledOnce()
  })

  it("passes write TTLs to Deno KV in milliseconds", async () => {
    const { openKv } = createDenoOpenKvMock()
    // SAFETY: This test provides the Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }
    const { createHostedKVStorage } = await import("../src/runtime/hosted-storage.ts")
    const storage = createHostedKVStorage({ store: { driver: "deno-kv" } })

    await storage.setItem("temporary", "value", { ttl: 1.5 })
    await storage.setItem("persistent", "value")

    const native = await openKv.mock.results[0]!.value
    expect(native.set).toHaveBeenNthCalledWith(1, ["temporary"], "value", { expireIn: 1500 })
    expect(native.set).toHaveBeenNthCalledWith(2, ["persistent"], "value", undefined)
  })

  it.each([0, -1])("keeps Deno KV writes persistent for non-positive TTL %s", async (ttl) => {
    const { openKv } = createDenoOpenKvMock()
    // SAFETY: This test provides the Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }
    const { createHostedKVStorage } = await import("../src/runtime/hosted-storage.ts")
    const storage = createHostedKVStorage({ store: { driver: "deno-kv" } })

    await storage.setItem("persistent", "value", { ttl })

    const native = await openKv.mock.results[0]!.value
    expect(native.set).toHaveBeenCalledWith(["persistent"], "value", undefined)
  })

  it("normalizes fractional and non-finite Deno TTLs", async () => {
    const { openKv } = createDenoOpenKvMock()
    // SAFETY: This test provides the Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }
    const { createHostedKVStorage } = await import("../src/runtime/hosted-storage.ts")
    const storage = createHostedKVStorage({ store: { driver: "deno-kv" } })

    await storage.setItem("short", "value", { ttl: 0.0001 })
    await storage.setItem("infinite", "value", { ttl: Number.POSITIVE_INFINITY })
    await storage.setItem("overflow", "value", { ttl: Number.MAX_VALUE })
    await storage.setItem("unsafe", "value", { ttl: Number.MAX_SAFE_INTEGER })
    await storage.setItem("long-lived", "value", { ttl: 8_000_000_000_001 })
    await storage.setItem("unsafe-milliseconds", "value", { ttl: Number.MAX_SAFE_INTEGER / 999 })

    const native = await openKv.mock.results[0]!.value
    expect(native.set).toHaveBeenNthCalledWith(1, ["short"], "value", { expireIn: 1 })
    expect(native.set).toHaveBeenNthCalledWith(2, ["infinite"], "value", undefined)
    expect(native.set).toHaveBeenNthCalledWith(3, ["overflow"], "value", undefined)
    expect(native.set).toHaveBeenNthCalledWith(4, ["unsafe"], "value", undefined)
    expect(native.set).toHaveBeenNthCalledWith(5, ["long-lived"], "value", { expireIn: 8_000_000_000_001_000 })
    expect(native.set).toHaveBeenNthCalledWith(6, ["unsafe-milliseconds"], "value", undefined)
  })

  it("retries a failed Deno connection and shares concurrent opens", async () => {
    const { openKv } = createDenoOpenKvMock()
    openKv.mockRejectedValueOnce(new Error("temporarily unavailable"))
    // SAFETY: This test provides the Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = { openKv }
    const { createHostedKVStorage } = await import("../src/runtime/hosted-storage.ts")
    const storage = createHostedKVStorage({ store: { driver: "deno-kv" } })

    const failed = await Promise.allSettled([storage.getItem("one"), storage.getItem("two")])
    expect(failed.map(result => result.status)).toEqual(["rejected", "rejected"])
    expect(openKv).toHaveBeenCalledOnce()

    await expect(Promise.all([storage.getItem("one"), storage.getItem("two")])).resolves.toEqual([null, null])
    expect(openKv).toHaveBeenCalledTimes(2)
  })

  it("bounds and resumes fs-lite listing", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-kv-list-"))
    try {
      await mkdir(join(root, "a"))
      await writeFile(join(root, "a", "x"), "x")
      await writeFile(join(root, "a0"), "a0")
      const { default: createFsLiteKVDriver } = await import("../src/runtime/fs-lite.ts")
      const driver = await createFsLiteKVDriver({ base: root, driver: "fs-lite" })

      const first = await driver.listKeys({ limit: 1, prefix: "a" })
      const second = await driver.listKeys({ cursor: first.cursor, limit: 1, prefix: "" })
      const third = await driver.listKeys({ cursor: second.cursor, limit: 1, prefix: "" })

      expect(first).toMatchObject({ cursor: expect.any(String) })
      expect([...first.keys, ...second.keys, ...third.keys]).toEqual(expect.arrayContaining(["a0", "a:x"]))
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("stops reading a flat fs-lite directory when the page is full", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-kv-flat-"))
    try {
      await Promise.all(Array.from({ length: 500 }, (_, index) => writeFile(join(root, `key-${index}`), "value")))
      const { default: createFsLiteKVDriver } = await import("../src/runtime/fs-lite.ts")
      const driver = await createFsLiteKVDriver({ base: root, driver: "fs-lite" })

      await expect(driver.listKeys({ limit: 2 })).resolves.toMatchObject({
        keys: [expect.any(String), expect.any(String)],
        cursor: expect.any(String),
      })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("releases the oldest abandoned fs-lite listing when continuation capacity is full", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-kv-continuations-"))
    try {
      await writeFile(join(root, "one"), "one")
      await writeFile(join(root, "two"), "two")
      const { default: createFsLiteKVDriver } = await import("../src/runtime/fs-lite.ts")
      const driver = await createFsLiteKVDriver({ base: root, driver: "fs-lite" })
      const cursors: string[] = []
      for (let index = 0; index < 33; index += 1) {
        const page = await driver.listKeys({ limit: 1 })
        if (page.cursor) cursors.push(page.cursor)
      }

      await expect(driver.listKeys({ cursor: cursors[0], limit: 1 })).rejects.toMatchObject({ code: "KV_INVALID_CURSOR", why: "The list cursor has expired." })
      await expect(driver.listKeys({ cursor: cursors.at(-1), limit: 1 })).resolves.toMatchObject({ keys: [expect.any(String)] })
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("treats a missing fs-lite directory as an empty store", async () => {
    const root = join(tmpdir(), `vitehub-kv-missing-${crypto.randomUUID()}`)
    const { default: createFsLiteKVDriver } = await import("../src/runtime/fs-lite.ts")
    const driver = await createFsLiteKVDriver({ base: root, driver: "fs-lite" })

    await expect(driver.listKeys({ limit: 10 })).resolves.toEqual({ keys: [] })
  })

  it("resumes fs-lite listing across canonically equivalent Unicode names", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-kv-unicode-"))
    try {
      await writeFile(join(root, "e\u0301"), "decomposed")
      await writeFile(join(root, "é"), "composed")
      const { default: createFsLiteKVDriver } = await import("../src/runtime/fs-lite.ts")
      const driver = await createFsLiteKVDriver({ base: root, driver: "fs-lite" })

      const first = await driver.listKeys({ limit: 1 })
      const second = await driver.listKeys({ cursor: first.cursor, limit: 1 })

      expect([...first.keys, ...second.keys]).toHaveLength(2)
      expect([...first.keys, ...second.keys]).toEqual(expect.arrayContaining(["e\u0301", "é"]))
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("resumes fs-lite listing after the cursor file is deleted", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-kv-deleted-cursor-"))
    try {
      await writeFile(join(root, "a"), "a")
      await writeFile(join(root, "b"), "b")
      await writeFile(join(root, "c"), "c")
      const { default: createFsLiteKVDriver } = await import("../src/runtime/fs-lite.ts")
      const driver = await createFsLiteKVDriver({ base: root, driver: "fs-lite" })

      const first = await driver.listKeys({ limit: 1 })
      const remaining = ["a", "b", "c"].filter(key => key !== first.keys[0])
      await rm(join(root, `key-${first.keys[0]!}`), { force: true })
      const second = await driver.listKeys({ cursor: first.cursor, limit: 2 })
      const third = second.cursor
        ? await driver.listKeys({ cursor: second.cursor, limit: 2 })
        : { keys: [] }

      expect([...second.keys, ...third.keys]).toEqual(expect.arrayContaining(remaining))
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it("uses one bounded Upstash scan with a literal prefix", async () => {
    upstashScan = vi.fn(async () => ["7", ["app:user:*literal"]])
    const { default: createUpstashKVDriver } = await import("../src/runtime/upstash-driver.ts")
    const driver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://example.com" })

    await expect(driver.listKeys({ limit: 2, prefix: "user:*?[\\" })).resolves.toMatchObject({
      keys: ["user:*literal"],
      cursor: expect.any(String),
    })
    expect(upstashScan).toHaveBeenCalledOnce()
    expect(upstashScan).toHaveBeenCalledWith("0", { count: 2, match: "app:user:\\*\\?\\[\\\\*" })
  })

  it("carries oversized Upstash scan replies in the cursor", async () => {
    upstashScan = vi.fn(async () => ["0", ["app:c", "app:a", "app:b"]])
    const { default: createUpstashKVDriver } = await import("../src/runtime/upstash-driver.ts")
    const driver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://example.com" })

    const first = await driver.listKeys({ limit: 2 })
    const second = await driver.listKeys({ cursor: first.cursor, limit: 2 })

    expect(first).toMatchObject({ keys: ["a", "b"], cursor: expect.any(String) })
    expect(second).toEqual({ keys: ["c"] })
    expect(upstashScan).toHaveBeenCalledOnce()
  })

  it("keeps ordinary Upstash scan cursors portable across driver instances", async () => {
    upstashScan = vi.fn()
      .mockResolvedValueOnce([7, ["app:one", "app:one"]])
      .mockResolvedValueOnce([0, ["app:one", "app:two"]])
    const { default: createUpstashKVDriver } = await import("../src/runtime/upstash-driver.ts")
    const firstDriver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://example.com" })

    const first = await firstDriver.listKeys({ limit: 2 })
    const secondDriver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://example.com" })
    const second = await secondDriver.listKeys({ cursor: first.cursor, limit: 2 })

    expect(first).toMatchObject({ keys: ["one"], cursor: expect.any(String) })
    expect(second).toEqual({ keys: ["one", "two"] })
    expect(upstashScan).toHaveBeenNthCalledWith(2, "7", { count: 2, match: "app:*" })
  })

  it("rejects an Upstash scan cursor that does not advance", async () => {
    upstashScan = vi.fn(async () => ["7", ["one"]])
    const { default: createUpstashKVDriver } = await import("../src/runtime/upstash-driver.ts")
    const driver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://example.com" })

    const first = await driver.listKeys({ limit: 1 })
    await expect(driver.listKeys({ cursor: first.cursor, limit: 1 })).rejects.toThrow("repeated pagination cursor")
    expect(upstashScan).toHaveBeenCalledTimes(2)
  })

  it("does not replay an oversized Upstash scan to resume overflow", async () => {
    upstashScan = vi.fn()
      .mockResolvedValueOnce(["7", ["app:a", "app:b", "app:c"]])
      .mockResolvedValueOnce(["0", ["app:changed"]])
    const { default: createUpstashKVDriver } = await import("../src/runtime/upstash-driver.ts")
    const driver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://example.com" })

    const first = await driver.listKeys({ limit: 2 })
    await expect(driver.listKeys({ cursor: first.cursor, limit: 2 })).resolves.toEqual({
      keys: ["c"],
      cursor: expect.any(String),
    })
    expect(upstashScan).toHaveBeenCalledOnce()
  })

  it("rejects a malformed Upstash cursor", async () => {
    const { default: createUpstashKVDriver } = await import("../src/runtime/upstash-driver.ts")
    const driver = createUpstashKVDriver({ base: "app", driver: "upstash", token: "token", url: "https://example.com" })
    await expect(driver.listKeys({ cursor: "malformed", limit: 1 })).rejects.toMatchObject({
      code: "KV_INVALID_CURSOR",
      why: "The list cursor is invalid or exceeds the maximum size.",
    })
  })

  it("bounds selective Deno KV pages and resumes from the provider cursor", async () => {
    const list = vi.fn((_selector: unknown, options: { cursor?: string; limit?: number } = {}) => {
      const iterator = (async function* () {
        if (!options.cursor) {
          yield { key: ["match-0", "part"], value: null }
        }
        else {
          for (const key of ["match-1", "match-2", "match-3"].slice(0, options.limit)) {
            yield { key: [key], value: null }
          }
        }
      })()
      return Object.assign(iterator, { cursor: options.cursor ? "deno-after" : "deno-next" })
    })
    // SAFETY: This test provides the only Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = {
      openKv: async () => ({
        delete: vi.fn(),
        get: vi.fn(),
        list,
        set: vi.fn(),
      }),
    }
    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")
    const driver = createDenoKVDriver()

    const first = await driver.listKeys({ limit: 2, prefix: "match" })
    expect(first).toMatchObject({ keys: [], cursor: expect.any(String) })
    await expect(driver.listKeys({ cursor: first.cursor, limit: 2, prefix: "match" })).resolves.toEqual({
      keys: ["match-1", "match-2"],
      cursor: expect.any(String),
    })
    expect(list).toHaveBeenNthCalledWith(1, { prefix: [], start: ["match"] }, { cursor: undefined, limit: 2 })
    expect(list).toHaveBeenNthCalledWith(2, { prefix: [] }, { cursor: "deno-next", limit: 2 })
    expect(list).toHaveBeenCalledTimes(2)
  })

  it("keeps Deno KV cursor history when a continuation changes prefix", async () => {
    const list = vi.fn((_selector: { prefix: [] }, options: { cursor?: string; limit?: number } = {}) => {
      const iterator = (async function* () { yield { key: ["match"], value: null } })()
      return Object.assign(iterator, { cursor: options.cursor || "deno-next" })
    })
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = {
      openKv: async () => ({ delete: vi.fn(), get: vi.fn(), list, set: vi.fn() }),
    }
    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")
    const driver = createDenoKVDriver()

    const first = await driver.listKeys({ limit: 1, prefix: "match" })
    await expect(driver.listKeys({ cursor: first.cursor, limit: 1, prefix: "" })).rejects.toThrow("repeated pagination cursor")
  })

  it("keeps Deno KV continuation cursors portable across driver instances", async () => {
    const list = vi.fn((_selector: { prefix: [] }, options: { cursor?: string; limit?: number } = {}) => {
      const iterator = (async function* () { yield { key: ["match"], value: null } })()
      return Object.assign(iterator, { cursor: options.cursor ? undefined : "deno-next" })
    })
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = {
      openKv: async () => ({ delete: vi.fn(), get: vi.fn(), list, set: vi.fn() }),
    }
    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")
    const firstDriver = createDenoKVDriver()
    const first = await firstDriver.listKeys({ limit: 1 })
    const secondDriver = createDenoKVDriver()

    await expect(secondDriver.listKeys({ cursor: first.cursor, limit: 1 })).resolves.toEqual({ keys: ["match"] })
    expect(list).toHaveBeenNthCalledWith(2, { prefix: [] }, { cursor: "deno-next", limit: 1 })
  })

  it("rejects a Deno KV list cursor that does not advance", async () => {
    const list = vi.fn((_selector: { prefix: [] }, options: { cursor?: string; limit?: number } = {}) => {
      const iterator = (async function* () {
        yield { key: ["match"], value: null }
      })()
      return Object.assign(iterator, { cursor: options.cursor || "deno-next" })
    })
    // SAFETY: This test provides the only Deno API used by the runtime adapter.
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = {
      openKv: async () => ({
        delete: vi.fn(),
        get: vi.fn(),
        list,
        set: vi.fn(),
      }),
    }
    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")
    const driver = createDenoKVDriver()

    const first = await driver.listKeys({ limit: 1 })
    await expect(driver.listKeys({ cursor: first.cursor, limit: 1 })).rejects.toThrow("repeated pagination cursor")
    expect(list).toHaveBeenCalledTimes(2)
  })


  it("rejects a Deno provider cursor echoed on a raw-cursor resume", async () => {
    const list = vi.fn((_selector: { prefix: [] }, options: { cursor?: string; limit?: number } = {}) => {
      const iterator = (async function* () { yield { key: ["match"], value: null } })()
      return Object.assign(iterator, { cursor: options.cursor })
    })
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = {
      openKv: async () => ({ delete: vi.fn(), get: vi.fn(), list, set: vi.fn() }),
    }
    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")

    await expect(createDenoKVDriver().listKeys({ cursor: "vhc:provider-cursor", limit: 1 })).rejects.toThrow("repeated pagination cursor")
    expect(list).toHaveBeenCalledWith({ prefix: [] }, { cursor: "vhc:provider-cursor", limit: 1 })
  })

  it("rejects a prior Deno provider cursor after resuming on another instance", async () => {
    const list = vi.fn((_selector: { prefix: [] }, options: { cursor?: string; limit?: number } = {}) => {
      const iterator = (async function* () { yield { key: ["match"], value: null } })()
      return Object.assign(iterator, { cursor: options.cursor === "first" ? "second" : "first" })
    })
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = {
      openKv: async () => ({ delete: vi.fn(), get: vi.fn(), list, set: vi.fn() }),
    }
    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")
    const firstDriver = createDenoKVDriver()
    const first = await firstDriver.listKeys({ limit: 1 })
    const second = await firstDriver.listKeys({ cursor: first.cursor, limit: 1 })

    await expect(createDenoKVDriver().listKeys({ cursor: second.cursor, limit: 1 })).rejects.toThrow("repeated pagination cursor")
    expect(list).toHaveBeenNthCalledWith(3, { prefix: [] }, { cursor: "second", limit: 1 })
  })

  it("pages a Deno listing past 1,024 pages and still rejects a recent repeated cursor", async () => {
    let returnedCursor: string | undefined
    let page = 0
    const list = vi.fn(() => {
      const iterator = (async function* () { yield { key: [`key-${page}`], value: null } })()
      return Object.assign(iterator, { cursor: returnedCursor ?? (page < 1_100 ? String(++page) : "") })
    })
    ;(globalThis as typeof globalThis & { Deno?: unknown }).Deno = {
      openKv: async () => ({ delete: vi.fn(), get: vi.fn(), list, set: vi.fn() }),
    }
    const { default: createDenoKVDriver } = await import("../src/runtime/deno-kv.ts")
    const driver = createDenoKVDriver()
    let pages = 0
    let cursor: string | undefined
    do {
      cursor = (await driver.listKeys({ cursor, limit: 1 })).cursor
      pages++
    } while (cursor)
    expect(pages).toBe(1_101)

    page = 0
    const first = await driver.listKeys({ limit: 1 })
    returnedCursor = "1"
    await expect(driver.listKeys({ cursor: first.cursor, limit: 1 })).rejects.toThrow("repeated pagination cursor")
  })
})
