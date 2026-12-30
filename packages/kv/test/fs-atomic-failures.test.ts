import { promises } from "node:fs"
import { readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { openFsLite, openFsLiteDriver, tempDir } from "./fixtures/setup.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  const { promises: nativePromises } = await vi.importActual<typeof import("node:fs")>("node:fs")
  return {
    ...actual,
    rename: (...args: Parameters<typeof actual.rename>) => nativePromises.rename(...args),
    readFile: vi.fn(actual.readFile),
    unlink: (...args: Parameters<typeof actual.unlink>) => nativePromises.unlink(...args),
    writeFile: (...args: Parameters<typeof actual.writeFile>) => nativePromises.writeFile(...args),
  }
})

let base: string
beforeEach(async () => {
  base = await tempDir("vitehub-kv-fs-atomic-")
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it("does not publish a hashed claim when writing its key record fails", async () => {
  const driver = await openFsLiteDriver(base)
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
  const driver = await openFsLiteDriver(base)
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
  const driver = await openFsLiteDriver(base)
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

it("keeps the original deadline until the replacement value is published", async () => {
  const driver = await openFsLiteDriver(base)
  const folder = join(base, ".unstorage-tmp-vitehub-flat-v1", "expires")
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    const deadline = Date.now() + 1000
    await driver.setItem!("ticket", "old", { ttl: 1 })
    const path = join(folder, (await promises.readdir(folder))[0]!)
    const rename = promises.rename
    vi.spyOn(promises, "rename").mockImplementation(async (from, to) => {
      if (to !== join(base, "key-ticket")) return rename(from, to)
      vi.setSystemTime(deadline + 1)
      expect(await promises.readFile(path, "utf8")).toBe(String(deadline))
      return rename(from, to)
    })
    await driver.setItem!("ticket", "new", { ttl: 60 })
    await expect(driver.getItem("ticket", {})).resolves.toBe("new")
  }
  finally {
    vi.useRealTimers()
  }
})

it("reads duplicate getMany keys once", async () => {
  const storage = openFsLite(base)
  await storage.setItem("ticket", "active")
  vi.mocked(readFile).mockClear()
  expect(await storage.getMany(["ticket", "ticket"])).toEqual(["active", "active"])
  expect(vi.mocked(readFile).mock.calls.filter(([path]) => path === join(base, "key-ticket"))).toHaveLength(1)
})

it("restores the original value and deadline if extending the expiry fails", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("ticket", "old", { ttl: 30, metadata: { original: true } })
  const deadline = await driver.expiryItem!("ticket")
  const rename = promises.rename
  const failure = Object.assign(new Error("Cannot publish expiry"), { code: "EACCES" })
  vi.spyOn(promises, "rename").mockImplementation(async (from, to) => {
    if (basename(dirname(String(to))) === "expires") throw failure
    return rename(from, to)
  })
  await expect(driver.setItem!("ticket", "new", { ttl: 60 })).rejects.toBe(failure)
  await expect(driver.getItem("ticket", {})).resolves.toBe("old")
  await expect(driver.expiryItem!("ticket")).resolves.toBe(deadline)
  expect((await driver.listKeys!({ limit: 10 })).details?.get("ticket")?.metadata).toEqual({ original: true })
})

it.skipIf(process.platform === "win32")("keeps private values private on replacement", async () => {
  const driver = await openFsLiteDriver(base)
  const path = join(base, "key-ticket")
  await driver.setItem!("ticket", "old", {})
  await promises.chmod(path, 0o600)
  await driver.setItem!("ticket", "new", {})
  expect((await promises.stat(path)).mode & 0o777).toBe(0o600)
})

it("omits a value swept before the listing reads its expiry", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("ticket", "old", { ttl: 1 })
  vi.mocked(readFile).mockImplementationOnce(async (path) => {
    await promises.unlink(join(base, "key-ticket"))
    if (typeof path !== "string") throw new Error("Expected an expiry path")
    await promises.unlink(path)
    return promises.readFile(path)
  })
  expect((await driver.listKeys({ limit: 10 })).keys).toEqual([])
})

it.each([undefined, 60])("keeps the previous metadata and TTL when a shorter-lived replacement fails (ttl: %s)", async (ttl) => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("ticket", "old", { ttl, metadata: { version: 1 } })
  const deadline = await driver.expiryItem!("ticket")
  const rename = promises.rename
  const failure = Object.assign(new Error("Cannot publish value"), { code: "ENOSPC" })
  vi.spyOn(promises, "rename").mockImplementation(async (from, to) => {
    if (to === join(base, "key-ticket")) {
      vi.spyOn(promises, "writeFile").mockRejectedValue(failure)
      throw failure
    }
    return rename(from, to)
  })

  await expect(driver.setItem!("ticket", "new", { ttl: 1, metadata: { version: 2 } })).rejects.toBe(failure)
  vi.setSystemTime(Date.now() + 2000)
  await expect(driver.getItem("ticket", {})).resolves.toBe("old")
  await expect(driver.expiryItem!("ticket")).resolves.toBe(deadline)
  expect((await driver.listKeys!({ limit: 10 })).details?.get("ticket")?.metadata).toEqual({ version: 1 })
})

it("keeps the original deadline and reports the first write error while the disk stays full", async () => {
  const driver = await openFsLiteDriver(base)
  await driver.setItem!("ticket", "old", { ttl: 60, metadata: { version: 1 } })
  const deadline = await driver.expiryItem!("ticket")
  const write = promises.writeFile
  const failure = Object.assign(new Error("Disk full"), { code: "ENOSPC" })
  let writes = 0
  vi.spyOn(promises, "writeFile").mockImplementation(async (path, data, options) => {
    if (dirname(String(path)) !== base && ++writes > 1) {
      if (writes === 2) throw failure
      throw Object.assign(new Error("Disk still full"), { code: "ENOSPC" })
    }
    await write(path, data, options)
  })

  await expect(driver.setItem!("ticket", "new", { ttl: 1, metadata: { version: 2 } })).rejects.toBe(failure)
  vi.setSystemTime(Date.now() + 2000)
  await expect(driver.getItem("ticket", {})).resolves.toBe("old")
  await expect(driver.expiryItem!("ticket")).resolves.toBe(deadline)
  expect((await driver.listKeys!({ limit: 10 })).details?.get("ticket")?.metadata).toEqual({ version: 1 })
})
