import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { afterEach, expect, it, vi } from "vitest"

import { createDriver } from "../src/drivers/fs.ts"
import { createBlobStorage } from "../src/storage.ts"

const emitted: { name: string, data: unknown }[] = []
const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  installHubEventEmitter(undefined)
  emitted.length = 0
  await Promise.all(directories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

async function storage(store = "default") {
  installHubEventEmitter({ listens: () => true, emit: async (name, data) => { emitted.push({ name, data }) }, stage: async () => ({ statements: [] }) })
  const base = await mkdtemp(join(tmpdir(), "vitehub-blob-events-"))
  directories.push(base)
  return createBlobStorage(createDriver({ base, driver: "fs" }), store, { images: false })
}

it.each(["default", "reports"])("identifies an object written to the %s store", async (store) => {
  const blob = await storage(store)
  const [error] = await blob.put("demo/file.txt", "hello", { addRandomSuffix: false, contentType: "text/plain" })
  expect(error).toBeUndefined()
  expect(emitted).toEqual([{ name: "blob.upload", data: { store, pathname: "demo/file.txt", size: 5, contentType: "text/plain" } }])
})

it("emits nothing for a refused put, a conflict, or an internal write", async () => {
  const blob = await storage()
  await blob.put("demo/file.txt", "hello", { addRandomSuffix: false, events: false })
  const [conflict] = await blob.put("demo/file.txt", "again", { addRandomSuffix: false, overwrite: false })
  const [invalid] = await blob.put("../escape", "x")
  expect(conflict ?? invalid).toBeDefined()
  expect(emitted).toEqual([])
})

it("reuses a key on a failed event save and gives an identical overwrite its own key", async () => {
  const blob = await storage()
  const keys: (string | undefined)[] = []
  installHubEventEmitter({
    listens: () => true,
    async emit(_, __, { key }) {
      keys.push(key)
      if (keys.length === 1) throw new Error("temporary failure")
    },
    stage: async () => ({ statements: [] }),
  })
  const put = () => blob.put("file.txt", "hello", { addRandomSuffix: false })
  expect((await put())[0]).toBeUndefined()
  expect((await put())[0]).toBeUndefined()
  expect(keys).toEqual([expect.any(String), keys[0], expect.any(String)])
  expect(keys[2]).not.toBe(keys[0])
})

it("keeps the upload and logs one redacted warning when the event store stays offline", async () => {
  const blob = await storage()
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const emit = vi.fn().mockRejectedValue(new Error("private cause"))
  installHubEventEmitter({ listens: () => true, emit, stage: async () => ({ statements: [] }) })
  const [error, object] = await blob.put("private-file.txt", "hello", { addRandomSuffix: false })
  expect(error).toBeUndefined()
  expect(object?.size).toBe(5)
  expect(emit).toHaveBeenCalledTimes(2)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private")
})
