import { rm } from "node:fs/promises"
import { join } from "node:path"

import { lock } from "proper-lockfile"
import { beforeEach, expect, it, vi } from "vitest"

import { openFsLite, openFsLiteDriver, tempDir } from "./fixtures/setup.ts"

vi.mock("proper-lockfile", async (importOriginal) => {
  const original = await importOriginal<typeof import("proper-lockfile")>()
  return { ...original, lock: vi.fn(original.lock) }
})

let base: string
beforeEach(async () => {
  base = await tempDir("vitehub-kv-fs-concurrent-")
})

it("answers 300 parallel reads of one key without an error or folder lock", async () => {
  const storage = openFsLite(base)
  await storage.setItem("settings", { theme: "dark" })
  vi.mocked(lock).mockClear()
  const started = performance.now()
  const results = await Promise.allSettled(Array.from({ length: 300 }, () => storage.getItem("settings")))
  const elapsed = performance.now() - started
  expect(results.filter(result => result.status === "rejected")).toEqual([])
  expect(results.every(result => result.status === "fulfilled" && JSON.stringify(result.value) === "{\"theme\":\"dark\"}")).toBe(true)
  expect(lock).not.toHaveBeenCalled()
  expect(elapsed).toBeLessThan(5_000)
}, 30_000)

it("keeps every increment of 200 parallel calls from two stores on one folder", async () => {
  const first = openFsLite(base)
  const second = openFsLite(base)
  const results = await Promise.all(Array.from({ length: 200 }, (_, index) => (index % 2 ? first : second).incrementItem!("hits", 60)))
  expect(results.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 200 }, (_, index) => index + 1))
}, 30_000)

it("fails each waiting operation on its own when one of them throws", async () => {
  const storage = openFsLite(base)
  await storage.setItem("text", "not a number")
  const [counter, read] = await Promise.allSettled([storage.incrementItem!("text", 60), storage.getItem("text")])
  expect(counter).toMatchObject({ status: "rejected" })
  expect(read).toEqual({ status: "fulfilled", value: "not a number" })
})

it("gives each queued clear its own lock hold without splitting adjacent writes", async () => {
  const driver = await openFsLiteDriver(base)
  vi.mocked(lock).mockClear()

  await Promise.all([
    driver.setItem!("first", "a", {}),
    driver.setItem!("first", "b", {}),
    driver.setItem!("second", "c", {}),
    driver.clear!("first", {}),
    driver.clear!("second", {}),
    driver.setItem!("second", "after", {}),
  ])

  expect(lock).toHaveBeenCalledTimes(5)
  await expect(driver.getItem("first", {})).resolves.toBeNull()
  await expect(driver.getItem("second", {})).resolves.toBe("after")
})

it("never exposes torn values during concurrent setItem and getItem calls", async () => {
  const driver = await openFsLiteDriver(base)
  const payloadA = JSON.stringify({ tag: "A", body: "a".repeat(64 * 1024) })
  const payloadB = JSON.stringify({ tag: "B", body: "b".repeat(64 * 1024) })
  await driver.setItem!("blob", payloadA, {})

  let writing = true
  const writer = (async () => {
    try {
      for (let index = 0; index < 20; index++) {
        await driver.setItem!("blob", index % 2 === 0 ? payloadB : payloadA, {})
      }
    }
    finally {
      writing = false
    }
  })()

  let reads = 0
  const reader = async () => {
    while (writing) {
      const value = await driver.getItem("blob", {})
      expect(value === payloadA || value === payloadB).toBe(true)
      reads++
    }
  }

  await Promise.all([writer, reader(), reader(), reader(), reader()])
  expect(reads).toBeGreaterThan(0)
}, 30_000)

it("keeps setIfAbsentItem strictly atomic across two stores on one folder", async () => {
  const first = openFsLite(base)
  const second = openFsLite(base)
  const claims = await Promise.all(
    Array.from({ length: 40 }, (_, index) => (index % 2 === 0 ? first : second).setIfAbsentItem!("claim", `owner-${index}`, 60)),
  )
  const winners = claims.filter(Boolean)
  expect(winners).toHaveLength(1)
  const winnerIndex = claims.indexOf(true)
  await expect(first.getItem("claim")).resolves.toBe(`owner-${winnerIndex}`)
  await expect(second.getItem("claim")).resolves.toBe(`owner-${winnerIndex}`)
})

it("handles concurrent clear, writes, and lock-free reads without corruption or ENOENT", async () => {
  const driver = await openFsLiteDriver(base)
  const keys = Array.from({ length: 8 }, (_, index) => `item:${index}`)
  await Promise.all(keys.map(key => driver.setItem!(key, JSON.stringify({ key, n: 0 }), { ttl: 60 })))

  const operations: Promise<unknown>[] = []
  for (let round = 0; round < 6; round++) {
    operations.push(Promise.resolve(driver.clear!("item:", {})))
    for (const key of keys) {
      operations.push(Promise.resolve(driver.setItem!(key, JSON.stringify({ key, n: round + 1 }), { ttl: 60 })))
      operations.push((async () => {
        const value = await driver.getItem(key, {})
        if (value !== null) expect(JSON.parse(String(value))).toMatchObject({ key })
      })())
      operations.push((async () => {
        const exists = await driver.hasItem(key, {})
        expect(typeof exists).toBe("boolean")
      })())
      operations.push((async () => {
        const expiry = await driver.expiryItem!(key)
        expect(expiry === undefined || expiry === null || typeof expiry === "number").toBe(true)
      })())
      operations.push((async () => {
        const raw = await driver.getItemRaw!(key, {})
        if (ArrayBuffer.isView(raw)) expect(JSON.parse(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("utf8"))).toMatchObject({ key })
        else if (raw !== null) expect(JSON.parse(String(raw))).toMatchObject({ key })
      })())
      operations.push(Promise.resolve(driver.getMeta!(key, {})))
    }
  }

  const settled = await Promise.allSettled(operations)
  expect(settled.filter(result => result.status === "rejected")).toEqual([])
}, 30_000)

it("returns null, false, and undefined consistently for expired keys under concurrent reads", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("expiring", "stale", { ttl: 0.01 })
  await new Promise(resolve => setTimeout(resolve, 30))

  const [values, raws, metas, exists, expiries] = await Promise.all([
    Promise.all(Array.from({ length: 10 }, () => driver.getItem("expiring", {}))),
    Promise.all(Array.from({ length: 10 }, () => driver.getItemRaw!("expiring", {}))),
    Promise.all(Array.from({ length: 10 }, () => driver.getMeta!("expiring", {}))),
    Promise.all(Array.from({ length: 10 }, () => driver.hasItem("expiring", {}))),
    Promise.all(Array.from({ length: 10 }, () => driver.expiryItem!("expiring"))),
  ])

  expect(values.every(value => value === null)).toBe(true)
  expect(raws.every(value => value === null)).toBe(true)
  expect(metas.every(value => value === null || (typeof value === "object" && Object.values(value).every(entry => entry === undefined)))).toBe(true)
  expect(exists.every(value => value === false)).toBe(true)
  expect(expiries.every(value => value === undefined)).toBe(true)
})

it("never resurrects an expired value when overwritten during concurrent reads", async () => {
  const driver = await openFsLiteDriver(base)
  for (let round = 0; round < 15; round++) {
    const key = `resurrect:${round}`
    await driver.setItem!(key, "expired-value", { ttl: 0.005 })
    await new Promise(resolve => setTimeout(resolve, 15))
    const [, ...reads] = await Promise.all([
      driver.setItem!(key, "fresh-value", { ttl: 60 }),
      ...Array.from({ length: 12 }, () => driver.getItem(key, {})),
    ])
    for (const value of reads) {
      expect(value === null || value === "fresh-value").toBe(true)
    }
    await expect(driver.getItem(key, {})).resolves.toBe("fresh-value")
  }
})

it("reads getMany() and all single-key read methods lock-free on live and missing keys", async () => {
  const storage = openFsLite(base)
  const driver = await openFsLiteDriver(base)
  const keys = Array.from({ length: 24 }, (_, index) => `batch:${index}`)
  await storage.setMany(keys.map((key, index) => ({ key, value: { index } })))
  vi.mocked(lock).mockClear()

  const query = [...keys, "missing", keys[0]!, keys[5]!]
  const result = await storage.getMany(query)
  expect(result).toEqual([
    ...keys.map((_, index) => ({ index })),
    null,
    { index: 0 },
    { index: 5 },
  ])

  await expect(driver.getItem("batch:0", {})).resolves.toBe("{\"index\":0}")
  await expect(driver.getItem("missing", {})).resolves.toBeNull()
  await expect(driver.getItemRaw!("batch:0", {})).resolves.toEqual(Buffer.from("{\"index\":0}"))
  await expect(driver.getItemRaw!("missing", {})).resolves.toBeNull()
  await expect(driver.hasItem("batch:0", {})).resolves.toBe(true)
  await expect(driver.hasItem("missing", {})).resolves.toBe(false)
  await expect(driver.expiryItem!("batch:0")).resolves.toBeNull()
  await expect(driver.expiryItem!("missing")).resolves.toBeUndefined()
  await expect(driver.getMeta!("batch:0", {})).resolves.toMatchObject({ size: expect.any(Number) })

  expect(lock).not.toHaveBeenCalled()
})

it("lists live pages lock-free and batches setItems under one lock hold", async () => {
  const driver = await openFsLiteDriver(base)
  const keys = Array.from({ length: 100 }, (_, index) => `item-${index}`)
  vi.mocked(lock).mockClear()
  await driver.setItems!(keys.map(key => ({ key, value: "value" })), { ttl: 60 })
  expect(lock).toHaveBeenCalledTimes(1)

  vi.mocked(lock).mockClear()
  const pages = await Promise.all(Array.from({ length: 8 }, () => driver.listKeys({ limit: 100 })))

  for (const page of pages) {
    expect(page.keys.toSorted()).toEqual(keys.toSorted())
    expect(page.details?.size).toBe(100)
  }
  expect(lock).not.toHaveBeenCalled()
})

it("acquires the lock only to lazily clean up an expired key on read", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("short", "gone", { ttl: 0.01 })
  await new Promise(resolve => setTimeout(resolve, 25))
  vi.mocked(lock).mockClear()

  await expect(driver.getItem("short", {})).resolves.toBeNull()
  expect(lock).toHaveBeenCalledTimes(1)
  vi.mocked(lock).mockClear()
  await expect(driver.getItem("short", {})).resolves.toBeNull()
  expect(lock).not.toHaveBeenCalled()
})

it("omits a key another reader swept before the listing got the lock", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("short", "gone", { ttl: 0.01 })
  await new Promise(resolve => setTimeout(resolve, 25))
  const original = await vi.importActual<typeof import("proper-lockfile")>("proper-lockfile")
  vi.mocked(lock).mockImplementationOnce(async (file, options) => {
    await rm(join(base, "key-short"))
    await rm(join(base, ".unstorage-tmp-vitehub-flat-v1", "expires"), { recursive: true })
    return original.lock(file, options)
  })
  expect((await driver.listKeys({ limit: 10 })).keys).toEqual([])
})

it("keeps writes ordered behind a parallel clear and never resurrects expired keys during concurrent reads", async () => {
  const driver = await openFsLiteDriver(base)
  const longPad = "x".repeat(300)
  const expiredKeys: string[] = []
  const liveUserKeys: string[] = []
  const otherKeys: string[] = []

  const writes: Array<{ key: string, value: string, options?: Record<string, unknown> }> = []
  for (let index = 0; index < 120; index++) {
    const isLong = index % 15 === 0
    if (index < 20) {
      const key = isLong ? `user:expired:${index}:${longPad}` : `user:expired:${index}`
      expiredKeys.push(key)
      writes.push({ key, value: "stale", options: { ttl: 0.01 } })
    }
    else if (index < 90) {
      const key = isLong ? `user:live:${index}:${longPad}` : `user:live:${index}`
      liveUserKeys.push(key)
      writes.push({ key, value: `live-${index}`, options: index % 3 === 0 ? { ttl: 60, metadata: { index } } : undefined })
    }
    else {
      const key = isLong ? `other:${index}:${longPad}` : `other:${index}`
      otherKeys.push(key)
      writes.push({ key, value: `keep-${index}`, options: { ttl: 60 } })
    }
  }
  await driver.setItems!(writes)
  await new Promise(resolve => setTimeout(resolve, 30))

  const clearPromise = Promise.resolve(driver.clear!("user:", {}))
  const afterWrite = Promise.resolve(driver.setItem!("user:after", "fresh", { ttl: 60 }))
  const concurrentReads = [
    ...expiredKeys.map(async (key) => {
      const value = await driver.getItem(key, {})
      expect(value).toBeNull()
    }),
    ...liveUserKeys.slice(0, 20).map(async (key) => {
      const value = await driver.getItem(key, {})
      expect(value === null || String(value).startsWith("live-")).toBe(true)
    }),
  ]

  const settled = await Promise.allSettled([clearPromise, afterWrite, ...concurrentReads])
  expect(settled.filter(result => result.status === "rejected")).toEqual([])
  await expect(driver.getItem("user:after", {})).resolves.toBe("fresh")
  for (const key of [...expiredKeys, ...liveUserKeys]) {
    await expect(driver.getItem(key, {})).resolves.toBeNull()
  }
  for (const key of otherKeys) {
    await expect(driver.getItem(key, {})).resolves.toMatch(/^keep-/)
  }
}, 30_000)
