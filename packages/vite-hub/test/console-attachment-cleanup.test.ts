import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { consoleAttachmentCleanupPrefix, consoleAttachmentPrefix, consoleAttachmentQuarantinePrefix, findPendingConsoleAttachmentCleanup, isConsoleAttachmentPendingCleanup, loadConsoleAttachmentCleanupSnapshot, retryConsoleAttachmentCleanup, rollbackConsoleAttachments } from "../src/agent/console/attachment-cleanup.ts"
import type { BlobObject, BlobStorage } from "@vite-hub/blob"

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})
const cleanupPrefix = consoleAttachmentCleanupPrefix
const path = () => `${consoleAttachmentPrefix}${crypto.randomUUID()}`
const marker = (path: string) => path.replace(consoleAttachmentPrefix, cleanupPrefix)

function connect(base: string): Pick<BlobStorage, "put" | "delete" | "list" | "get"> {
  const filename = (path: string) => join(base, Buffer.from(path).toString("base64url"))
  const metadata = (pathname: string): BlobObject => ({ pathname, contentType: "text/plain", etag: undefined, uploadedAt: new Date(), metadata: {} })
  return {
    async put(path, body) {
      if (typeof body !== "string") throw new Error("Fixture expects strings")
      await writeFile(filename(path), body)
      return [undefined, metadata(path)]
    },
    async get(path) {
      try {
        const bytes = await readFile(filename(path))
        return [undefined, new Blob([Uint8Array.from(bytes)])]
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [undefined, null]
        throw error
      }
    },
    delete: (async (paths: string | string[]) => {
      for (const path of typeof paths === "string" ? [paths] : paths) await rm(filename(path), { force: true })
      return [undefined, undefined]
    }) as BlobStorage["delete"],
    async list(options) {
      const paths = (await readdir(base)).map(file => Buffer.from(file, "base64url").toString()).filter(path => path.startsWith(options?.prefix ?? "")).sort()
      const limit = options?.limit ?? paths.length
      return [undefined, { cursor: paths.length > limit ? "next" : null, folders: [], items: paths.slice(0, limit).map(metadata) }]
    },
  }
}

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "console-cleanup-")); dirs.push(base)
  return { base, storage: connect(base) }
}

it("keeps the cleanup record through another failed retry", async () => {
  const { storage } = await fixture()
  const abandoned = path()
  await storage.put(abandoned, "image")
  const failure = new Error("Deletion unavailable")
  const unavailable = { ...storage, async delete() { throw failure } }
  await rollbackConsoleAttachments(unavailable, [abandoned])
  await expect(retryConsoleAttachmentCleanup(unavailable)).rejects.toBe(failure)
  expect((await storage.list({ prefix: cleanupPrefix }))[1]?.items.map(blob => blob.pathname)).toEqual([marker(abandoned)])
  await retryConsoleAttachmentCleanup(storage)
  expect((await storage.list())[1]?.items).toEqual([])
})

it("still removes objects if the cleanup record cannot be written", async () => {
  const { storage } = await fixture()
  const abandoned = path()
  await storage.put(abandoned, "image")
  expect(await rollbackConsoleAttachments({ ...storage, async put() { throw new Error("Write failed") } }, [abandoned])).toEqual([])
  expect((await storage.list())[1]?.items).toEqual([])
})

it("bounds each pass and ignores malformed cleanup identifiers", async () => {
  const { storage } = await fixture()
  const malformed = `${cleanupPrefix}../../owned`
  await storage.put(malformed, "pending")
  for (let i = 0; i < 101; i++) await storage.put(marker(path()), "pending")
  await retryConsoleAttachmentCleanup(storage)
  expect((await storage.list())[1]?.items).toHaveLength(3)
  await retryConsoleAttachmentCleanup(storage)
  expect((await storage.list())[1]?.items.map(blob => blob.pathname)).toEqual([malformed])
})

it("recovers every batch member when interrupted during marker creation", async () => {
  const { base, storage } = await fixture()
  const abandoned = Array.from({ length: 10 }, path)
  const owned = path()
  for (const object of [...abandoned, owned]) await storage.put(object, "image")
  let recorded!: () => void
  const recording = new Promise<void>(resolve => { recorded = resolve })
  void rollbackConsoleAttachments({
    ...storage,
    async put(...args) {
      await storage.put(...args)
      recorded()
      return new Promise<never>(() => {})
    },
  }, abandoned)
  await recording
  const restarted = connect(base)
  for (const object of abandoned) {
    expect(await isConsoleAttachmentPendingCleanup(restarted, object.slice(consoleAttachmentPrefix.length))).toBe(true)
  }
  expect(await isConsoleAttachmentPendingCleanup(restarted, owned.slice(consoleAttachmentPrefix.length))).toBe(false)
  await retryConsoleAttachmentCleanup(restarted)
  expect((await restarted.list())[1]?.items.map(blob => blob.pathname)).toEqual([owned])
})

it("retains the whole batch if a later deletion fails", async () => {
  const { base, storage } = await fixture()
  const abandoned = [path(), path()]
  for (const object of abandoned) await storage.put(object, "image")
  const failure = new Error("Second deletion failed")
  expect(await rollbackConsoleAttachments({
    ...storage,
    delete: (async (object: string | string[]) => {
      if (object === abandoned[1]) throw failure
      return storage.delete(object)
    }) as BlobStorage["delete"],
  }, abandoned)).toEqual([failure])
  await retryConsoleAttachmentCleanup(connect(base))
  expect((await storage.list())[1]?.items).toEqual([])
})

it("rejects reuse when reading a batch body fails and recovers on retry", async () => {
  const { base, storage } = await fixture()
  const abandoned = [path(), path()]
  for (const object of abandoned) await storage.put(object, "image")
  await rollbackConsoleAttachments({ ...storage, async delete() { throw new Error("Deletion unavailable") } }, abandoned)
  const failure = new Error("Body stream interrupted")
  const unreadable = {
    ...storage,
    async get(pathname: string) {
      const result = await storage.get(pathname)
      if (result[1]) result[1].text = async () => { throw failure }
      return result
    },
  }
  for (const object of abandoned) {
    await expect(isConsoleAttachmentPendingCleanup(unreadable, object.slice(consoleAttachmentPrefix.length))).rejects.toBe(failure)
  }
  await expect(retryConsoleAttachmentCleanup(unreadable)).rejects.toBe(failure)
  expect((await storage.list())[1]?.items).toHaveLength(3)
  await retryConsoleAttachmentCleanup(connect(base))
  expect((await storage.list())[1]?.items).toEqual([])
})

it.each(["{", "{}", "[]", '["not-an-id"]'])("rejects reuse when a batch record is corrupt: %s", async (body) => {
  const { storage } = await fixture()
  const abandoned = path()
  await storage.put(abandoned, "image")
  await storage.put(`${cleanupPrefix}batch/${crypto.randomUUID()}`, body)
  await expect(isConsoleAttachmentPendingCleanup(storage, abandoned.slice(consoleAttachmentPrefix.length))).resolves.toBe(true)
  await expect(retryConsoleAttachmentCleanup(storage)).resolves.toBeUndefined()
  await expect(retryConsoleAttachmentCleanup(storage)).resolves.toBeUndefined()
  expect((await storage.list({ prefix: cleanupPrefix }))[1]?.items).toEqual([])
  const quarantined = (await storage.list({ prefix: consoleAttachmentQuarantinePrefix }))[1]!.items[0]!
  expect(await (await storage.get(quarantined.pathname))[1]!.text()).toBe(body)
  await expect(isConsoleAttachmentPendingCleanup(storage, abandoned.slice(consoleAttachmentPrefix.length))).rejects.toThrow("quarantined")
  expect((await storage.list())[1]?.items).toHaveLength(2)
})


it("preserves unknown ownership if quarantine persistence fails", async () => {
  const { storage } = await fixture()
  const record = `${cleanupPrefix}batch/${crypto.randomUUID()}`
  await storage.put(record, "{")
  await expect(retryConsoleAttachmentCleanup({ ...storage, async put() { throw new Error("Write unavailable") } })).rejects.toThrow("Write unavailable")
  expect(await (await storage.get(record))[1]!.text()).toBe("{")
  await expect(isConsoleAttachmentPendingCleanup(storage, crypto.randomUUID())).resolves.toBe(true)
})

it("rejects reuse when another request quarantines a record during the ownership scan", async () => {
  const { storage } = await fixture()
  await storage.put(`${cleanupPrefix}batch/${crypto.randomUUID()}`, "{")
  await expect(isConsoleAttachmentPendingCleanup({
    ...storage,
    async list(options) {
      if (options?.prefix === `${cleanupPrefix}batch/`) await retryConsoleAttachmentCleanup(storage)
      return storage.list(options)
    },
  }, crypto.randomUUID())).rejects.toThrow("quarantined")
})

it("keeps every attachment record under the ViteHub-owned Blob prefix", () => {
  expect([consoleAttachmentPrefix, consoleAttachmentCleanupPrefix, consoleAttachmentQuarantinePrefix])
    .toEqual(["_vitehub/console/attachments/", "_vitehub/console/cleanup/", "_vitehub/console/quarantine/"])
})

it("snapshots batch cleanup markers once across multiple attachment IDs and preserves single-marker precedence", async () => {
  const { storage } = await fixture()
  const batchMember = crypto.randomUUID()
  const singleMember = crypto.randomUUID()
  const cleanIds = Array.from({ length: 5 }, () => crypto.randomUUID())
  await storage.put(`${cleanupPrefix}batch/${crypto.randomUUID()}`, JSON.stringify([batchMember]))
  await storage.put(`${cleanupPrefix}batch/${crypto.randomUUID()}`, JSON.stringify([crypto.randomUUID()]))

  let listBatchCalls = 0
  let listQuarantineCalls = 0
  let getBatchCalls = 0
  const tracked: Pick<BlobStorage, "get" | "list"> = {
    async list(options) {
      if (options?.prefix === `${cleanupPrefix}batch/`) listBatchCalls++
      if (options?.prefix === consoleAttachmentQuarantinePrefix) listQuarantineCalls++
      return storage.list(options)
    },
    async get(pathname) {
      if (pathname.startsWith(`${cleanupPrefix}batch/`)) getBatchCalls++
      return storage.get(pathname)
    },
  }

  await expect(findPendingConsoleAttachmentCleanup(tracked, cleanIds)).resolves.toBeUndefined()
  expect(listBatchCalls).toBe(1)
  expect(listQuarantineCalls).toBe(1)
  expect(getBatchCalls).toBe(2)

  await expect(findPendingConsoleAttachmentCleanup(tracked, [cleanIds[0]!, batchMember, cleanIds[1]!])).resolves.toBe(batchMember)
  expect(listBatchCalls).toBe(2)

  await storage.put(`${cleanupPrefix}${singleMember}`, JSON.stringify([singleMember]))
  await storage.put(`${consoleAttachmentQuarantinePrefix}${crypto.randomUUID()}`, "{")
  await expect(findPendingConsoleAttachmentCleanup(storage, [singleMember, cleanIds[0]!])).resolves.toBe(singleMember)
  await expect(findPendingConsoleAttachmentCleanup(storage, [cleanIds[0]!, singleMember])).rejects.toThrow("quarantined")

  const snapshot = await loadConsoleAttachmentCleanupSnapshot(storage)
  expect(snapshot.pendingBatchIds.has(batchMember)).toBe(true)
  expect(snapshot.quarantined).toBe(true)
  await expect(isConsoleAttachmentPendingCleanup(storage, batchMember, snapshot)).resolves.toBe(true)
  await expect(isConsoleAttachmentPendingCleanup(storage, cleanIds[0]!, snapshot)).rejects.toThrow("quarantined")
})

it("drains cleanup markers with bounded concurrency and keeps markers whose attachment delete fails", async () => {
  const { storage } = await fixture()
  const failingAttachments = [path(), path()]
  for (const object of failingAttachments) await storage.put(object, "image")
  const failingMarker = `${cleanupPrefix}batch/${crypto.randomUUID()}`
  await storage.put(failingMarker, JSON.stringify(failingAttachments.map(object => object.slice(consoleAttachmentPrefix.length))))

  for (let index = 0; index < 20; index++) {
    const members = [path(), path()]
    for (const object of members) await storage.put(object, "image")
    await storage.put(`${cleanupPrefix}batch/${crypto.randomUUID()}`, JSON.stringify(members.map(object => object.slice(consoleAttachmentPrefix.length))))
  }

  let inFlight = 0
  let maxInFlight = 0
  let batchDeleteCalls = 0
  const failure = new Error("Attachment delete failed")
  const tracked: Pick<BlobStorage, "list" | "get" | "put" | "delete"> = {
    list: options => storage.list(options),
    async get(pathname) {
      inFlight++
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await new Promise(resolve => setTimeout(resolve, 5))
      try { return await storage.get(pathname) }
      finally { inFlight-- }
    },
    put: (pathname, body, options) => storage.put(pathname, body, options),
    delete: (async (targets: string | string[]) => {
      if (Array.isArray(targets)) {
        batchDeleteCalls++
        if (targets.includes(failingAttachments[1]!)) return [failure, undefined]
      }
      inFlight++
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await new Promise(resolve => setTimeout(resolve, 5))
      try { return await storage.delete(targets) }
      finally { inFlight-- }
    }) as BlobStorage["delete"],
  }

  await expect(retryConsoleAttachmentCleanup(tracked)).rejects.toBe(failure)
  expect(maxInFlight).toBeGreaterThan(1)
  expect(maxInFlight).toBeLessThanOrEqual(16)
  expect(batchDeleteCalls).toBeGreaterThan(0)
  expect((await storage.get(failingMarker))[1]).not.toBeNull()

  await retryConsoleAttachmentCleanup(storage)
  expect((await storage.list())[1]?.items).toEqual([])
})

it("rolls back attachment paths concurrently and preserves error order on partial failure", async () => {
  const { storage } = await fixture()
  const abandoned = Array.from({ length: 10 }, path)
  for (const object of abandoned) await storage.put(object, "image")

  let inFlight = 0
  let maxInFlight = 0
  const firstFailure = new Error("Delete 2 failed")
  const secondFailure = new Error("Delete 7 failed")
  const tracked: Pick<BlobStorage, "put" | "delete"> = {
    put: (pathname, body, options) => storage.put(pathname, body, options),
    delete: (async (target: string | string[]) => {
      inFlight++
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await new Promise(resolve => setTimeout(resolve, 5))
      try {
        if (target === abandoned[2]) throw firstFailure
        if (target === abandoned[7]) return [secondFailure, undefined]
        return await storage.delete(target)
      }
      finally { inFlight-- }
    }) as BlobStorage["delete"],
  }

  expect(await rollbackConsoleAttachments(tracked, abandoned)).toEqual([firstFailure, secondFailure])
  expect(maxInFlight).toBe(10)
  expect((await storage.list({ prefix: cleanupPrefix }))[1]?.items).toHaveLength(1)

  await retryConsoleAttachmentCleanup(storage)
  expect((await storage.list())[1]?.items).toEqual([])
})
