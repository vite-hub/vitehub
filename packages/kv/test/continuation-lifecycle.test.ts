import { readdir, writeFile } from "node:fs/promises"
import type { Dir } from "node:fs"
import { join } from "node:path"

import { afterEach, expect, it, onTestFinished, vi } from "vitest"
import { createStorage } from "unstorage"

import { createKVContinuations } from "../src/runtime/continuations.ts"
import { deferred, fsLiteDriver } from "./fixtures/setup.ts"

const filesystem = vi.hoisted(() => ({ opened: [] as Dir[], beforeOpen: undefined as (() => Promise<void>) | undefined }))
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    opendir: async (path: string) => {
      await filesystem.beforeOpen?.()
      const directory = await actual.opendir(path)
      filesystem.opened.push(directory)
      return directory
    },
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  filesystem.opened.length = 0
  filesystem.beforeOpen = undefined
})

it("disposes abandoned filesystem listings through storage disposal", async () => {
  const { base, driver } = await fsLiteDriver("vitehub-kv-dispose-")
  const storage = createStorage({ driver })
  await writeFile(join(base, "key-one"), "one")
  await writeFile(join(base, "key-two"), "two")
  vi.useFakeTimers()
  const page = await driver.listKeys({ limit: 1 })
  expect(page.cursor).toBeDefined()
  expect(vi.getTimerCount()).toBe(1)

  await storage.dispose()

  expect(vi.getTimerCount()).toBe(0)
  await expect(filesystem.opened[0]!.read()).rejects.toMatchObject({ code: "ERR_DIR_CLOSED" })
  await expect(driver.listKeys({ cursor: page.cursor, limit: 1 })).rejects.toMatchObject({ code: "KV_INVALID_CURSOR", why: "The list cursor has expired." })
})

it("releases a filesystem iterator that finishes opening after disposal", async () => {
  const opening = deferred()
  const started = deferred()
  filesystem.beforeOpen = () => { started.resolve(); return opening.promise }
  const { base, driver } = await fsLiteDriver("vitehub-kv-pending-dispose-")
  onTestFinished(() => opening.resolve())

  await writeFile(join(base, "key-one"), "one")
  vi.useFakeTimers()
  const pending = driver.listKeys({ limit: 1 })
  await started.promise
  await createStorage({ driver }).dispose()
  opening.resolve()

  await expect(pending).rejects.toMatchObject({ code: "KV_INVALID_CURSOR", why: "The list cursor has expired." })
  expect(vi.getTimerCount()).toBe(0)
  await expect(filesystem.opened[0]!.read()).rejects.toMatchObject({ code: "ERR_DIR_CLOSED" })
})

it.each(["first", "resumed"])("closes the directory when metadata on the %s page is invalid", async (page) => {
  const { base, driver } = await fsLiteDriver("vitehub-kv-invalid-metadata-")
  for (const key of ["one", "two"]) await driver.setItem?.(key, "value", { metadata: { size: 5 } })
  const cursor = page === "resumed" ? (await driver.listKeys({ limit: 1 })).cursor : undefined
  if (page === "resumed") expect(cursor).toBeDefined()

  const metadata = join(base, ".unstorage-tmp-vitehub-flat-v1", "metadata")
  for (const file of await readdir(metadata)) await writeFile(join(metadata, file), "{")

  await expect(driver.listKeys({ cursor, limit: 1 })).rejects.toBeInstanceOf(SyntaxError)
  expect(filesystem.opened).toHaveLength(1)
  await expect(filesystem.opened[0]!.read()).rejects.toMatchObject({ code: "ERR_DIR_CLOSED" })
  if (cursor) await expect(driver.listKeys({ cursor, limit: 1 })).rejects.toMatchObject({ code: "KV_INVALID_CURSOR" })
})

it("expires abandoned filesystem cursors and closes their directories", async () => {
  const { base, driver } = await fsLiteDriver("vitehub-kv-expiry-")
  await writeFile(join(base, "key-one"), "one")
  vi.useFakeTimers()
  const page = await driver.listKeys({ limit: 1 })
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  await expect(driver.listKeys({ cursor: page.cursor, limit: 1 })).rejects.toMatchObject({ code: "KV_INVALID_CURSOR", why: "The list cursor has expired." })
  await driver.dispose?.()
  await expect(filesystem.opened[0]!.read()).rejects.toMatchObject({ code: "ERR_DIR_CLOSED" })
})

function failingContinuations() {
  const cause = new Error("directory close failed")
  const release = vi.fn(async (_resource: string) => { throw cause })
  const continuations = createKVContinuations({ expired: () => new Error("expired"), release })
  return { cause, continuations, release }
}

it("observes asynchronous expiry cleanup failures and reports them on disposal", async () => {
  const { cause, continuations } = failingContinuations()
  vi.useFakeTimers()
  await continuations.retain("directory")
  await vi.advanceTimersByTimeAsync(15 * 60_000)

  await expect(continuations.dispose()).rejects.toMatchObject({ errors: [cause] })
  expect(vi.getTimerCount()).toBe(0)
  await expect(continuations.dispose()).resolves.toBeUndefined()
})

it("continues releasing retained resources when one cleanup fails", async () => {
  const { cause, continuations, release } = failingContinuations()
  vi.useFakeTimers()
  await continuations.retain("one")
  await continuations.retain("two")

  await expect(continuations.dispose()).rejects.toMatchObject({ errors: [cause] })
  expect(release).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it("surfaces late cleanup failures to a listing that finishes after disposal", async () => {
  const { cause, continuations } = failingContinuations()

  await continuations.dispose()
  await expect(continuations.retain("late")).rejects.toBe(cause)
})
