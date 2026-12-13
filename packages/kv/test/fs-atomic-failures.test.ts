import { promises } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import createFsLiteKVDriver from "../src/runtime/fs-lite.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  const { promises: nativePromises } = await vi.importActual<typeof import("node:fs")>("node:fs")
  return {
    ...actual,
    unlink: (...args: Parameters<typeof actual.unlink>) => nativePromises.unlink(...args),
    writeFile: (...args: Parameters<typeof actual.writeFile>) => nativePromises.writeFile(...args),
  }
})

let base: string
beforeEach(async () => {
  base = await promises.mkdtemp(join(tmpdir(), "vitehub-kv-fs-atomic-"))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await promises.rm(base, { force: true, recursive: true })
})

it("does not publish a hashed claim when writing its key record fails", async () => {
  const driver = await createFsLiteKVDriver({ driver: "fs-lite", base })
  const key = "x".repeat(512)
  const records = join(base, ".unstorage-tmp-vitehub-flat-v1", "keys")
  await promises.writeFile(records, "blocks key record writes")
  await expect(driver.setIfAbsentItem?.(key, "first", 60)).rejects.toMatchObject({ code: "EEXIST" })
  await promises.unlink(records)
  await expect(driver.getItem(key, {})).resolves.toBeNull()
  await expect(driver.setIfAbsentItem?.(key, "retry", 60)).resolves.toBe(true)
  await expect(driver.getKeys("", {})).resolves.toEqual([key])
})

it.each(["getAndDeleteItem", "deleteIfEqualsItem"] as const)("%s rejects a failed unlink and keeps the expiry", async (operation) => {
  const driver = await createFsLiteKVDriver({ driver: "fs-lite", base })
  await driver.setItem?.("ticket", "single-use", { ttl: 10 })
  const failure = Object.assign(new Error("Cannot delete value"), { code: "EACCES" })
  const unlink = promises.unlink
  const spy = vi.spyOn(promises, "unlink").mockImplementation(async (path) => {
    if (path === join(base, "key-ticket")) throw failure
    return unlink(path)
  })

  const remove = () => operation === "getAndDeleteItem"
    ? driver.getAndDeleteItem?.("ticket")
    : driver.deleteIfEqualsItem?.("ticket", "single-use")
  await expect(remove()).rejects.toBe(failure)
  spy.mockRestore()
  await expect(driver.getItem("ticket", {})).resolves.toBe("single-use")
  vi.setSystemTime(Date.now() + 10_000)
  await expect(driver.getItem("ticket", {})).resolves.toBeNull()
})

it.each([true, false])("increment leaves no partial counter after a failed write (live key: %s)", async (live) => {
  const driver = await createFsLiteKVDriver({ driver: "fs-lite", base })
  if (live) await driver.setItem?.("counter", "9", { ttl: 10 })
  const failure = Object.assign(new Error("File too large"), { code: "EFBIG" })
  const writeFile = promises.writeFile
  const spy = vi.spyOn(promises, "writeFile").mockImplementation(async (path, data, options) => {
    if (typeof path === "string" && dirname(path) === base && (basename(path) === "key-counter" || basename(path).startsWith(".unstorage-tmp-"))) {
      await writeFile(path, String(data).slice(0, live ? 1 : 0), options)
      throw failure
    }
    return writeFile(path, data, options)
  })

  await expect(driver.incrementItem?.("counter", 60)).rejects.toBe(failure)
  spy.mockRestore()
  await expect(driver.getItem("counter", {})).resolves.toBe(live ? "9" : null)
  vi.setSystemTime(Date.now() + 10_000)
  await expect(driver.getItem("counter", {})).resolves.toBeNull()
})
