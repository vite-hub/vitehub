import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { lock } from "proper-lockfile"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import createFsLiteKVDriver from "../src/runtime/fs-lite.ts"
import { createHostedKVStorage } from "../src/runtime/hosted-storage.ts"

vi.mock("proper-lockfile", async (importOriginal) => {
  const original = await importOriginal<typeof import("proper-lockfile")>()
  return { ...original, lock: vi.fn(original.lock) }
})

let base: string
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "vitehub-kv-fs-concurrent-"))
})
afterEach(async () => {
  await rm(base, { force: true, recursive: true })
})

it("answers 300 parallel reads of one key without an error", async () => {
  const storage = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  try {
    await storage.setItem("settings", { theme: "dark" })
    const started = performance.now()
    const results = await Promise.allSettled(Array.from({ length: 300 }, () => storage.getItem("settings")))
    const elapsed = performance.now() - started
    expect(results.filter(result => result.status === "rejected")).toEqual([])
    expect(results.every(result => result.status === "fulfilled" && JSON.stringify(result.value) === "{\"theme\":\"dark\"}")).toBe(true)
    expect(elapsed).toBeLessThan(5_000)
  }
  finally {
    await storage.dispose()
  }
}, 30_000)

it("keeps every increment of 200 parallel calls from two stores on one folder", async () => {
  const first = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  const second = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  try {
    const results = await Promise.all(Array.from({ length: 200 }, (_, index) => (index % 2 ? first : second).incrementItem!("hits", 60)))
    expect(results.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 200 }, (_, index) => index + 1))
  }
  finally {
    await first.dispose()
    await second.dispose()
  }
}, 30_000)

it("fails each waiting operation on its own when one of them throws", async () => {
  const storage = createHostedKVStorage({ store: { base, driver: "fs-lite" } })
  try {
    await storage.setItem("text", "not a number")
    const [counter, read] = await Promise.allSettled([storage.incrementItem!("text", 60), storage.getItem("text")])
    expect(counter).toMatchObject({ status: "rejected" })
    expect(read).toEqual({ status: "fulfilled", value: "not a number" })
  }
  finally {
    await storage.dispose()
  }
})

it("gives each queued clear its own lock hold without splitting adjacent reads", async () => {
  const driver = await createFsLiteKVDriver({ base, driver: "fs-lite" })
  await driver.setItem!("first", "value", {})
  await driver.setItem!("second", "value", {})
  vi.mocked(lock).mockClear()

  const results = await Promise.all([
    driver.getItem("first"),
    driver.getItem("first"),
    driver.getItem("second"),
    driver.clear!("first", {}),
    driver.clear!("second", {}),
    driver.getItem("second"),
  ])

  expect(results).toEqual(["value", "value", "value", undefined, undefined, null])
  expect(lock).toHaveBeenCalledTimes(5)
})

it("gives each concurrent page of 100 keys its own lock hold", async () => {
  const driver = await createFsLiteKVDriver({ base, driver: "fs-lite" })
  const keys = Array.from({ length: 100 }, (_, index) => `item-${index}`)
  try {
    await Promise.all(keys.map(key => writeFile(join(base, `key-${key}`), "value")))
    vi.mocked(lock).mockClear()

    const pages = await Promise.all(Array.from({ length: 8 }, () => driver.listKeys({ limit: 100 })))

    for (const page of pages) expect(page.keys.toSorted()).toEqual(keys.toSorted())
    expect(lock).toHaveBeenCalledTimes(pages.length)
  }
  finally {
    await driver.dispose?.()
  }
})
