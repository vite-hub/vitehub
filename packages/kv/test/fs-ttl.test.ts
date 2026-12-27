import { readdir } from "node:fs/promises"

import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest"

import { kvWriteOptions } from "../src/errors.ts"
import createCloudflareKVLocalDriver from "../src/runtime/cloudflare-kv-local.ts"
import { deferred, openFsLite, openFsLiteDriver, tempDir } from "./fixtures/setup.ts"

const interruption = vi.hoisted(() => ({ remove: undefined as (() => Promise<void>) | undefined }))
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (String(args[0]).endsWith("/key-lock")) await interruption.remove?.()
      return actual.rm(...args)
    },
  }
})

let base: string
const openStorage = () => openFsLite(base)

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 10, 13), toFake: ["Date"] })
  base = await tempDir("vitehub-kv-fs-ttl-")
})
afterEach(() => {
  interruption.remove = undefined
  vi.useRealTimers()
})

it.each([
  ["2007ms", 2007],
  ["2007.1ms", 2008],
  ["0.1ms", 1],
] as const)("expires %s at the first whole millisecond", async (ttl, milliseconds) => {
  const storage = openStorage()
  await storage.setItem("key", "value", kvWriteOptions("set", { ttl }))
  vi.advanceTimersByTime(milliseconds - 1)
  await expect(storage.hasItem("key")).resolves.toBe(true)
  vi.advanceTimersByTime(1)
  await expect(storage.hasItem("key")).resolves.toBe(false)
})

it("expires a key after its ttl in every read", async () => {
  const storage = openStorage()
  await storage.setItem("otp:ada", "code-123456", { ttl: 1 })
  await storage.setItem("keep", "yes")
  vi.advanceTimersByTime(999)
  await expect(storage.getItem("otp:ada")).resolves.toBe("code-123456")
  await expect(storage.hasItem("otp:ada")).resolves.toBe(true)

  vi.advanceTimersByTime(501)
  await expect(storage.getItem("otp:ada")).resolves.toBeNull()
  await expect(storage.hasItem("otp:ada")).resolves.toBe(false)
  await expect(storage.getKeys()).resolves.toEqual(["keep"])
  await expect(storage.listKeys({ limit: 10 })).resolves.toEqual({ keys: ["keep"] })
  await expect(storage.getItem("keep")).resolves.toBe("yes")
  expect((await readdir(base)).filter(name => name.startsWith("key-"))).toEqual(["key-keep"])
})

it("removes the expiry when a later write sets no ttl, and replaces it when the write sets one", async () => {
  const storage = openStorage()
  await storage.setItem("session", "a", { ttl: 1 })
  await storage.setItem("session", "b")
  vi.advanceTimersByTime(5_000)
  await expect(storage.getItem("session")).resolves.toBe("b")

  await storage.setItem("session", "c", { ttl: 10 })
  vi.advanceTimersByTime(5_000)
  await storage.setItem("session", "d", { ttl: 1 })
  vi.advanceTimersByTime(1_001)
  await expect(storage.hasItem("session")).resolves.toBe(false)

  await storage.setItem("deleted", "x", { ttl: 1 })
  await storage.removeItem("deleted")
  await storage.setItem("deleted", "y")
  vi.advanceTimersByTime(5_000)
  await expect(storage.getItem("deleted")).resolves.toBe("y")
})

it("lets setIfAbsent claim an expired key and expire its own claim", async () => {
  const storage = openStorage()
  await expect(storage.setIfAbsentItem!("lock", "first", 1)).resolves.toBe(true)
  await expect(storage.setIfAbsentItem!("lock", "second", 1)).resolves.toBe(false)
  vi.advanceTimersByTime(1_001)
  await expect(storage.setIfAbsentItem!("lock", "third")).resolves.toBe(true)
  await expect(storage.getItem("lock")).resolves.toBe("third")
  vi.advanceTimersByTime(60_000)
  await expect(storage.getItem("lock")).resolves.toBe("third")
})

it("lets exactly one of many concurrent calls claim an expired key", async () => {
  const storage = openStorage()
  await storage.setItem("lock", "old", { ttl: 1 })
  vi.setSystemTime(Date.now() + 1_000)

  const results = await Promise.all(Array.from({ length: 10 }, (_, index) => storage.setIfAbsentItem!("lock", `owner-${index}`, 30)))
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(await storage.getItem("lock")).toBe(`owner-${results.indexOf(true)}`)
})

it("removes the expiry files with the key and with clear()", async () => {
  const storage = openStorage()
  await storage.setItem("a", 1, { ttl: 60 })
  await storage.removeItem("a")
  await storage.setItem("a", 2)
  expect(await storage.getItem("a")).toBe(2)

  await storage.setItem("b", 1, { ttl: 60 })
  await storage.clear()
  expect((await readdir(base)).filter(name => name.startsWith("key-"))).toEqual([])
  await storage.setItem("b", 2)
  vi.setSystemTime(Date.now() + 3_600_000)
  expect(await storage.getItem("b")).toBe(2)
})

it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, "60"])("rejects ttl %s like the other drivers", async (ttl) => {
  const storage = openStorage()
  await expect(storage.setItem("key", "value", { ttl })).rejects.toMatchObject({ code: "KV_INVALID_TTL" })
  await expect(storage.hasItem("key")).resolves.toBe(false)
})

it("expires keys in the Cloudflare KV fallback of vite dev", async () => {
  const driver = createCloudflareKVLocalDriver({ binding: "KV", driver: "cloudflare", localBase: base })
  onTestFinished(() => driver.dispose?.())
  await driver.setItem?.("ttl", "\"a\"", { ttl: 60 })
  await driver.setItem?.("fractional", "d", kvWriteOptions("set", { expiresAt: new Date(Date.now() + 60_500) }))
  await expect(driver.expiryItem?.("fractional")).resolves.toBe(Date.now() + 61_000)
  await driver.setItem?.("relative", "\"b\"", { expirationTtl: 120 })
  await driver.setItem?.("absolute", "\"c\"", { expiration: Math.floor(Date.now() / 1000) + 180 })
  vi.advanceTimersByTime(60_001)
  await expect(driver.getKeys("", {})).resolves.toEqual(expect.arrayContaining(["relative", "absolute"]))
  await expect(driver.hasItem("ttl", {})).resolves.toBe(false)
  vi.advanceTimersByTime(60_000)
  await expect(driver.hasItem("relative", {})).resolves.toBe(false)
  await expect(driver.hasItem("absolute", {})).resolves.toBe(true)
  vi.advanceTimersByTime(60_000)
  await expect(driver.listKeys({ limit: 10 })).resolves.toEqual({ keys: [] })
})

it("serializes expired cleanup with another driver's claim", async () => {
  const first = await openFsLiteDriver(base)
  const second = await openFsLiteDriver(base)
  const gate = deferred()
  const reached = deferred()
  onTestFinished(() => gate.resolve())

  await first.setIfAbsentItem!("lock", "old", 1)
  vi.advanceTimersByTime(1_001)
  interruption.remove = async () => {
    interruption.remove = undefined
    reached.resolve()
    await gate.promise
  }
  const claimA = first.setIfAbsentItem!("lock", "owner-a")
  await reached.promise
  const claimB = second.setIfAbsentItem!("lock", "owner-b")
  await Promise.race([claimB, new Promise(resolve => setTimeout(resolve, 100))])
  gate.resolve()
  expect(await Promise.all([claimA, claimB])).toEqual([true, false])
  await expect(first.getItem("lock", {})).resolves.toBe("owner-a")
})

it("preserves unrelated expiry when clearing a prefix", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("remove:a", "a", { ttl: 1 })
  await driver.setItem!("keep:b", "b", { ttl: 1 })
  await driver.clear!("remove:", {})
  vi.advanceTimersByTime(1_001)
  await expect(driver.hasItem("keep:b", {})).resolves.toBe(false)
})
