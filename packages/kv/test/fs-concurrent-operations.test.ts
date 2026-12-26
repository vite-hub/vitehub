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

it("answers 300 parallel reads of one key without an error", async () => {
  const storage = openFsLite(base)
  await storage.setItem("settings", { theme: "dark" })
  const started = performance.now()
  const results = await Promise.allSettled(Array.from({ length: 300 }, () => storage.getItem("settings")))
  const elapsed = performance.now() - started
  expect(results.filter(result => result.status === "rejected")).toEqual([])
  expect(results.every(result => result.status === "fulfilled" && JSON.stringify(result.value) === "{\"theme\":\"dark\"}")).toBe(true)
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

it("runs live read operations lock-free while keeping each clear in its own lock hold", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("first", "value", { ttl: 60 })
  await driver.setItem!("second", "value", { metadata: { tag: "v1" }, ttl: 60 })
  vi.mocked(lock).mockClear()

  const reads = await Promise.all([
    driver.getItem("first", {}),
    driver.getItemRaw?.("first", {}),
    driver.hasItem("second", {}),
    driver.getMeta?.("second", {}),
    driver.expiryItem?.("second"),
    driver.getItems?.([{ key: "first" }, { key: "second" }]),
  ])
  expect(reads[0]).toBe("value")
  expect(reads[2]).toBe(true)
  expect(typeof reads[4]).toBe("number")
  expect(reads[5]).toEqual([{ key: "first", value: "value" }, { key: "second", value: "value" }])
  expect(lock).not.toHaveBeenCalled()

  await Promise.all([
    driver.clear!("first", {}),
    driver.clear!("second", {}),
  ])
  expect(lock).toHaveBeenCalledTimes(2)
  await expect(driver.getItem("second", {})).resolves.toBeNull()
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
